import { expect, test } from 'bun:test';
import { AskForbiddenError, AsksChangedV2 } from '../../../contract/v2/index.ts';
import { AskNotFoundError, askRefText } from '../../../contract/v2/index.ts';
import { asksV2Conformance, sampleRaise, type StubAnswered } from '../../../contract/testing/v2.ts';
import { AskEvents } from '../../../daemon/adapters/ask-events.ts';
import { asksPort } from '../../../daemon/adapters/asks-port.ts';
import { type V2Announcement, v2Bridge } from '../../../daemon/adapters/v2-bridge.ts';
import { MACHINE_AGENDA_ID } from '../../../contract/index.ts';
import { AgendaService, type AgendaLedgerRepository } from '../../../daemon/lib/agenda/index.ts';
import type { AgendaLedger, AgendaMutation } from '../../../daemon/lib/agenda/state-machine.ts';
import { AgendaChangeFanout } from '../../../daemon/lib/agenda/observers.ts';

const NOW = '2026-12-08T12:00:00.000Z';
const BOARDS = ['s1', 'ferret-own', MACHINE_AGENDA_ID];

/** One ledger PER SESSION, as the real repository keeps them (the shared fake would show every ask on every board). */
class PerSessionLedgers implements AgendaLedgerRepository {
  readonly ledgers = new Map<string, AgendaLedger>();
  async read(sessionId: string): Promise<AgendaLedger | null> {
    return this.ledgers.get(sessionId) ?? null;
  }
  async transact(sessionId: string, apply: (current: AgendaLedger | null) => AgendaMutation): Promise<AgendaMutation> {
    const mutation = apply(this.ledgers.get(sessionId) ?? null);
    if (mutation.ok) this.ledgers.set(sessionId, mutation.ledger);
    return mutation;
  }
}

interface Published {
  readonly name: string;
  readonly payload: Record<string, string>;
}

/** An engine (agenda service + port) over `ledgers`, and a bridge of it: a "daemon run". Make a second over the same ledgers to restart. */
const boot = (ledgers: PerSessionLedgers = new PerSessionLedgers()) => {
  const events: Published[] = [];
  const changes: { ask?: string }[] = [];
  let announce: ((note: V2Announcement) => void) | undefined;
  let changed: ((change: { ferret: string; item: string }) => void) | undefined;
  const agenda = new AgendaService(
    ledgers,
    { now: () => NOW },
    { has: async sessionId => BOARDS.includes(sessionId) },
    { raised: async () => undefined },
    new AgendaChangeFanout([
      new AskEvents(
        { publish: () => undefined } as never,
        note => announce?.(note),
        change => changed?.(change),
      ),
    ]),
  );
  const told = new Set<string>();
  const asks = asksPort(
    agenda,
    { ferrets: async () => BOARDS },
    () => 'unavailable',
    async (_ferret, _text, sendId) => {
      if (told.has(sendId)) return 'known';
      told.add(sendId);
      return 'queued';
    },
  );
  const bridge = v2Bridge({
    asks,
    agenda,
    lineage: { isLeadOf: async (lead, ferret) => lead === 'lead-1' && ferret === 'ferret-own' },
    tellers: new Set(['vault', 'accounts']),
    publish: payload => events.push({ name: 'asks.v2.answered', payload } as never),
    publishChanged: payload => changes.push(payload),
    now: () => NOW,
    nowMs: () => 1_790_000_000_000,
  });
  announce = bridge.announce;
  changed = bridge.changed;
  return { ledgers, agenda, asks, bridge, events, changes };
};

asksV2Conformance("v2 bridge over today's engine", () => {
  const run = boot();
  return {
    view: caller => run.bridge(caller),
    input: (n, extra) => sampleRaise(n, { from: 's1', ...extra }),
    machineInput: (n, extra) => sampleRaise(n, extra),
    ferret: 's1',
    lineage: { lead: 'lead-1', sub: 'ferret-own', stranger: 'stranger-1' },
    published: () =>
      run.events.map(event => ({
        ask: event.payload.ask,
        answerId: event.payload.answerId,
        raiser: event.payload.raiser,
      })) as StubAnswered[],
  };
});

const input = (n: number) => sampleRaise(n, { from: 's1', kind: 'permission' });

test('ids are machine-wide, in one run, and stable across reads', async () => {
  const { bridge } = boot();
  const api = bridge('bridge-test');
  const a = await api.raise(input(1), { requestId: 'r1' });
  const b = await api.raise(sampleRaise(2, { from: 'ferret-own' }), { requestId: 'r2' });
  expect(a).not.toBe(b);
  expect(Number(a.slice(1))).toBeLessThan(Number(b.slice(1)));
  expect((await api.find({})).rows.map(row => row.id)).toEqual([b, a]);
  expect(String((await api.show(a))?.id)).toBe(a);
});

test('a ref from before a restart is NOT FOUND after it, never another ask (M1)', async () => {
  const first = boot();
  const before = first.bridge('p');
  const onS1 = await before.raise(sampleRaise(1, { from: 's1', title: 'on s1' }), { requestId: 'r1' });
  const onOwn = await before.raise(sampleRaise(2, { from: 'ferret-own', title: 'on ferret-own' }), { requestId: 'r2' });
  // A restart: a new engine and a new bridge over the same ledgers; boards now read in another order.
  const second = boot(first.ledgers);
  const after = second.bridge('p');
  const rows = (await after.find({})).rows;
  expect(rows.map(row => row.title).sort()).toEqual(['on ferret-own', 'on s1']);
  for (const stale of [onS1, onOwn]) {
    expect(await after.show(stale)).toBeUndefined();
    expect(rows.map(row => row.id)).not.toContain(stale);
  }
  await expect(
    second.bridge('agenda').answer(onS1, { effect: 'approve' }, { requestId: 'a1', by: 'host' }),
  ).rejects.toBeInstanceOf(AskNotFoundError);
  await expect(
    second.bridge('agenda').close(onOwn, { reason: 'dismissed' }, { requestId: 'x', by: 'host' }),
  ).rejects.toBeInstanceOf(AskNotFoundError);
  // The new ids are real, and nothing was closed by the stale retries.
  expect((await after.find({})).rows).toHaveLength(2);
});

test('two sessions: find returns each ask once, on its own board', async () => {
  const { bridge, asks } = boot();
  const api = bridge('p');
  await api.raise(sampleRaise(1, { from: 's1' }), { requestId: 'r1' });
  await api.raise(sampleRaise(2, { from: 'ferret-own' }), { requestId: 'r2' });
  const boards = (await asks.snapshots()).filter(board => board.items.length > 0);
  expect(boards.map(board => `${board.sessionId}:${board.items.length}`).sort()).toEqual(['ferret-own:1', 's1:1']);
  const rows = (await api.find({})).rows;
  expect(rows).toHaveLength(2);
  expect(rows.map(row => row.from).sort()).toEqual(['ferret-own', 's1']);
  expect((await api.find({ in: 'ferret:s1' })).rows).toHaveLength(1);
});

test('an ask raised through v2 is the raiser’s after a restart: its answers and its key still resolve', async () => {
  const first = boot();
  const api = first.bridge('plugin-a');
  const ref = await api.raise(input(1), { requestId: 'r1', raiseKey: 'gate:F9:1' });
  await first.bridge('agenda').answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' });
  const second = boot(first.ledgers);
  const after = second.bridge('plugin-a');
  const [row] = (await after.find({ key: 'gate:F9:1', state: ['answered'] })).rows;
  expect(row?.title).toBe(input(1).title);
  const [answer] = (await after.answers({ raiseKey: 'gate:F9:1' })).rows;
  expect(answer?.answer.effect).toBe('approve');
  expect(answer?.ask).toBe(row?.id);
  // A stranger's view of the same engine reads none of it.
  expect((await second.bridge('plugin-b').answers({})).rows).toHaveLength(0);
});

test('M1: an answer the bridge did not see has NO answeredBy after a restart (unknown, never the host)', async () => {
  const first = boot();
  const ref = await first.bridge('plugin-a').raise(input(1), { requestId: 'r1', raiseKey: 'k:1' });
  await first.bridge('agenda').answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' });
  const [live] = (await first.bridge('plugin-a').find({ key: 'k:1', state: ['answered'] })).rows;
  expect((await first.bridge('plugin-a').show(live!.id))?.answeredBy).toBe('host');

  const second = boot(first.ledgers);
  const [row] = (await second.bridge('plugin-a').find({ key: 'k:1', state: ['answered'] })).rows;
  expect(row?.state).toBe('answered');
  expect((await second.bridge('plugin-a').show(row!.id))?.answeredBy).toBeUndefined();
});

test('the wake-up carries the machine id and the raiser, and only the raiser’s plugin id', async () => {
  const run = boot();
  const ref = await run.bridge('plugin-a').raise(input(1), { requestId: 'r1' });
  await run.bridge('agenda').answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'device:phone' });
  expect(run.events.map(event => event.payload)).toEqual([
    { ask: ref, answerId: expect.stringMatching(/^an_[0-9a-f]{24}$/u), raiser: 'plugin-a' },
  ]);
  expect(askRefText(ref)).toBe(`^${ref}`);
});

test('a plugin that passes by:"host" is still a plugin', async () => {
  const { bridge } = boot();
  const api = bridge('plugin-board');
  const ref = await api.raise(input(1), { requestId: 'r1' });
  await expect(api.close(ref, { reason: 'dismissed' }, { requestId: 'x', by: 'host' })).resolves.toBeUndefined();
  // (a plugin may close what it raised; it is not the owner, so the dismissal is the daemon's, not the owner's)
  const other = bridge('plugin-other');
  const ref2 = await api.raise(input(2), { requestId: 'r2' });
  await expect(other.answer(ref2, { effect: 'approve' }, { requestId: 'a1', by: 'host' })).rejects.toBeInstanceOf(
    AskForbiddenError,
  );
});

test('the bridge’s memory is bounded: receipts are capped and forgotten', async () => {
  const { InMemoryReceipts } = await import('../../../contract/v2/index.ts');
  let clock = 0;
  const receipts = new InMemoryReceipts<number>({ max: 3, ttlMs: 1_000, now: () => clock });
  for (let n = 1; n <= 5; n += 1) await receipts.once('c', `r${n}`, 'd', async () => n);
  expect(receipts.size).toBe(3);
  // The oldest were forgotten: the same id is a new request again (the engine's own idempotency is the backstop).
  let runs = 0;
  await receipts.once('c', 'r1', 'd', async () => ++runs);
  expect(runs).toBe(1);
  clock = 5_000;
  await receipts.once('c', 'r5', 'd', async () => ++runs);
  expect(runs).toBe(2);
});

test('a lead over a sub-ferret: the Warden’s own port raise stays the owner’s, a plugin’s daemon raise does not', async () => {
  const { bridge, asks } = boot();
  const lead = bridge('lead-1');
  // How the Warden raises today: through the v1 port, source `daemon`, an entry naming the ferret.
  await asks.raise({
    source: 'daemon',
    entry: 'f.ferret-own.warden:idle',
    ref: {},
    subject: 'Warden notice',
    why: 'A ferret needs a human.',
    raisedBy: { kind: 'daemon' },
    ferret: 'ferret-own',
    kind: 'permission',
  } as never);
  const plugin = await bridge('vault').raise(sampleRaise(1, { from: 'ferret-own', kind: 'permission' }), {
    requestId: 'r1',
  });
  const [warden] = (await bridge('agenda').find({})).rows.filter(row => row.title === 'Warden notice');
  expect(warden).toBeDefined();
  await expect(lead.answer(warden?.id as never, { effect: 'approve' }, { requestId: 'a1' })).rejects.toBeInstanceOf(
    AskForbiddenError,
  );
  await expect(
    lead.snooze(warden?.id as never, { until: '2030-01-01T00:00:00.000Z' as never }, { requestId: 's1' }),
  ).rejects.toBeInstanceOf(AskForbiddenError);
  await expect(lead.answer(plugin, { effect: 'approve' }, { requestId: 'a2' })).resolves.toBeUndefined();
  expect((await lead.show(plugin))?.state).toBe('answered');
});

test("a change in today's engine is republished as AsksChangedV2, naming the machine id of the ask", async () => {
  const { bridge, changes } = boot();
  const raised = await bridge('bridge-test').raise(input(1), { requestId: 'r-changed' });
  expect(changes).toContainEqual({ ask: raised });
  expect(AsksChangedV2.name).toBe('asks.v2.changed');
});

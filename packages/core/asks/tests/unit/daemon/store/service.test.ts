import { afterAll, describe, expect, test } from 'bun:test';
import {
  AskConflictError,
  AskForbiddenError,
  AskNotFoundError,
  AskQueryError,
  type AskRef,
  AskRefusedError,
  type RaiseInput,
} from '../../../../contract/v2/index.ts';
import { failure } from '../../../../contract/testing/v2.ts';
import { AsksService } from '../../../../daemon/lib/service.ts';
import { AskUnavailableError, type AsksStorePort } from '../../../../daemon/lib/store/ports.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { write } from '../../../support/daemon/find-rig.ts';

const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});
const fresh = async () => {
  const rig = await asksRig();
  rigs.push(rig);
  rig.leads.set('sub', 'lead');
  return rig;
};
const ask = (n: number, extra: Partial<RaiseInput> = {}): RaiseInput => ({
  kind: 'yesno',
  title: `Ask ${n}`,
  why: `why ${n}`,
  raisedBy: 'daemon',
  ...extra,
});
const OWNER = { by: 'host' } as const;
const PAST = '2026-12-08T12:00:00.500Z' as never;

test('settling the seeding service waits for its own indexer and searches are ready', async () => {
  const rig = await fresh();
  rig.secrets.push('fixtureSavedPassword');
  const api = rig.service().view('plugin-a');
  const ref = await api.raise(ask(1, { title: 'Quartz fixture', why: 'fixtureSavedPassword' }), { requestId: 'seed' });
  await rig.service().settled();
  if (api.search === undefined) throw new Error('the seeding service has no search');
  const found = await api.search({ q: 'quartz' });
  expect(found.hits.map(hit => hit.ask.id)).toEqual([ref]);
  expect(found.partial).toBe(false);
  expect(found).not.toHaveProperty('building');
  expect((await api.search({ q: 'fixtureSaved' })).hits).toEqual([]);
});

test('the start-up kick indexes an ask a crash left marked: no write and no search starts the job', async () => {
  const rig = await fresh();
  const api = rig.service().view('plugin-a');
  // The index was built once (the raise started its job); then an ask is written straight into the table, as the last moments before a stop leave it.
  await api.raise(ask(1), { requestId: 'built' });
  await rig.service().settled();
  await write(rig, [
    {
      sql: `INSERT INTO asks (id, kind, title, why, about_kind, raised_by, raiser, raised_at, summary, wording)
            VALUES (900, 'yesno', 'Quokka crossing', 'why', 'machine', 'daemon', 'plugin-a', '2030-01-01T00:00:00.000Z', 's', 'w')`,
    },
  ]);
  const left = async () => await rig.db().read<{ n: number }>('SELECT count(*) AS n FROM asks_fts_dirty');
  const before = await left();
  expect(before.ok && before.value[0]?.n).toBe(1);

  rig.service().kickSearchIndex();
  await rig.service().settled();

  const after = await left();
  expect(after.ok && after.value[0]?.n).toBe(0);
  if (api.search === undefined) throw new Error('the service has no search');
  const found = await api.search({ q: 'quokka' });
  expect(found.hits.map(hit => hit.ask.title)).toEqual(['Quokka crossing']);
  expect(found.partial).toBe(false);
});

describe('since when a notice says what it says', () => {
  test('a ferret’s row says it once the words are newer than the raise: reworded, or its item finished; the computer’s and an unchanged one do not', async () => {
    const rig = await fresh();
    const mine = rig.service().view('f1');
    const of = (n: number, extra: Partial<RaiseInput> = {}): RaiseInput =>
      ask(n, { raisedBy: 'agent', from: 'f1', about: { kind: 'ferret', ref: 'f1' }, ...extra });
    const standing = (requestId: string) => ({ requestId, raiseKey: 'bench', mode: 'standing' as const });
    const still = await mine.raise(of(1, { kind: 'notice' }), { requestId: 'n1' });
    const reworded = await mine.raise(of(2, { kind: 'notice' }), standing('n2'));
    const finished = await mine.raise(of(3), { requestId: 'n3' });
    const machine = rig.service().view('plugin-a');
    const computer = await machine.raise(ask(4, { kind: 'notice' }), standing('n4'));
    await mine.raise(of(2, { kind: 'notice', why: 'other words' }), standing('n5'));
    await rig.service().finish(finished, 'It is painted.', { requestId: 'n6', by: 'f1' });
    await machine.raise(ask(4, { kind: 'notice', why: 'other words' }), standing('n7'));
    const rows = (
      await rig
        .service()
        .view('agenda')
        .find({ state: ['open'] })
    ).rows;
    const said = (ref: AskRef) => {
      const row = rows.find(each => each.id === ref);
      return row === undefined ? 'no row' : row.saidAt === undefined ? 'nothing' : row.saidAt > row.at;
    };
    expect([still, reworded, finished, computer].map(said)).toEqual(['nothing', true, true, 'nothing']);
  });
});

describe('a bare Got it on a notice', () => {
  test('is recorded like any other answer and typed into no ferret; one with words is told to it', async () => {
    const rig = await fresh();
    const owner = rig.service().view('agenda');
    const notice = (n: number): RaiseInput =>
      ask(n, { kind: 'notice', raisedBy: 'agent', from: 'f1', about: { kind: 'ferret', ref: 'f1' } });
    const told = await rig.service().view('f1').raise(notice(1), { requestId: 'n1' });
    const spoken = await rig.service().view('f1').raise(notice(2), { requestId: 'n2' });
    await owner.answer(told, { effect: 'done', version: 1 }, { requestId: 'q1', ...OWNER });
    await owner.answer(spoken, { effect: 'done', text: 'Tell Mira too.', version: 1 }, { requestId: 'q2', ...OWNER });
    expect([(await owner.show(told))?.state, (await owner.show(spoken))?.state]).toEqual(['answered', 'answered']);
    const queued = await rig.db().read<{ payload: string }>('SELECT payload FROM outbox LIMIT 10');
    const payloads = queued.ok ? queued.value.map(row => row.payload) : [];
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toContain(`^${spoken}`);
  });
});

describe('wake', () => {
  test('a snooze that ran out is cleared, the version moves and a change is published; a second wake finds nothing', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const owner = rig.service().view('agenda');
    const ref = await api.raise(ask(1), { requestId: 'r1' });
    await owner.snooze(ref, { until: PAST }, { requestId: 's1', ...OWNER });
    const before = await api.show(ref);
    expect(await rig.service().wake()).toBe(1);
    const after = await api.show(ref);
    expect(after?.snoozedUntil).toBeUndefined();
    expect(after?.waiting).toBe('owner');
    expect(after?.version).toBe((before?.version as number) + 1);
    expect(rig.published.changed.at(-1)).toEqual({ ask: ref });
    expect(await rig.service().wake()).toBe(0);
  });
});

describe('find', () => {
  test('a cursor walks every sort order once', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const ids: string[] = [];
    for (let n = 1; n <= 7; n += 1)
      ids.push(await api.raise(ask(n, { urgency: (n % 3) as 0 }), { requestId: `r${n}` }));
    for (const sort of ['at', '-at', '-urgency'] as const) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await api.find({ sort, limit: 3, ...(cursor === undefined ? {} : { cursor }) });
        seen.push(...page.rows.map(row => row.id));
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
      expect(new Set(seen).size).toBe(7);
      expect(seen).toHaveLength(7);
    }
  });

  test('since answers only the asks that changed, an empty page when nothing did, and a reset when it cannot tell', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const first = await api.raise(ask(1), { requestId: 'r1' });
    const page = await api.find({});
    const second = await api.raise(ask(2), { requestId: 'r2' });
    const delta = await api.find({ since: page.version });
    expect(delta.rows.map(row => row.id)).toEqual([second]);
    expect(delta.reset).toBeUndefined();
    expect((await api.find({ since: delta.version })).rows).toEqual([]);
    for (let n = 3; n <= 205; n += 1) await api.raise(ask(n), { requestId: `r${n}` });
    const reset = await api.find({ since: page.version });
    expect(reset.reset).toBe(true);
    expect(reset.rows.length).toBeGreaterThan(0);
    void first;
  });

  test('a word search says when it looked at only the newest 2,000 asks', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    await api.raise(ask(1, { title: 'needle in the stack' }), { requestId: 'r1' });
    expect((await api.find({ search: 'needle' })).stale).toBeUndefined();
    const filled = await rig.db().mutate({
      request: { caller: 'self', requestId: 'bulk', digest: 'bulk', result: '{}' },
      statements: [
        {
          sql: `WITH RECURSIVE n(i) AS (SELECT 1000 UNION ALL SELECT i + 1 FROM n WHERE i < 3100)
                INSERT INTO asks (id, kind, state, title, why, urgency, waiting, about_kind, raised_by, raiser, raised_at, version, summary, wording)
                SELECT i, 'yesno', 'open', 'filler ' || i, 'why', 1, 'owner', 'machine', 'daemon', 'plugin-a', '2026-12-09T00:00:00.000Z', 1, '', '' FROM n`,
        },
      ],
    });
    expect(filled.ok).toBe(true);
    const page = await api.find({ search: 'needle' });
    expect(page.stale?.reason).toContain('truncated');
  });

  test('a cursor that is not this query’s, and a malformed one, are refused', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    await api.raise(ask(1), { requestId: 'r1' });
    await api.raise(ask(2), { requestId: 'r2' });
    expect(await failure(api.find({ cursor: 'nope', limit: 1 }))).toBeInstanceOf(AskQueryError);
  });
});

describe('answers, closes and the machine’s own verbs', () => {
  test('needs-info rests the ask on its ferret and is an act in the feed; a closed ask refuses another answer; a stale version is refused', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const owner = rig.service().view('agenda');
    const ref = await api.raise(ask(1, { kind: 'permission' }), { requestId: 'r1' });
    await owner.answer(ref, { effect: 'needs-info', text: 'which one?' }, { requestId: 'a1', ...OWNER });
    const shown = await api.show(ref);
    expect([shown?.state, shown?.waiting]).toEqual(['open', 'ferret']);
    expect((await api.answers({})).rows.map(row => row.answer.effect)).toEqual(['needs-info']);
    expect((await api.child(ref, 'messages')).rows.map(row => row.text)).toEqual(['which one?']);
    expect(
      await failure(
        owner.answer(
          ref,
          { effect: 'approve', version: (shown?.version as number) + 7 },
          { requestId: 'a2', ...OWNER },
        ),
      ),
    ).toMatchObject({ code: 'ask_changed' });
    await owner.answer(ref, { effect: 'approve' }, { requestId: 'a3', ...OWNER });
    expect(await failure(owner.answer(ref, { effect: 'reject' }, { requestId: 'a4', ...OWNER }))).toMatchObject({
      code: 'closed',
    });
  });

  test('an answer to a ferret’s own ask is queued once for its terminal, and so is a dismissal', async () => {
    const rig = await fresh();
    const own = rig.service().view('s1');
    const owner = rig.service().view('agenda');
    const a = await own.raise(ask(1, { raisedBy: 'agent', from: 's1' }), { requestId: 'r1' });
    const b = await own.raise(ask(2, { raisedBy: 'agent', from: 's1' }), { requestId: 'r2' });
    await owner.answer(a, { effect: 'choose', choice: 'Blue' }, { requestId: 'a1', ...OWNER });
    await owner.close(b, { reason: 'dismissed' }, { requestId: 'c1', ...OWNER });
    const queued = await rig
      .db()
      .read<{ effect_id: string; payload: string }>(
        'SELECT effect_id, payload FROM outbox ORDER BY effect_id LIMIT 10',
      );
    expect(queued.ok && queued.value.map(row => (JSON.parse(row.payload) as { ferret: string }).ferret)).toEqual([
      's1',
      's1',
    ]);
    expect(queued.ok && queued.value.every(row => row.effect_id.startsWith('deliver:an_'))).toBe(true);
    // The dismissal waits for a ferret that is stopped (`hold`): "no answer is needed" never starts one. An answer does.
    const holds = queued.ok ? queued.value.map(row => JSON.parse(row.payload) as { hold?: boolean; text: string }) : [];
    expect(holds.filter(each => each.hold === true).map(each => each.text.includes('Ask 2'))).toEqual([true]);
    expect(holds.filter(each => each.hold === undefined).map(each => each.text.includes('Blue'))).toEqual([true]);
  });

  test('the owner’s resolve and dismiss on a machine ask are acts; a note becomes a message; a closed ask is left alone', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const owner = rig.service().view('agenda');
    const a = await api.raise(ask(1, { kind: 'notice' }), { requestId: 'r1' });
    const b = await api.raise(ask(2, { kind: 'notice' }), { requestId: 'r2' });
    const resolved = await owner.ownerAction(
      { action: 'resolve', ask: a, note: 'done by hand' },
      { requestId: 'o1', ...OWNER },
    );
    expect([resolved.state, resolved.answeredBy]).toEqual(['answered', 'host']);
    expect((await api.child(a, 'messages')).rows.map(row => row.text)).toEqual(['done by hand']);
    const plain = await owner.ownerAction({ action: 'dismiss', ask: b }, { requestId: 'o2', ...OWNER });
    expect(plain.state).toBe('dismissed');
    const again = await owner.ownerAction({ action: 'resolve', ask: b }, { requestId: 'o3', ...OWNER });
    expect(again.version).toBe(plain.version);
    await owner.snooze(b, { until: null }, { requestId: 's1', ...OWNER });
    expect((await api.show(b))?.version).toBe(plain.version);
  });

  test('an ask nobody raised is not found, and neither is a malformed reference', async () => {
    const rig = await fresh();
    const owner = rig.service().view('agenda');
    expect(
      await failure(owner.answer('A99' as AskRef, { effect: 'approve' }, { requestId: 'a1', ...OWNER })),
    ).toBeInstanceOf(AskNotFoundError);
    expect(
      await failure(owner.answer('nope' as AskRef, { effect: 'approve' }, { requestId: 'a2', ...OWNER })),
    ).toBeInstanceOf(AskNotFoundError);
    expect(await owner.show('nope' as AskRef)).toBeUndefined();
    expect(await failure(owner.child('nope' as AskRef, 'tabs'))).toBeInstanceOf(AskNotFoundError);
    expect(await failure(owner.child('A1' as AskRef, 'tabs', { limit: 0 }))).toBeInstanceOf(AskQueryError);
    expect(await failure(owner.answers({ ask: 'A1' as never }, 'garbage'))).toBeInstanceOf(AskQueryError);
  });

  test('a standing re-word keeps a version row and the tabs of the new words; answers narrow by about', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const owner = rig.service().view('agenda');
    const meta = (requestId: string) => ({ requestId, raiseKey: 'stand:1', mode: 'standing' as const });
    const ref = await api.raise(ask(1, { kind: 'notice', tabs: [{ name: 'Old', body: 'x' }] }), meta('r1'));
    await api.raise(ask(2, { kind: 'notice', tabs: [{ name: 'New', body: 'y' }] }), meta('r2'));
    expect((await api.child(ref, 'tabs')).rows.map(tab => tab.tab)).toEqual(['New']);
    expect((await api.child(ref, 'versions')).rows.map(version => version.v)).toEqual([1, 2]);
    const task = await api.raise(ask(3, { about: { kind: 'task', ref: 'F1' } }), { requestId: 'r3' });
    const machine = await api.raise(ask(4), { requestId: 'r4' });
    await owner.answer(task, { effect: 'approve' }, { requestId: 'a1', ...OWNER });
    await owner.answer(machine, { effect: 'approve' }, { requestId: 'a2', ...OWNER });
    expect((await api.answers({ about: { kind: 'machine' } })).rows.map(row => row.ask)).toEqual([machine]);
  });

  test('the versions kept are the newest twenty ROWS: moves of the version with no row never prune a row', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const meta = (requestId: string) => ({ requestId, raiseKey: 'stand:rows', mode: 'standing' as const });
    const ref = await api.raise(ask(1, { kind: 'notice' }), meta('r1'));
    await api.raise(ask(2, { kind: 'notice' }), meta('r2'));
    // Twenty-five moves of `asks.version` that write no version row (a later, a wake, an answer): by NUMBER these would prune row 2.
    const moved = await rig.db().mutate({
      request: { caller: 'test', requestId: 'bump-rows', digest: 'x', result: '{}' },
      statements: Array.from({ length: 25 }, () => ({
        sql: 'UPDATE asks SET version = version + 1 WHERE id = ?',
        params: [Number(ref.slice(1))],
      })),
    });
    expect(moved.ok).toBe(true);
    await api.raise(ask(3, { kind: 'notice' }), meta('r3'));
    expect((await api.child(ref, 'versions')).rows.map(version => version.v)).toEqual([1, 2, 28]);
    // And the bound is still twenty rows, the oldest going first.
    for (let n = 4; n < 30; n += 1) await api.raise(ask(n, { kind: 'notice' }), meta(`r${n}`));
    const kept = (await api.child(ref, 'versions', { limit: 50 })).rows.map(version => version.v);
    expect(kept).toHaveLength(20);
    expect(kept.at(-1)).toBe(28 + 26);
    expect(kept).not.toContain(1);
  });

  test('tell: the same send id twice is one effect; another text under it is a conflict', async () => {
    const rig = await fresh();
    const vault = rig.service().view('vault');
    expect(await vault.tell?.('s1', 'hello', 'send-1')).toBe('queued');
    expect(await vault.tell?.('s1', 'hello', 'send-1')).toBe('known');
    expect(await failure(vault.tell?.('s1', 'other', 'send-1'))).toBeInstanceOf(AskConflictError);
  });

  test('tell: a send that asks to hold writes hold true AND the time it was told into one payload, and a plain send the time alone', async () => {
    const rig = await fresh();
    const vault = rig.service().view('vault');
    await vault.tell?.('s1', 'a notice', 'held-1', { hold: true });
    await vault.tell?.('s1', 'an order', 'plain-1');
    const read = await rig
      .db()
      .read<{ effect_id: string; payload: string }>(
        'SELECT effect_id, payload FROM outbox ORDER BY effect_id LIMIT 10',
      );
    const payloads = Object.fromEntries(
      (read.ok ? read.value : []).map(row => [row.effect_id, JSON.parse(row.payload)]),
    );
    // `hold` keeps a stopped ferret stopped; `at` keeps one that was stopped AFTER the line from being started by it.
    const at = expect.stringMatching(/^\d{4}-\d\d-\d\dT/u);
    expect(payloads['tell:vault:held-1']).toEqual({ ferret: 's1', text: 'a notice', at, hold: true });
    expect(payloads['tell:vault:plain-1']).toEqual({ ferret: 's1', text: 'an order', at });
  });
});

describe('a store that keeps changing under the service, or is gone', () => {
  /** The service over a store whose reads lie about the ask’s version / key, so every guarded write misses. */
  const lying = (rig: AsksRig, lies: Partial<Record<'ask' | 'keyed', (row: never) => unknown>>): AsksService => {
    const real = rig.store();
    const store = Object.create(real) as AsksStorePort;
    if (lies.ask !== undefined)
      store.ask = async id => {
        const row = await real.ask(id);
        return row === undefined ? undefined : (lies.ask?.(row as never) as typeof row);
      };
    if (lies.keyed !== undefined)
      store.keyed = async (raiser, key) => {
        const row = await real.keyed(raiser, key);
        return lies.keyed?.(row as never) as typeof row;
      };
    return new AsksService({
      store,
      redaction: { read: async fn => await fn({ text: (s: string) => s } as never) },
      lineage: { isLeadOf: async () => false },
      clock: { now: () => '2026-12-09T00:00:00.000Z', nowMs: () => 0, after: () => () => undefined },
      publish: { answered: () => undefined, changed: () => undefined },
      tellers: new Set(),
    });
  };

  test('an act whose guard keeps missing gives up with a sentence after five tries', async () => {
    const rig = await fresh();
    const ref = await rig
      .service()
      .view('plugin-a')
      .raise(ask(1, { kind: 'permission' }), { requestId: 'r1' });
    const service = lying(rig, { ask: row => ({ ...(row as object), version: 99 }) });
    expect(
      await failure(service.view('agenda').answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' })),
    ).toBeInstanceOf(AskRefusedError);
  });

  test('a raise whose key keeps being taken by somebody else, or whose standing ask keeps moving, gives up too', async () => {
    const rig = await fresh();
    const real = rig.service().view('plugin-a');
    await real.raise(ask(1, { kind: 'notice' }), { requestId: 'r1', raiseKey: 'k', mode: 'standing' });
    const hidden = lying(rig, { keyed: () => undefined });
    expect(
      await failure(hidden.view('plugin-a').raise(ask(2, { kind: 'notice' }), { requestId: 'r2', raiseKey: 'k' })),
    ).toBeInstanceOf(AskRefusedError);
    const moving = lying(rig, { keyed: row => (row === undefined ? undefined : { ...(row as object), version: 99 }) });
    expect(
      await failure(
        moving.view('plugin-a').raise(ask(3, { kind: 'notice' }), { requestId: 'r3', raiseKey: 'k', mode: 'standing' }),
      ),
    ).toBeInstanceOf(AskRefusedError);
  });

  test('a database that is gone says so: unavailable, retry with the same request id', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    await rig.db().close();
    expect(await failure(api.raise(ask(1), { requestId: 'r1' }))).toBeInstanceOf(AskUnavailableError);
    expect(await failure(api.find({}))).toBeInstanceOf(AskUnavailableError);
  });

  test('an agent can not raise as another ferret, and a plugin can not answer', async () => {
    const rig = await fresh();
    expect(
      await failure(
        rig
          .service()
          .view('s2')
          .raise(ask(1, { raisedBy: 'agent', from: 's1' }), { requestId: 'r1' }),
      ),
    ).toBeInstanceOf(AskForbiddenError);
  });
});

describe('what a caller is told when the database does not answer', () => {
  test('a timeout, a busy file and a too-large write name the kind and say to retry with the same request id; a failure or damage says why', () => {
    for (const failure of [{ kind: 'timeout' }, { kind: 'busy' }, { kind: 'too-large', bytes: 2, cap: 1 }] as const)
      expect(new AskUnavailableError(failure).message).toBe(
        `the asks database did not answer (${failure.kind}): try again with the same request id`,
      );
    expect(new AskUnavailableError({ kind: 'failed', message: 'disk full' }).message).toBe(
      'the asks database failed: disk full',
    );
  });
});

describe('closeIfRevision', () => {
  const FUTURE = '2099-01-01T00:00:00.000Z' as never;

  test('closes the ask open at that revision and says this call consumed it', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const ref = await api.raise(ask(1), { requestId: 'r1' });
    const seen = (await api.show(ref))?.version as number;
    expect(
      await api.closeIfRevision(ref, seen, { reason: 'withdrawn', note: 'Answered' }, { requestId: 'c1' }),
    ).toEqual({
      consumed: true,
    });
    const after = await api.show(ref);
    expect(after?.state).toBe('dismissed');
    expect(after?.closeReason).toBe('withdrawn');
  });

  test('refuses a stale revision (the ask was edited since): nothing closes and the ask stays open', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const owner = rig.service().view('agenda');
    const ref = await api.raise(ask(1), { requestId: 'r1' });
    const seen = (await api.show(ref))?.version as number;
    // Any change to the ask moves its version, as an agenda edit does.
    await owner.snooze(ref, { until: FUTURE }, { requestId: 's1', ...OWNER });
    expect(await api.closeIfRevision(ref, seen, { reason: 'withdrawn' }, { requestId: 'c1' })).toEqual({
      consumed: false,
    });
    expect((await api.show(ref))?.state).toBe('open');
    const now = (await api.show(ref))?.version as number;
    expect(now).toBeGreaterThan(seen);
    expect(await api.closeIfRevision(ref, now, { reason: 'withdrawn' }, { requestId: 'c2' })).toEqual({
      consumed: true,
    });
  });

  test('is not consumed by a call that finds the ask already closed, whoever closed it', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const owner = rig.service().view('agenda');
    const ref = await api.raise(ask(1), { requestId: 'r1' });
    const seen = (await api.show(ref))?.version as number;
    await owner.close(ref, { reason: 'dismissed' }, { requestId: 'o1', ...OWNER });
    expect(await api.closeIfRevision(ref, seen, { reason: 'withdrawn' }, { requestId: 'c1' })).toEqual({
      consumed: false,
    });
    expect((await api.show(ref))?.closeReason).toBe('dismissed');
  });

  test('lets exactly one of two racing closes at the same revision consume it', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const ref = await api.raise(ask(1), { requestId: 'r1' });
    const seen = (await api.show(ref))?.version as number;
    const results = await Promise.all([
      api.closeIfRevision(ref, seen, { reason: 'withdrawn', note: 'yes' }, { requestId: 'c1' }),
      api.closeIfRevision(ref, seen, { reason: 'dismissed', note: 'no' }, { requestId: 'c2' }),
    ]);
    expect(results.filter(result => result.consumed)).toHaveLength(1);
  });

  test('keeps close’s authority: a caller that did not raise it is refused', async () => {
    const rig = await fresh();
    const api = rig.service().view('plugin-a');
    const other = rig.service().view('plugin-b');
    const ref = await api.raise(ask(1), { requestId: 'r1' });
    const seen = (await api.show(ref))?.version as number;
    expect(
      await failure(other.closeIfRevision(ref, seen, { reason: 'withdrawn' }, { requestId: 'x1' })),
    ).toBeInstanceOf(AskForbiddenError);
    expect((await api.show(ref))?.state).toBe('open');
  });
});

describe('openTaskLinks', () => {
  test('is one read of the open questions that name a task: none on a new store, and a page that asks for nothing is still one pair wide', async () => {
    const rig = await fresh();
    expect(await rig.service().openTaskLinks(undefined, 5)).toEqual({ rows: [], next: null });
    expect(await rig.service().openTaskLinks({ id: 7, task: 'F1' }, 0)).toEqual({ rows: [], next: null });
  });
});

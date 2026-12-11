import { afterAll, expect, test } from 'bun:test';
import { appendFile as appendFileAsync, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { AskRef } from '../../../../contract/v2/index.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';

const CHILD = new URL('../../../support/daemon/asks-crash-child.ts', import.meta.url).pathname;
const homes: string[] = [];
afterAll(async () => {
  for (const home of homes) await rm(home, { recursive: true, force: true });
});
const fresh = async (): Promise<string> => {
  const home = await mkdtemp(`${tmpdir()}/fy-asks-kill-`);
  homes.push(home);
  return home;
};

/** Runs the child until it has reported `after` finished acts, then kills it with SIGKILL (no cleanup, no flush). */
async function runAndKill(home: string, scenario: string, count: number, after: number): Promise<number> {
  const child = Bun.spawn(['bun', CHILD, home, scenario, String(count), home], { stdout: 'pipe', stderr: 'inherit' });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let seen = 0;
  let buffer = '';
  while (seen < after) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value);
    seen = buffer.split('\n').filter(line => /^(done|sent) /u.test(line)).length;
  }
  child.kill('SIGKILL');
  await child.exited;
  return seen;
}

const lines = async (path: string): Promise<string[]> =>
  (await readFile(path, 'utf8').catch(() => '')).split('\n').filter(line => line !== '');

test('raise: killed mid-list then replayed, every ask exists exactly once, with its key', async () => {
  const home = await fresh();
  const killedAt = await runAndKill(home, 'raise', 60, 20);
  expect(killedAt).toBeGreaterThanOrEqual(20);
  expect(killedAt).toBeLessThan(60);
  const rig = await asksRig({ home });
  try {
    const api = rig.service().view('plugin-a');
    // The replay: the same 60 requests from a fresh process (the ones that landed answer their first result).
    const refs: AskRef[] = [];
    for (let n = 1; n <= 60; n += 1)
      refs.push(
        await api.raise(
          { kind: 'yesno', title: `Ask ${n}`, why: 'why', raisedBy: 'daemon' },
          { requestId: `r${n}`, raiseKey: `k${n}` },
        ),
      );
    expect(new Set(refs).size).toBe(60);
    const all = await api.find({ limit: 200 });
    expect(all.rows).toHaveLength(60);
    expect(new Set(all.rows.map(row => row.title)).size).toBe(60);
    for (let n = 1; n <= 60; n += 1) expect((await api.find({ key: `k${n}` })).rows).toHaveLength(1);
    const keys = await rig.db().read<{ n: number }>('SELECT count(*) AS n FROM raise_keys');
    expect(keys.ok && keys.value[0]?.n).toBe(60);
  } finally {
    await rig.dispose();
  }
}, 60_000);

test('answer: killed mid-list then replayed, one act and one version bump per ask; apply ran once per answer id (twice only across the crash)', async () => {
  const home = await fresh();
  const setup = await asksRig({ home });
  const plugin = setup.service().view('plugin-a');
  for (let n = 1; n <= 40; n += 1)
    await plugin.raise({ kind: 'yesno', title: `Ask ${n}`, why: 'why', raisedBy: 'daemon' }, { requestId: `r${n}` });
  await setup.dispose();
  await runAndKill(home, 'answer', 40, 12);
  const rig = await asksRig({ home });
  try {
    const api = rig.service().view('plugin-a');
    const applied: string[] = [];
    api.registerSource({
      apply: async answer => {
        applied.push(answer.answerId);
        return 'applied';
      },
    });
    const owner = rig.service().view('agenda');
    for (let n = 1; n <= 40; n += 1)
      await owner.answer(`A${n}` as AskRef, { effect: 'approve' }, { requestId: `a${n}`, by: 'host' });
    const feed = (await api.answers({})).rows;
    expect(feed).toHaveLength(40);
    expect(new Set(feed.map(row => row.answerId)).size).toBe(40);
    const sequences = feed.map(row => row.sequence);
    expect(new Set(sequences).size).toBe(40);
    for (let n = 1; n <= 40; n += 1) {
      const shown = await api.show(`A${n}` as AskRef);
      expect(shown?.state).toBe('answered');
      expect(shown?.version).toBe(2);
    }
    const before = await lines(`${home}/applied.log`);
    for (const id of new Set(before)) expect(before.filter(line => line === id).length).toBeLessThanOrEqual(1);
    // Retrying the whole list once more changes nothing and applies nothing.
    const appliedAfterReplay = applied.length;
    for (let n = 1; n <= 40; n += 1)
      await owner.answer(`A${n}` as AskRef, { effect: 'approve' }, { requestId: `a${n}`, by: 'host' });
    expect(applied).toHaveLength(appliedAfterReplay);
    expect((await api.answers({})).rows).toHaveLength(40);
  } finally {
    await rig.dispose();
  }
}, 90_000);

test('close: killed mid-list then replayed, every ask closed once with one dismiss act', async () => {
  const home = await fresh();
  const setup = await asksRig({ home });
  const plugin = setup.service().view('plugin-a');
  for (let n = 1; n <= 40; n += 1)
    await plugin.raise({ kind: 'yesno', title: `Ask ${n}`, why: 'why', raisedBy: 'daemon' }, { requestId: `r${n}` });
  await setup.dispose();
  await runAndKill(home, 'close', 40, 12);
  const rig = await asksRig({ home });
  try {
    const owner = rig.service().view('agenda');
    for (let n = 1; n <= 40; n += 1)
      await owner.close(`A${n}` as AskRef, { reason: 'dismissed' }, { requestId: `c${n}`, by: 'host' });
    const acts = await rig
      .db()
      .read<{ n: number; d: number }>('SELECT count(*) AS n, count(DISTINCT ask_id) AS d FROM ask_acts');
    expect(acts.ok && [acts.value[0]?.n, acts.value[0]?.d]).toEqual([40, 40]);
    for (let n = 1; n <= 40; n += 1) expect((await owner.show(`A${n}` as AskRef))?.version).toBe(2);
  } finally {
    await rig.dispose();
  }
}, 90_000);

test('tell: killed mid-list then replayed, one outbox effect per send id', async () => {
  const home = await fresh();
  await runAndKill(home, 'tell', 60, 20);
  const rig = await asksRig({ home });
  try {
    const vault = rig.service().view('vault');
    let queued = 0;
    for (let n = 1; n <= 60; n += 1) if ((await vault.tell?.(`f${n}`, `hello ${n}`, `s${n}`)) === 'queued') queued += 1;
    expect(queued).toBeLessThanOrEqual(40);
    const effects = await rig
      .db()
      .read<{ n: number; d: number }>(
        "SELECT count(*) AS n, count(DISTINCT effect_id) AS d FROM outbox WHERE kind = 'deliver'",
      );
    expect(effects.ok && [effects.value[0]?.n, effects.value[0]?.d]).toEqual([60, 60]);
  } finally {
    await rig.dispose();
  }
}, 60_000);

test('drain: killed between a send and its complete, the replay re-sends the SAME send id and leaves nothing behind', async () => {
  const home = await fresh();
  const setup = await asksRig({ home });
  const vault = setup.service().view('vault');
  for (let n = 1; n <= 50; n += 1) await vault.tell?.(`f${n}`, `hello ${n}`, `s${n}`);
  // Drain it in a child and kill it midway.
  await setup.dispose();
  await runAndKill(home, 'drain', 50, 10);
  const rig = await asksRig({ home, clockSkewMs: 120_000 });
  try {
    const sent = new Set<string>(await lines(`${home}/sent.log`));
    const store = rig.store();
    const { OutboxDrainer } = await import('../../../../daemon/lib/drainer.ts');
    // The killed child leased what it had claimed for 60 s; this rig's database clock runs two minutes on, so those leases have run out.
    const drainer = new OutboxDrainer({
      store,
      nowMs: () => Date.now(),
      warn: () => undefined,
      delivery: () => ({ send: async (_ferret, _text, sendId) => void sent.add(sendId) }),
    });
    for (let round = 0; round < 5; round += 1) await drainer.drain();
    expect(sent.size).toBe(50);
    expect(sent.has('tell:vault:s1')).toBe(true);
    const left = await rig.db().read<{ n: number }>('SELECT count(*) AS n FROM outbox');
    expect(left.ok && left.value[0]?.n).toBe(0);
  } finally {
    await rig.dispose();
  }
}, 90_000);

/** Runs the `deliver` scenario to the named point, where the child kills ITSELF with SIGKILL; the exit status proves it did. */
async function deliverAndDie(home: string, killAt: string): Promise<void> {
  const child = Bun.spawn(['bun', CHILD, home, 'deliver', '1', home, killAt], { stdout: 'pipe', stderr: 'inherit' });
  await child.exited;
  expect(child.signalCode).toBe('SIGKILL');
}

/**
 * One ferret's ask, answered by the owner, killed at a NAMED point; then the same process steps replayed from a fresh
 * process (a daemon restart whose database clock is past the dead holder's lease). Whatever the point, the ferret is
 * delivered ONE distinct send id, the ask is answered once with one act, and nothing is left in the outbox.
 */
async function replayAfter(point: string): Promise<{ sent: string[]; sendIds: Set<string> }> {
  const home = await fresh();
  await deliverAndDie(home, point);
  const rig = await asksRig({ home, clockSkewMs: 120_000 });
  try {
    const own = rig.service().view('s1');
    const owner = rig.service().view('agenda');
    const ref = await own.raise(
      { kind: 'yesno', title: 'Ask', why: 'why', raisedBy: 'agent', from: 's1' },
      { requestId: 'r1' },
    );
    expect(`${ref}`).toBe('A1');
    await owner.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' });
    const { OutboxDrainer } = await import('../../../../daemon/lib/drainer.ts');
    const drainer = new OutboxDrainer({
      store: rig.store(),
      nowMs: () => Date.now(),
      warn: () => undefined,
      delivery: () => ({
        send: async (_ferret, _text, sendId) => await appendFileAsync(`${home}/sent.log`, `${sendId}\n`),
      }),
    });
    for (let round = 0; round < 3; round += 1) await drainer.drain();
    const shown = await own.show(ref);
    expect([shown?.state, shown?.version]).toEqual(['answered', 2]);
    const acts = await rig.db().read<{ n: number }>('SELECT count(*) AS n FROM ask_acts');
    expect(acts.ok && acts.value[0]?.n).toBe(1);
    const left = await rig.db().read<{ n: number }>('SELECT count(*) AS n FROM outbox');
    expect(left.ok && left.value[0]?.n).toBe(0);
    const sent = await lines(`${home}/sent.log`);
    return { sent, sendIds: new Set(sent) };
  } finally {
    await rig.dispose();
  }
}

test('kill -9 right after the ask is written: the answer replays and the ferret hears it once', async () => {
  const { sent, sendIds } = await replayAfter('after-ask');
  expect(sendIds.size).toBe(1);
  expect(sent).toHaveLength(1);
}, 60_000);

test('kill -9 right after the answer and its outbox row commit: the drain delivers the one queued effect once', async () => {
  const { sent, sendIds } = await replayAfter('after-outbox');
  expect(sendIds.size).toBe(1);
  expect(sent).toHaveLength(1);
}, 60_000);

test('kill -9 while delivering with the lease held: the lease runs out, one delivery, nothing was sent twice', async () => {
  const { sent, sendIds } = await replayAfter('in-delivery');
  expect(sendIds.size).toBe(1);
  expect(sent).toHaveLength(1);
}, 60_000);

test('kill -9 after the delivery, before complete: the same send id goes out again (the ferret dedupes on it), one distinct delivery', async () => {
  const { sent, sendIds } = await replayAfter('after-send');
  expect(sendIds.size).toBe(1);
  expect(sent).toEqual([...sendIds, ...sendIds]);
}, 60_000);

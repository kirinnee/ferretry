import { afterAll, expect, test } from 'bun:test';
import { failure } from '../../../../contract/testing/v2.ts';
import { isOwner } from '../../../../contract/v2/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});
const fresh = async (options: Parameters<typeof asksRig>[0] = {}) => {
  const rig = await asksRig(options);
  rigs.push(rig);
  return rig;
};
/** Turns of the event loop: the database answers on them, so waiting for the work of an act is waiting for turns, never for a clock. */
const turns = async (count: number): Promise<void> => {
  for (let turn = 0; turn < count; turn += 1) await new Promise(resolve => setImmediate(resolve));
};
const PAST = '2026-12-08T12:00:00.500Z' as never;

test('M5: wake() waits for an answer in flight on the same ask, so apply runs once', async () => {
  const rig = await fresh();
  const plugin = rig.service().view('plugin-a');
  const owner = rig.service().view('agenda');
  let applied = 0;
  let release = (): void => undefined;
  const gate = new Promise<void>(resolve => (release = resolve));
  plugin.registerSource({
    apply: async () => {
      applied += 1;
      await gate;
      return 'applied';
    },
  });
  const ref = await plugin.raise({ kind: 'yesno', title: 't', why: 'w', raisedBy: 'daemon' }, { requestId: 'r1' });
  await owner.snooze(ref, { until: PAST }, { requestId: 's1', by: 'host' });
  const answering = failure(owner.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' }));
  await turns(30);
  void turns(60).then(release);
  await rig.service().wake();
  expect(await answering).toBeUndefined();
  expect(applied).toBe(1);
  expect((await plugin.show(ref))?.state).toBe('answered');
}, 30_000);

test('M5: a standing re-raise waits for an answer in flight on the same ask, so apply runs once', async () => {
  const rig = await fresh();
  const plugin = rig.service().view('plugin-a');
  const owner = rig.service().view('agenda');
  let applied = 0;
  let release = (): void => undefined;
  const gate = new Promise<void>(resolve => (release = resolve));
  plugin.registerSource({
    apply: async () => {
      applied += 1;
      await gate;
      return 'applied';
    },
  });
  const notice = { kind: 'notice', title: 'n', why: 'first words', raisedBy: 'daemon' } as const;
  const ref = await plugin.raise(notice, { requestId: 'r1', raiseKey: 'plugin-a.n', mode: 'standing' });
  const answering = failure(owner.answer(ref, { effect: 'done' }, { requestId: 'a1', by: 'host' }));
  await turns(30);
  void turns(60).then(release);
  const again = await plugin.raise(
    { ...notice, why: 'second words' },
    { requestId: 'r2', raiseKey: 'plugin-a.n', mode: 'standing' },
  );
  expect(await answering).toBeUndefined();
  expect(applied).toBe(1);
  // The first ask closed under the answer, so the re-wording is a NEW ask (a cause that comes back is said again).
  expect(again).not.toBe(ref);
}, 30_000);

test('M6: apply has a deadline: the answer stays owed, the ask is not wedged, one warning', async () => {
  const warnings: string[] = [];
  const rig = await fresh({ applyDeadlineMs: 60, warn: message => void warnings.push(message) });
  const plugin = rig.service().view('plugin-a');
  const owner = rig.service().view('agenda');
  let stuck = true;
  plugin.registerSource({ apply: async () => (stuck ? await new Promise<never>(() => undefined) : 'applied') });
  const ref = await plugin.raise({ kind: 'yesno', title: 't', why: 'w', raisedBy: 'daemon' }, { requestId: 'r1' });
  const error = await failure(owner.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' }));
  expect((error as { code?: string }).code).toBe('source_timeout');
  expect((await plugin.show(ref))?.state).toBe('open');
  expect(warnings).toHaveLength(1);
  // Not wedged: the same answer, asked again, is applied once the raiser answers.
  stuck = false;
  expect(await failure(owner.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' }))).toBeUndefined();
  expect((await plugin.show(ref))?.state).toBe('answered');
  expect(warnings).toHaveLength(1);
}, 30_000);

test('a dismissal stores the real by in the feed: a lead’s is never the owner’s, and no one is recorded as having ANSWERED it', async () => {
  const rig = await fresh();
  rig.leads.set('sub', 'lead');
  const plugin = rig.service().view('plugin-a');
  const lead = rig.service().view('lead');
  const owner = rig.service().view('agenda');
  const raise = async (n: number) =>
    await plugin.raise(
      { kind: 'yesno', title: `t${n}`, why: 'w', raisedBy: 'daemon', from: 'sub' },
      { requestId: `r${n}` },
    );
  const closed = await raise(1);
  const effect = await raise(2);
  const ownerClosed = await raise(3);
  await lead.close(closed, { reason: 'dismissed' }, { requestId: 'c1' });
  await lead.answer(effect, { effect: 'dismiss' }, { requestId: 'c2' });
  await owner.close(ownerClosed, { reason: 'dismissed' }, { requestId: 'c3', by: 'device:phone' });
  for (const ref of [closed, effect, ownerClosed]) {
    const shown = await plugin.show(ref);
    expect([shown?.state, shown?.answeredBy]).toEqual(['dismissed', undefined]);
  }
  const feed = (await plugin.answers({})).rows.map(row => ({ ask: row.ask, by: row.by, effect: row.answer.effect }));
  expect(feed).toEqual([
    { ask: closed, by: 'lead', effect: 'dismiss' },
    { ask: effect, by: 'lead', effect: 'dismiss' },
    { ask: ownerClosed, by: 'device:phone', effect: 'dismiss' },
  ]);
  // What a reader that acts only on the owner's word sees: the lead's dismissals are not the owner's.
  expect(feed.map(row => isOwner(row.by))).toEqual([false, false, true]);
}, 30_000);

test('M3: after the deadline a DIFFERENT answer never overlaps the stuck apply; it is refused source_busy and stays owed', async () => {
  const warnings: string[] = [];
  const rig = await fresh({ applyDeadlineMs: 40, warn: message => void warnings.push(message) });
  const plugin = rig.service().view('plugin-a');
  const owner = rig.service().view('agenda');
  const entered: string[] = [];
  let release: (() => void) | undefined;
  plugin.registerSource({
    apply: async applying => {
      entered.push(applying.answer.effect);
      if (applying.answer.effect === 'approve' && release === undefined)
        await new Promise<void>(resolve => (release = resolve));
      return 'applied';
    },
  });
  const ref = await plugin.raise({ kind: 'permission', title: 't', why: 'w', raisedBy: 'daemon' }, { requestId: 'r1' });
  // 1. The approve hangs past the deadline: source_timeout, the ask is open.
  expect(
    ((await failure(owner.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' }))) as { code?: string })
      .code,
  ).toBe('source_timeout');
  // 2. A different answer while it is still running: refused, and apply is NOT entered again.
  const busy = await failure(owner.answer(ref, { effect: 'reject' }, { requestId: 'a2', by: 'host' }));
  expect((busy as { code?: string }).code).toBe('source_busy');
  expect(entered).toEqual(['approve']);
  expect((await plugin.show(ref))?.state).toBe('open');
  // 4. The raiser settles: the ask is free, and the owed different answer is now applied.
  release?.();
  await turns(60);
  expect(await failure(owner.answer(ref, { effect: 'reject' }, { requestId: 'a2', by: 'host' }))).toBeUndefined();
  expect(entered).toEqual(['approve', 'reject']);
  expect((await plugin.show(ref))?.state).toBe('answered');
  expect(warnings).toHaveLength(1);
}, 30_000);

test('M3: the same answer, asked again while the first apply still hangs, reaches apply again (the answer id makes it safe)', async () => {
  const rig = await fresh({ applyDeadlineMs: 40 });
  const plugin = rig.service().view('plugin-a');
  const owner = rig.service().view('agenda');
  let calls = 0;
  plugin.registerSource({
    apply: async () => {
      calls += 1;
      if (calls === 1) await new Promise<never>(() => undefined);
      return 'applied';
    },
  });
  const ref = await plugin.raise({ kind: 'yesno', title: 't', why: 'w', raisedBy: 'daemon' }, { requestId: 'r1' });
  expect(
    ((await failure(owner.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' }))) as { code?: string })
      .code,
  ).toBe('source_timeout');
  expect(await failure(owner.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' }))).toBeUndefined();
  expect(calls).toBe(2);
}, 30_000);

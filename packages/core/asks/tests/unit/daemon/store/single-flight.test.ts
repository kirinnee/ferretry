import { afterAll, expect, test } from 'bun:test';
import { failure } from '../../../../contract/testing/v2.ts';
import type { AskRef } from '../../../../contract/v2/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});

test('two answers in flight at once: the raiser applies ONE, the owner’s, and the lead’s losing answer is refused before apply', async () => {
  const rig = await asksRig();
  rigs.push(rig);
  rig.leads.set('sub', 'lead');
  const plugin = rig.service().view('plugin-a');
  const applied: string[] = [];
  let running = 0;
  let overlapped = false;
  plugin.registerSource({
    apply: async answer => {
      running += 1;
      overlapped ||= running > 1;
      await Bun.sleep(50);
      applied.push(`${answer.by}:${answer.answer.effect}`);
      running -= 1;
      return 'applied';
    },
  });
  const ref = await plugin.raise(
    { kind: 'permission', title: 't', why: 'w', raisedBy: 'daemon', from: 'sub' },
    { requestId: 'r1' },
  );
  const owner = rig.service().view('agenda');
  const lead = rig.service().view('lead');
  // The owner's reject is in flight first; the lead's approve arrives while apply is still running.
  const first = failure(owner.answer(ref as AskRef, { effect: 'reject' }, { requestId: 'o1', by: 'host' }));
  await Bun.sleep(5);
  const second = failure(lead.answer(ref as AskRef, { effect: 'approve' }, { requestId: 'l1' }));
  const [firstError, secondError] = await Promise.all([first, second]);
  expect(firstError).toBeUndefined();
  expect((secondError as { code?: string }).code).toBe('closed');
  expect(overlapped).toBe(false);
  expect(applied).toEqual(['host:reject']);
  const shown = await plugin.show(ref);
  expect([shown?.state, shown?.answeredBy]).toEqual(['answered', 'host']);
  expect((await plugin.answers({})).rows.map(row => `${row.by}:${row.answer.effect}`)).toEqual(['host:reject']);
}, 30_000);

test('what the raiser did with an answer reaches who gave it, the same again for the same request, and the ask is answered', async () => {
  const rig = await asksRig();
  rigs.push(rig);
  const plugin = rig.service().view('plugin-a');
  let applied = 0;
  plugin.registerSource({
    apply: async () => {
      applied += 1;
      return { did: 'Started: Wren' };
    },
  });
  const ref = await plugin.raise({ kind: 'yesno', title: 't', why: 'w', raisedBy: 'daemon' }, { requestId: 'r1' });
  const give = async () =>
    await rig.service().answer('asks', ref, { effect: 'approve' }, { requestId: 'a1', by: 'device:one' });
  expect(await give()).toEqual({ did: 'Started: Wren' });
  expect(await give()).toEqual({ did: 'Started: Wren' });
  expect(applied).toBe(1);
  expect((await plugin.show(ref))?.state).toBe('answered');
}, 30_000);

test('two owner devices answering at once: one apply, one act', async () => {
  const rig = await asksRig();
  rigs.push(rig);
  const plugin = rig.service().view('plugin-a');
  const applied: string[] = [];
  plugin.registerSource({
    apply: async answer => {
      await Bun.sleep(30);
      applied.push(answer.by);
      return 'applied';
    },
  });
  const ref = await plugin.raise({ kind: 'yesno', title: 't', why: 'w', raisedBy: 'daemon' }, { requestId: 'r1' });
  const owner = rig.service().view('agenda');
  const errors = await Promise.all([
    failure(owner.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'device:one' })),
    failure(owner.answer(ref, { effect: 'reject' }, { requestId: 'a2', by: 'device:two' })),
  ]);
  expect(errors.filter(error => error !== undefined)).toHaveLength(1);
  expect(applied).toHaveLength(1);
  expect((await plugin.answers({})).rows).toHaveLength(1);
}, 30_000);

test('a refused apply frees the ask for the next answer in line, and only then does that one apply', async () => {
  const rig = await asksRig();
  rigs.push(rig);
  const plugin = rig.service().view('plugin-a');
  let calls = 0;
  plugin.registerSource({
    apply: async () => {
      calls += 1;
      await Bun.sleep(20);
      return calls === 1 ? { refused: 'not yet', kind: 'transient' } : 'applied';
    },
  } as never);
  const ref = await plugin.raise({ kind: 'yesno', title: 't', why: 'w', raisedBy: 'daemon' }, { requestId: 'r1' });
  const owner = rig.service().view('agenda');
  const [refused, again] = await Promise.all([
    failure(owner.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' })),
    failure(owner.answer(ref, { effect: 'approve' }, { requestId: 'a2', by: 'host' })),
  ]);
  expect((refused as { code?: string }).code).toBe('source_refused');
  expect(again).toBeUndefined();
  expect(calls).toBe(2);
}, 30_000);

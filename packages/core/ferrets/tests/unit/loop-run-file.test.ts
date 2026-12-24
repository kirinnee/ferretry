import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { FerretFiles, FerretLoopRunFiles } from '../../contract/index.ts';
import { ferretId } from '../../contract/testing/index.ts';
import { loopStampStore } from '../../daemon/lib/ferrets/loop-stamp.ts';
import { inheritedLoop } from '../../daemon/lib/ferrets/loop-admission.ts';

const id = ferretId('invented');
const run = { task: 'F12', generation: 1 };
const world = () => {
  const disk = new MemoryStateFolder();
  disk.plant(
    FerretFiles,
    '{"format":1,"id":"invented","name":"Invented","role":"helper","harness":"codex","runner":"tmux","folder":"/work/example","state":"stopped","createdAt":"2026-01-01T00:00:00.000Z","stateAt":"2026-01-01T00:00:00.000Z"}',
    id,
  );
  const state = disk.port([FerretFiles, FerretLoopRunFiles]);
  return { disk, state, stamp: loopStampStore(state, 'home-a') };
};

test('missing and ended stamps are outside; active stamps are separate and never rewrite ferret.json', async () => {
  const w = world();
  const before = [...w.disk.files].filter(([path]) => path.endsWith('ferret.json'));
  expect(await w.stamp.read(id)).toEqual({ missing: true });
  await w.stamp.write(id, run);
  expect(await w.stamp.read(id)).toEqual({ run: { ...run, home: 'home-a' } });
  await w.stamp.write(id, undefined);
  expect(await w.state.read(FerretLoopRunFiles, id)).toEqual({ ok: true, value: { state: 'ended', home: 'home-a' } });
  expect(await w.stamp.read(id)).toEqual({});
  await w.stamp.write(id, { task: 'F13', generation: 2 });
  expect((await w.stamp.read(id)).run?.task).toBe('F13');
  expect([...w.disk.files].filter(([path]) => path.endsWith('ferret.json'))).toEqual(before);
});

test('a copied or moved stamp retains its origin home, across a new reader and a new login', async () => {
  const w = world();
  await w.stamp.write(id, run);
  const other = loopStampStore(w.state, 'home-b');
  expect(await other.read(id)).toEqual({ run: { ...run, home: 'home-a' } });
  await other.write(id, (await other.read(id)).run);
  expect((await other.read(id)).run?.home).toBe('home-a');
});

test('a damaged existing stamp is inside and refuses inherited starts; a proved end writes good ended', async () => {
  const w = world();
  w.disk.plant(FerretLoopRunFiles, '{', id);
  expect(await w.stamp.read(id)).toEqual({ unreadable: true });
  const answer = inheritedLoop({ origin: { kind: 'agent', ferret: id }, record: () => ({ loopRunUnreadable: true }) });
  expect(answer.ok).toBe(false);
  if (!answer.ok) expect(answer.sentence).toContain('start a new ferret there yourself');
  await w.stamp.write(id, undefined);
  expect(await w.stamp.read(id)).toEqual({});
  expect((await w.state.read(FerretLoopRunFiles, id)).ok).toBe(true);
});

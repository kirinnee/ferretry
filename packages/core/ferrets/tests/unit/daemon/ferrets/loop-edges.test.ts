import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { FerretFiles, FerretLoopRunFiles, PERSON_ORIGIN, type FerretRecord } from '../../../../contract/index.ts';
import { ferretId } from '../../../../contract/testing/index.ts';
import { loopStampStore } from '../../../../daemon/lib/ferrets/loop-stamp.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { readFerretDocuments } from '../../../../daemon/lib/registry/ferret-disk.ts';
import { additivesFixture } from './additives-fixture.ts';

const run = { task: 'F12', generation: 1, home: 'invented-home' };
const world = () => {
  const w = additivesFixture({});
  const disk = new MemoryStateFolder();
  const state = disk.port([FerretLoopRunFiles]);
  const stamp = loopStampStore(state, run.home);
  w.ports.loopStamp = stamp;
  w.ports.after = () => () => {};
  w.ports.stateHomeHolding = async () => undefined;
  w.ports.loopStart = () => ({ admit: async () => ({ allow: true }) });
  return { ...w, disk, state, stamp };
};
const child = () => ferretId('child');
const named = (w: ReturnType<typeof world>) => {
  w.ports.newId = child;
  w.ports.newName = () => 'child';
};

test('a ferret whose run stamp cannot be read takes no membership, and says so', async () => {
  const w = world();
  w.disk.plant(FerretLoopRunFiles, '{', w.id);
  await expect(w.service.setLoopRun(w.id, run)).rejects.toThrow('The run stamp cannot be read');
});

test('a ferret of one run is never given another', async () => {
  const w = world();
  await w.service.setLoopRun(w.id, run);
  await expect(w.service.setLoopRun(w.id, { task: 'F99', generation: 1, home: run.home })).rejects.toThrow(
    'already belongs to another run',
  );
});

test('a stamp that goes missing from a damaged mark stays damaged until it is repaired', async () => {
  const w = world();
  w.disk.plant(FerretLoopRunFiles, '{', w.id);
  await w.service.get(w.id, { forLaunch: true });
  await w.state.remove(FerretLoopRunFiles, w.id);
  await w.service.get(w.id, { forLaunch: true });
  expect((await w.service.get(w.id))?.loopRunUnreadable).toBe(true);
});

test('without a clock the money of a run cannot be checked, so a resume is refused in words', async () => {
  const w = world();
  await w.stamp.write(w.id, run);
  (w.ports as { after?: unknown }).after = undefined;
  const resumed = await w.service.resume(w.id, undefined, { origin: PERSON_ORIGIN });
  expect(resumed.ok).toBe(false);
  if (!resumed.ok) expect(resumed.error.reason).toContain('the clock is unavailable');
});

test('an answer from Loops that is neither a yes nor a sentence is a refusal, not a start', async () => {
  const w = world();
  await w.stamp.write(w.id, run);
  w.ports.loopStart = () => ({ admit: async () => ({ allow: false, sentence: '' }) as never });
  const resumed = await w.service.resume(w.id, undefined, { origin: PERSON_ORIGIN });
  expect(resumed.ok).toBe(false);
});

test('a start that fails before its record is written gives the admission back', async () => {
  const w = world();
  named(w);
  let released = 0;
  w.ports.loopStart = () => ({
    admit: async () => ({ allow: true }),
    release: async () => {
      released += 1;
    },
  });
  w.ports.save = async () => {
    throw new Error('disk full');
  };
  await w.service.start({ folder: '/work', by: 'loop' }, PERSON_ORIGIN, { loopRun: run }).catch(() => undefined);
  expect(released).toBe(1);
  expect(w.registry.get(child())).toBeUndefined();
});

test('a start admitted at the door and refused again at its launch stops the new ferret', async () => {
  const w = world();
  named(w);
  let asked = 0;
  w.ports.loopStart = () => ({
    admit: async () => {
      asked += 1;
      return asked === 1
        ? { allow: true }
        : { allow: false, sentence: 'Stopped at $3.12 of the $3.00.', refusal: { kind: 'needs-yes', scope: 'run' } };
    },
  });
  const started = await w.service.start({ folder: '/work', by: 'loop' }, PERSON_ORIGIN, { loopRun: run });
  expect(started).toMatchObject({ ok: false, error: { code: 'refused', money: { kind: 'needs-yes' } } });
  expect(w.registry.get(child())?.state).toBe('stopped');
});

test('a start Loops answers as outside its run at the launch keeps no membership', async () => {
  const w = world();
  named(w);
  let asked = 0;
  w.ports.loopStart = () => ({
    admit: async () => {
      asked += 1;
      return asked === 1 ? { allow: true } : { allow: true, outside: true };
    },
  });
  const started = await w.service.start({ folder: '/work', by: 'loop' }, PERSON_ORIGIN, { loopRun: run });
  expect(started.ok).toBe(true);
  expect(w.registry.get(child())?.loopRun).toBeUndefined();
  expect(await w.state.read(FerretLoopRunFiles, child())).toMatchObject({ ok: true, value: { state: 'ended' } });
});

test('a new ferret whose own stamp cannot be read is refused before it is recorded', async () => {
  const w = world();
  named(w);
  w.disk.plant(FerretLoopRunFiles, '{', child());
  const started = await w.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
  expect(started).toMatchObject({ ok: false, error: { money: { kind: 'unknown' } } });
  expect(w.registry.get(child())).toBeUndefined();
});

test('a start that names another run than the stamp on disk is refused', async () => {
  const w = world();
  named(w);
  await w.stamp.write(child(), { task: 'F20', generation: 1, home: run.home });
  const started = await w.service.start({ folder: '/work', by: 'loop' }, PERSON_ORIGIN, { loopRun: run });
  expect(started.ok).toBe(false);
  if (!started.ok) expect(started.error.reason).toContain('names different runs');
});

test('without a stamp store a trusted start keeps the run it was given', async () => {
  const w = world();
  named(w);
  w.ports.loopStamp = undefined;
  const started = await w.service.start({ folder: '/work', by: 'loop' }, PERSON_ORIGIN, { loopRun: run });
  expect(started.ok).toBe(true);
  expect(w.registry.get(child())?.loopRun).toMatchObject({ task: run.task, generation: run.generation });
});

test('the stamp store says unreadable for a file that is there with nothing readable in it, and for a read that throws', async () => {
  const there = loopStampStore(
    {
      read: async () => ({ ok: true, value: undefined }),
      version: async () => 'v1',
      write: async () => undefined,
      remove: async () => undefined,
    } as never,
    'h',
  );
  expect(await there.read(child())).toEqual({ unreadable: true });
  const throwing = loopStampStore(
    {
      read: async () => {
        throw new Error('io');
      },
      version: async () => undefined,
      write: async () => undefined,
      remove: async () => undefined,
    } as never,
    'h',
  );
  expect(await throwing.read(child())).toEqual({ unreadable: true });
});

test('Loops reaches setLoopRun through its own port, and no other consumer does', async () => {
  const w = world();
  const loops = ferretsPort(w.service, 'loops');
  await loops.setLoopRun?.(w.id, run);
  expect((await w.service.get(w.id))?.loopRun).toMatchObject({ task: run.task });
  expect(ferretsPort(w.service, 'board').setLoopRun).toBeUndefined();
});

test('the disk read of a ferret names a damaged stamp, and an active one as its run', async () => {
  const id = child();
  const record = { format: 1, id, folder: '/work' } as unknown as FerretRecord;
  const reading = (loop: unknown) =>
    ({
      read: async (file: unknown) =>
        file === FerretFiles
          ? { ok: true, value: record }
          : file === FerretLoopRunFiles
            ? loop
            : { ok: true, value: undefined },
      version: async () => undefined,
    }) as never;
  const damaged = await readFerretDocuments(reading({ ok: false, error: { file: 'loop-run.json' } }), id);
  expect(damaged.kind === 'read' && damaged.documents.record.loopRunUnreadable).toBe(true);
  const active = await readFerretDocuments(
    reading({ ok: true, value: { state: 'active', task: 'F12', generation: 3, home: 'h' } }),
    id,
  );
  expect(active.kind === 'read' && active.documents.record.loopRun).toEqual({ task: 'F12', generation: 3, home: 'h' });
});

for (const [what, stamped] of [
  ['another generation of the same task', { task: 'F12', generation: 2, home: run.home }],
  ['another home of the same run', { task: 'F12', generation: 1, home: 'another-home' }],
] as const)
  test(`a start that names ${what} than the stamp on disk is refused`, async () => {
    const w = world();
    named(w);
    await w.stamp.write(child(), stamped);
    const started = await w.service.start({ folder: '/work', by: 'loop' }, PERSON_ORIGIN, { loopRun: run });
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error.reason).toContain('names different runs');
  });

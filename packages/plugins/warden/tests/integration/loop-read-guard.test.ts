import { expect, test } from 'bun:test';
import type { ConversationApi, TranscriptEvent } from '@ferretry/plugin-conversation/contract';
import { LoopReadGuard } from '../../daemon/adapters/loop-read-guard.ts';
import { failures, LOOP_NOW, loopIso } from '../support/loop-events.ts';

const rig = (over: { mark?: string | undefined } = {}) => {
  const world = {
    now: LOOP_NOW - 2000,
    mark: over.mark as string | undefined,
    events: [] as TranscriptEvent[],
    reads: 0,
  };
  const conversation = {
    transcriptEvents: async () => {
      world.reads += 1;
      return { ok: true as const, value: { v: 1 as const, ferret: 'f0', events: world.events } };
    },
  } as unknown as Pick<ConversationApi, 'transcriptEvents'>;
  const guard = new LoopReadGuard({
    conversation,
    liveness: { ledger: () => (world.mark === undefined ? undefined : { lastTranscriptAt: world.mark }) },
    nowMs: () => world.now,
  });
  return { world, guard };
};

const target = { id: 'f0', turnStartedAt: loopIso(LOOP_NOW - 60_000) };

test('reads a ferret the first time, and sees a circle that formed after that first look', async () => {
  const { world, guard } = rig({ mark: 'a' });
  expect((await guard.read(target)).kind).toBe('clear');
  world.now = LOOP_NOW;
  world.mark = 'b';
  world.events = failures();
  expect((await guard.read(target)).kind).toBe('loop');
  expect(world.reads).toBe(2);
});

test('does not read again while the conversation has not moved, and has no opinion then', async () => {
  const { world, guard } = rig({ mark: 'a' });
  await guard.read(target);
  expect(await guard.read(target)).toEqual({ kind: 'unknown' });
  expect(world.reads).toBe(1);
});

test('reads a ferret whose last transcript instant is not known every time', async () => {
  const { world, guard } = rig();
  await guard.read(target);
  await guard.read(target);
  expect(world.reads).toBe(2);
});

test('counts no circle drawn before the first look: nobody is told about old circles after an update', async () => {
  const { world, guard } = rig({ mark: 'a' });
  world.now = LOOP_NOW;
  world.events = failures();
  expect((await guard.read(target)).kind).toBe('clear');
});

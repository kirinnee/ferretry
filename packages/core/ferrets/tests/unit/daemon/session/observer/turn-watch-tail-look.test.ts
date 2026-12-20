import { afterEach, describe, expect, it } from 'bun:test';
import type { FerretId, FerretRecord } from '../../../../../contract/index.ts';
import { FakeRunner, T0 as RECORD_T0 } from '../../../../../contract/testing/index.ts';
import { buildTurnWatch } from '../../../../../daemon/modules/turn-watch.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import { memoryStorage, RecordingLog, sessionConfig } from '../../../../support/daemon/storage.ts';

const AT = '2026-11-08T10:00:00.000Z';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** One live ferret on a fake pane, a watch whose timer the test ticks, and the looks handed to the tail. */
async function watch(withTail = true) {
  const made = await memoryStorage({ clock: { now: () => AT } });
  cleanups.push(async () => await made.storage.close());
  const id = parseSessionId('look-1');
  await made.storage.writeConfig(id, sessionConfig(id));
  await made.storage.writeState(id, { id, status: 'running', turn: 1, turnState: 'working', turnStateAt: AT });
  const runner = new FakeRunner();
  const handle = runner.adoptable(id as unknown as FerretId);
  const record = {
    format: 1,
    id: id as unknown as FerretId,
    name: id,
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    folder: '/work/look-1',
    state: 'working',
    handle,
    createdAt: RECORD_T0,
    stateAt: RECORD_T0,
  } as FerretRecord;
  const looks: { ferret: string; frame: string; text: string }[] = [];
  let timer: (() => void) | undefined;
  const { host } = buildTurnWatch({
    storage: made.storage,
    tail: { tail: async () => ({ kind: 'unresolved' }) },
    record: () => record,
    runner: () => runner,
    turnObserved: async () => undefined,
    ...(withTail ? { tailLook: (ferret, look) => void looks.push({ ferret, ...look }) } : {}),
    clock: { now: () => AT },
    every: (_intervalMs, tick) => {
      timer = tick;
      return () => undefined;
    },
    yieldToLoop: async () => undefined,
    log: new RecordingLog(),
  });
  host.arm();
  const tick = async () => {
    timer?.();
    await new Promise(resolve => setTimeout(resolve, 20));
  };
  return { runner, handle, looks, tick, id };
}

describe('the turn watch hands each look to the tail', () => {
  it('passes the masked status text and the frame, and only a look that has both', async () => {
    const { runner, handle, looks, tick, id } = await watch();
    runner.screens.set(handle, {
      frame: 'f1',
      status: 'Do you want to run ls?',
      working: false,
      atPrompt: false,
      permission: true,
    });
    await tick();
    expect(looks).toEqual([{ ferret: id, frame: 'f1', text: 'Do you want to run ls?' }]);

    // a runner that offers no status lines, or no frame, has nothing to hand on
    runner.screens.set(handle, { frame: 'f2', working: false, atPrompt: true, permission: false });
    await tick();
    runner.screens.set(handle, { status: 'x', working: false, atPrompt: true, permission: false } as never);
    await tick();
    expect(looks).toHaveLength(1);
  });

  it('asks the tail every time (the tail decides what is a repeat) and a missing hook means no looks, as today', async () => {
    const withTail = await watch();
    withTail.runner.screens.set(withTail.handle, {
      frame: 'f1',
      status: 's',
      working: false,
      atPrompt: true,
      permission: false,
    });
    await withTail.tick();
    await withTail.tick();
    expect(withTail.looks.length).toBeGreaterThanOrEqual(1);

    const without = await watch(false);
    without.runner.screens.set(without.handle, {
      frame: 'f1',
      status: 's',
      working: false,
      atPrompt: true,
      permission: false,
    });
    await without.tick();
    expect(without.looks).toHaveLength(0);
  });

  it('a look that cannot be taken is no look', async () => {
    const { runner, looks, tick } = await watch();
    runner.look = async () => undefined;
    await tick();
    expect(looks).toHaveLength(0);
  });
});

import { afterEach, describe, expect, it } from 'bun:test';
import type { FerretId, FerretRecord } from '../../../../../contract/index.ts';
import { FakeRunner, T0 as RECORD_T0 } from '../../../../../contract/testing/index.ts';
import { buildTurnWatch } from '../../../../../daemon/modules/turn-watch.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import { memoryStorage, RecordingLog, sessionConfig } from '../../../../support/daemon/storage.ts';

const AT = '2026-11-08T10:00:00.000Z';
const LAST_TURN = '2026-11-08T09:00:04.000Z';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A STOPPED ferret on `runner` whose document still holds its last recorded turn, then one pass of the daemon's turn watch over it. */
async function stoppedThenWatched(runner: 'tmux' | 'acp'): Promise<Record<string, unknown>> {
  const made = await memoryStorage({ clock: { now: () => AT } });
  cleanups.push(async () => await made.storage.close());
  const id = parseSessionId(`last-turn-${runner}`);
  await made.storage.writeConfig(id, sessionConfig(id));
  await made.storage.writeState(id, { id, status: 'running', turn: 1, turnState: 'your-turn', turnStateAt: LAST_TURN });
  const record = {
    format: 1,
    id: id as unknown as FerretId,
    name: id,
    role: 'lead',
    harness: 'claude-code',
    runner,
    folder: '/work/last-turn',
    state: 'stopped',
    createdAt: RECORD_T0,
    stateAt: RECORD_T0,
  } as FerretRecord;
  let tick: (() => void) | undefined;
  const { host } = buildTurnWatch({
    storage: made.storage,
    tail: { tail: async () => ({ kind: 'unresolved' }) },
    record: () => record,
    live: () => [],
    runner: () => new FakeRunner(),
    turnObserved: async () => undefined,
    settleGone: async () => true,
    settleExited: async () => true,
    clock: { now: () => AT },
    every: (_intervalMs, run) => {
      tick ??= run;
      return () => undefined;
    },
    yieldToLoop: async () => undefined,
    log: new RecordingLog(),
  });
  host.arm();
  tick?.();
  await new Promise(resolve => setTimeout(resolve, 50));
  return (await made.storage.readState(id)) as Record<string, unknown>;
}

describe('the daemon turn watch over a stopped ferret', () => {
  it('clears its turn and keeps the date of its last turn when it has no tmux pane (the Agent process card still says it)', async () => {
    const after = await stoppedThenWatched('acp');

    expect(Object.hasOwn(after, 'turnState')).toBe(false);
    expect(after.turnStateAt).toBe(LAST_TURN);
  });

  it('clears the turn AND its date for a tmux ferret, exactly as before: nothing it shows changes', async () => {
    const after = await stoppedThenWatched('tmux');

    expect(Object.hasOwn(after, 'turnState')).toBe(false);
    expect(Object.hasOwn(after, 'turnStateAt')).toBe(false);
  });
});

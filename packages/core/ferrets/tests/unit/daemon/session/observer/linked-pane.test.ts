import { afterEach, describe, expect, it } from 'bun:test';
import { type FerretId, type FerretRecord, type RunnerHandle } from '../../../../../contract/index.ts';
import { FakeRunner, T0 as RECORD_T0 } from '../../../../../contract/testing/index.ts';
import { buildTurnWatch } from '../../../../../daemon/modules/turn-watch.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import { memoryStorage, RecordingLog, sessionConfig } from '../../../../support/daemon/storage.ts';

const AT = '2026-11-08T10:00:00.000Z';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A runner that counts the looks made through it. */
class CountingRunner extends FakeRunner {
  looks = 0;
  override async look(handle: RunnerHandle) {
    this.looks += 1;
    return await super.look(handle);
  }
}

/** One live ferret, on this machine or (`machine`) a linked one, and how many panes the watch looked at over a few ticks. */
const looksOf = async (machine: string | undefined): Promise<number> => {
  const made = await memoryStorage({ clock: { now: () => AT } });
  cleanups.push(async () => await made.storage.close());
  const id = parseSessionId('linked-1');
  await made.storage.writeConfig(id, sessionConfig(id));
  await made.storage.writeState(id, { id, status: 'running', turn: 1, turnState: 'working', turnStateAt: AT });
  const runner = new CountingRunner();
  const record = {
    format: 1,
    id: id as unknown as FerretId,
    name: id,
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    state: 'working',
    handle: runner.adoptable(id as unknown as FerretId),
    createdAt: RECORD_T0,
    stateAt: RECORD_T0,
    ...(machine === undefined
      ? { folder: '/work/linked-1' }
      : { machine, machineFolder: 'work', machineLedger: 'ledger-1' }),
  } as FerretRecord;
  let timer: (() => void) | undefined;
  const { host } = buildTurnWatch({
    storage: made.storage,
    tail: { tail: async () => ({ kind: 'unresolved' }) },
    record: () => record,
    runner: () => runner,
    turnObserved: async () => undefined,
    clock: { now: () => AT },
    every: (_intervalMs, tick) => {
      timer = tick;
      return () => undefined;
    },
    yieldToLoop: async () => undefined,
    log: new RecordingLog(),
  });
  host.arm();
  timer?.();
  await new Promise(resolve => setTimeout(resolve, 50));
  return runner.looks;
};

describe('the turn watch and a ferret on a linked machine', () => {
  it('looks at the pane of a ferret on this machine', async () => {
    expect(await looksOf(undefined)).toBeGreaterThan(0);
  });

  it('never looks at a pane for a linked ferret: that pane is on another machine', async () => {
    expect(await looksOf('h1')).toBe(0);
  });
});

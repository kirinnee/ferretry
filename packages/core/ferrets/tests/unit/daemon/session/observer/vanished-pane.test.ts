import { afterEach, describe, expect, it } from 'bun:test';
import type { FerretId, FerretRecord, RunnerExit, RunnerHandle } from '../../../../../contract/index.ts';
import { FakeRunner, T0 as RECORD_T0 } from '../../../../../contract/testing/index.ts';
import { buildTurnWatch } from '../../../../../daemon/modules/turn-watch.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import { memoryStorage, RecordingLog, sessionConfig } from '../../../../support/daemon/storage.ts';

const AT = '2026-11-08T10:00:00.000Z';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

interface Settled {
  readonly ferret: FerretId;
  readonly handle: string | undefined;
  readonly from: string;
  readonly reason: string;
}

/** Statuses of a ferret whose pane is still meant to be there (or is being made), though it is not running a turn. */
type ParkedStatus = 'rate_limited' | 'retrying' | 'kill_failed' | 'stalled' | 'starting' | 'created';

/** A live ferret on a fake pane, the turn watch over it, and a way to tick it once and let its settle land. */
async function watched(
  state: 'working' | 'idle' = 'working',
  status: 'running' | 'waiting' | 'completed' | 'failed' | 'stopped' | ParkedStatus = 'running',
  settleLands = false,
  bootPass?: { open: boolean },
) {
  const made = await memoryStorage({ clock: { now: () => AT } });
  cleanups.push(async () => await made.storage.close());
  const id = parseSessionId('vanish-1');
  await made.storage.writeConfig(id, sessionConfig(id));
  // A declared wait (and a converted v4 copy) has no turn state: the watch's roster drops it, so only the sweep can ask.
  await made.storage.writeState(
    id,
    status === 'running' ? { id, status, turn: 1, turnState: 'working', turnStateAt: AT } : { id, status, turn: 1 },
  );
  const runner = Object.assign(new FakeRunner(), { requireFerret: true });
  const record = {
    format: 1,
    id: id as unknown as FerretId,
    name: id,
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    folder: '/work/vanish-1',
    state,
    handle: runner.adoptable(id as unknown as FerretId),
    createdAt: RECORD_T0,
    stateAt: RECORD_T0,
  } as FerretRecord;
  const settled: Settled[] = [];
  const stillGones: Array<() => Promise<boolean>> = [];
  const settledExits: Array<{ ferret: FerretId; handle: string; exit: RunnerExit; from: string }> = [];
  const stillExiteds: Array<() => Promise<boolean>> = [];
  let timer: (() => void) | undefined;
  const log = new RecordingLog();
  const timers: Array<() => void> = [];
  const { host, startSweep } = buildTurnWatch({
    storage: made.storage,
    ...(bootPass === undefined ? {} : { bootPass }),
    tail: { tail: async () => ({ kind: 'unresolved' }) },
    record: () => record,
    live: () => [record],
    runner: () => runner,
    turnObserved: async () => undefined,
    settleGone: async (ferret, handle, exited, stillGone) => {
      settled.push({ ferret, handle, ...exited });
      stillGones.push(stillGone);
      // As the service does: a settle that lands leaves the record stopped, so nothing else notices it again.
      if (settleLands) (record as { state: string }).state = 'stopped';
      return true;
    },
    settleExited: async (ferret, handle, exit, from, stillExited) => {
      settledExits.push({ ferret, handle, exit, from });
      stillExiteds.push(stillExited);
      return true;
    },
    clock: { now: () => AT },
    every: (_intervalMs, tick) => {
      timers.push(tick);
      timer = timers[0];
      return () => undefined;
    },
    yieldToLoop: async () => undefined,
    log,
  });
  host.arm();
  const tick = async (): Promise<void> => {
    timer?.();
    await new Promise(resolve => setTimeout(resolve, 50));
  };
  /** One run of the 30 s sweep over every live registry record. */
  const sweep = async (): Promise<void> => {
    startSweep();
    timers[timers.length - 1]?.();
    await new Promise(resolve => setTimeout(resolve, 50));
  };
  return {
    made,
    log,
    runner,
    record,
    settled,
    stillGones,
    settledExits,
    stillExiteds,
    tick,
    sweep,
    id: id as unknown as FerretId,
  };
}

describe('a ferret whose terminal vanished', () => {
  it('is settled gone, on the handle it ran on, once the runner proves the pane is not there', async () => {
    const fleet = await watched('working');
    fleet.runner.reboot();

    await fleet.tick();

    expect(fleet.settled).toEqual([
      {
        ferret: fleet.id,
        handle: fleet.record.handle as string,
        from: 'running',
        reason: 'the agent is no longer running: its terminal is gone, so how it exited was not recorded',
      },
    ]);
  });

  it('is asked again inside the settle: a pane id reused by a relaunch is not the pane that vanished', async () => {
    const fleet = await watched('working');
    fleet.runner.reboot();
    await fleet.tick();
    const [stillGone] = fleet.stillGones;
    expect(await stillGone?.()).toBe(true);

    // A restart ran while the settle waited its turn: a live pane now answers to the ferret.
    fleet.runner.adoptable(fleet.id);

    expect(await stillGone?.()).toBe(false);
  });

  it('is settled gone by the sweep while its document says `waiting` (the watch never looks at it)', async () => {
    const fleet = await watched('working', 'waiting');
    fleet.runner.reboot();

    await fleet.tick();
    expect(fleet.settled).toEqual([]);
    await fleet.sweep();

    expect(fleet.settled.map(one => one.handle)).toEqual([fleet.record.handle as string]);
  });

  it('is asked about by the sweep and left alone while its pane is alive', async () => {
    const fleet = await watched('working', 'waiting');

    await fleet.sweep();

    expect(fleet.runner.goneAsked).toEqual([fleet.id]);
    expect(fleet.settled).toEqual([]);
  });

  it("is never asked about for a ferret on a linked machine: its pane is not on this machine, and its end is that machine's to say", async () => {
    const fleet = await watched('working', 'waiting');
    // A linked record names the runner key of the daemon's own, but holds no folder and no pane here.
    const linked = fleet.record as { machine?: string; machineFolder?: string; folder?: string };
    delete linked.folder;
    linked.machine = 'h1';
    linked.machineFolder = 'work';
    fleet.runner.reboot();

    await fleet.tick();
    await fleet.sweep();

    expect(fleet.runner.goneAsked).toEqual([]);
    expect(fleet.settled).toEqual([]);
    expect(fleet.settledExits).toEqual([]);
  });

  it('is not asked about by the sweep once the registry says it is stopped', async () => {
    const fleet = await watched();
    fleet.runner.reboot();
    (fleet.record as { state: string }).state = 'stopped';

    await fleet.sweep();

    expect(fleet.runner.goneAsked).toEqual([]);
    expect(fleet.settled).toEqual([]);
  });

  it('says it was between turns when it was idle', async () => {
    const fleet = await watched('idle');
    fleet.runner.reboot();

    await fleet.tick();

    expect(fleet.settled.map(one => one.from)).toEqual(['awaiting_user']);
  });

  it('is left alone while its pane is alive', async () => {
    const fleet = await watched();

    await fleet.tick();

    expect(fleet.runner.goneAsked).toEqual([]);
    expect(fleet.settled).toEqual([]);
  });

  it('is left alone when the runner cannot prove the terminal gone', async () => {
    const fleet = await watched();
    fleet.runner.reboot();
    fleet.runner.goneAnswer = false;

    await fleet.tick();

    expect(fleet.runner.goneAsked).toEqual([fleet.id]);
    expect(fleet.settled).toEqual([]);
  });

  it('is left alone, and the watch keeps going, when the runner cannot answer', async () => {
    const fleet = await watched();
    fleet.runner.reboot();
    fleet.runner.goneAnswer = 'throw';

    await fleet.tick();

    expect(fleet.settled).toEqual([]);
  });

  it('is not settled once the registry says it is stopped (an owner stop is never turned into a gone terminal)', async () => {
    const fleet = await watched();
    fleet.runner.reboot();
    (fleet.record as { state: string }).state = 'stopped';

    await fleet.tick();

    expect(fleet.runner.goneAsked).toEqual([]);
    expect(fleet.settled).toEqual([]);
  });
});

describe('FX3: a live ferret with NO handle (a converted v4 copy)', () => {
  /** The fleet of `watched`, its record then stripped of the handle the converter dropped. */
  async function converted(state: 'working' | 'idle' = 'working') {
    const fleet = await watched(state, 'waiting');
    delete (fleet.record as { handle?: string }).handle;
    return fleet;
  }

  it('is settled gone by the sweep, on NO handle, once the runner proves its terminal is not there', async () => {
    const fleet = await converted();
    fleet.runner.reboot();

    await fleet.sweep();

    expect(fleet.settled).toEqual([
      {
        ferret: fleet.id,
        handle: undefined,
        from: 'running',
        reason: 'the agent is no longer running: its terminal is gone, so how it exited was not recorded',
      },
    ]);
  });

  it('says it was between turns when it was idle', async () => {
    const fleet = await converted('idle');
    fleet.runner.reboot();

    await fleet.sweep();

    expect(fleet.settled.map(one => one.from)).toEqual(['awaiting_user']);
  });

  it('is asked again inside the settle, by the ferret', async () => {
    const fleet = await converted();
    fleet.runner.reboot();
    await fleet.sweep();
    const [stillGone] = fleet.stillGones;
    expect(await stillGone?.()).toBe(true);

    fleet.runner.adoptable(fleet.id);

    expect(await stillGone?.()).toBe(false);
  });

  it('is left alone when the runner says its terminal is there, and no dead pane is looked for (it names no pane)', async () => {
    const fleet = await converted();

    await fleet.sweep();

    expect(fleet.runner.goneAsked).toEqual([fleet.id]);
    expect(fleet.runner.exitedAsked).toEqual([]);
    expect(fleet.settled).toEqual([]);
    expect(fleet.settledExits).toEqual([]);
  });

  it('is left alone when the runner cannot prove the terminal gone', async () => {
    const fleet = await converted();
    fleet.runner.reboot();
    fleet.runner.goneAnswer = false;

    await fleet.sweep();

    expect(fleet.settled).toEqual([]);
  });

  it('is not asked about once the registry says it is stopped', async () => {
    const fleet = await converted();
    fleet.runner.reboot();
    (fleet.record as { state: string }).state = 'stopped';

    await fleet.sweep();

    expect(fleet.runner.goneAsked).toEqual([]);
    expect(fleet.settled).toEqual([]);
  });
});

describe('a ferret whose pane is kept dead (the harness was killed or crashed)', () => {
  it('is settled with how it ended, on the handle it ran on, by the watch', async () => {
    const fleet = await watched('working');
    fleet.runner.die(fleet.record.handle as RunnerHandle, { signal: 9 });

    await fleet.tick();

    expect(fleet.settledExits).toEqual([
      {
        ferret: fleet.id,
        handle: fleet.record.handle as string,
        exit: { signal: 9 },
        from: 'running',
      },
    ]);
    // A terminal that is there is no vanished terminal.
    expect(fleet.settled).toEqual([]);
  });

  it('is settled by the sweep while its document says `waiting` (the watch never looks at it)', async () => {
    const fleet = await watched('working', 'waiting');
    fleet.runner.die(fleet.record.handle as RunnerHandle, { status: 1 });

    await fleet.tick();
    expect(fleet.settledExits).toEqual([]);
    await fleet.sweep();

    expect(fleet.settledExits.map(one => one.exit)).toEqual([{ status: 1 }]);
  });

  it('says it was between turns when it was idle', async () => {
    const fleet = await watched('idle');
    fleet.runner.die(fleet.record.handle as RunnerHandle, { status: 2 });

    await fleet.tick();

    expect(fleet.settledExits.map(one => one.from)).toEqual(['awaiting_user']);
  });

  it('is asked again inside the settle: a live pane a relaunch put on the same handle is not the dead one', async () => {
    const fleet = await watched('working');
    const handle = fleet.record.handle as RunnerHandle;
    fleet.runner.die(handle, { signal: 9 });
    await fleet.tick();
    const [stillExited] = fleet.stillExiteds;
    expect(await stillExited?.()).toBe(true);

    // The relaunch cleared the corpse and a live pane answers on the very same handle.
    fleet.runner.deadPanes.delete(handle);

    expect(await stillExited?.()).toBe(false);
  });

  it('is never read dead while its pane is alive', async () => {
    const fleet = await watched('working', 'waiting');

    await fleet.sweep();

    expect(fleet.runner.exitedAsked).toEqual([[fleet.id, fleet.record.handle as RunnerHandle]]);
    expect(fleet.settledExits).toEqual([]);
  });

  it('is left alone, and the watch keeps going, when the runner cannot answer', async () => {
    const fleet = await watched('working');
    fleet.runner.die(fleet.record.handle as RunnerHandle, { signal: 9 });
    fleet.runner.exitedAnswer = 'throw';

    await fleet.tick();

    expect(fleet.settledExits).toEqual([]);
  });

  it('is not asked about once the registry says it is stopped (an owner stop is never turned into a crash)', async () => {
    const fleet = await watched();
    fleet.runner.die(fleet.record.handle as RunnerHandle, { signal: 2 });
    (fleet.record as { state: string }).state = 'stopped';

    await fleet.tick();
    await fleet.sweep();

    expect(fleet.runner.exitedAsked).toEqual([]);
    expect(fleet.settledExits).toEqual([]);
  });
});

describe('a ferret whose session document already recorded how it ended (done / failed)', () => {
  for (const status of ['completed', 'failed'] as const) {
    it(`is NOT settled gone by the sweep once its document says \`${status}\`: no second session.exited, no status overwrite`, async () => {
      const fleet = await watched('working', status);
      fleet.runner.reboot();

      await fleet.sweep();
      await fleet.tick();

      expect(fleet.settled).toEqual([]);
      expect(fleet.settledExits).toEqual([]);
    });

    it(`is NOT settled as exited by the sweep once its document says \`${status}\` (a dead pane kept after the outcome)`, async () => {
      const fleet = await watched('working', status);
      fleet.runner.die(fleet.record.handle as RunnerHandle, { signal: 9 });

      await fleet.sweep();

      expect(fleet.settledExits).toEqual([]);
      expect(fleet.settled).toEqual([]);
    });
  }

  it('is not settled when the outcome lands between the proof and the settle: the second ask says no', async () => {
    const fleet = await watched('working', 'waiting');
    fleet.runner.reboot();
    await fleet.sweep();
    const [stillGone] = fleet.stillGones;
    expect(await stillGone?.()).toBe(true);

    // `signal done` recorded the ferret's outcome while the settle waited its turn in the ferret's queue.
    const id = fleet.id as unknown as ReturnType<typeof parseSessionId>;
    await fleet.made.storage.writeState(id, { id, status: 'completed', turn: 1 });

    expect(await stillGone?.()).toBe(false);
  });

  it('is still settled while its document claims a live agent (the runner proof decides, as before)', async () => {
    const fleet = await watched('working', 'waiting');
    fleet.runner.reboot();

    await fleet.sweep();

    expect(fleet.settled).toHaveLength(1);
  });
});

describe('a ferret whose session document says something other than a recorded outcome', () => {
  // rate_limited is a LIVE-pane status in 5.0 (the peers' limit patch), so a tmux session that dies under it must settle.
  for (const status of ['rate_limited', 'retrying', 'kill_failed', 'stalled', 'starting', 'created'] as const) {
    it(`is settled gone by the sweep when its pane vanished under \`${status}\` (that status is no outcome)`, async () => {
      const fleet = await watched('working', status);
      fleet.runner.reboot();

      await fleet.sweep();

      expect(fleet.settled).toHaveLength(1);
      expect(fleet.settled[0]?.reason).toContain('its terminal is gone');
      // The settle's own second proof, taken in the ferret's queue, holds too.
      expect(await fleet.stillGones[0]?.()).toBe(true);
    });
  }

  it('is settled gone by a failed look when it is rate limited (an idle record too)', async () => {
    const fleet = await watched('idle', 'rate_limited');
    fleet.runner.reboot();

    await fleet.tick();

    expect(fleet.settled).toEqual([expect.objectContaining({ ferret: fleet.id, from: 'awaiting_user' })]);
  });

  it("is NOT settled once its document says `stopped` (the owner's stop is a recorded outcome)", async () => {
    const fleet = await watched('working', 'stopped');
    fleet.runner.reboot();

    await fleet.sweep();
    await fleet.tick();

    expect(fleet.settled).toEqual([]);
  });
});

describe('the vanished-pane observers before the auto-resume boot pass has closed its recorder', () => {
  it('settle nothing from the sweep or a failed look while the gate is closed, and settle from the first tick after it opens', async () => {
    const gate = { open: false };
    const fleet = await watched('working', 'running', false, gate);
    fleet.runner.reboot();

    await fleet.sweep();
    await fleet.tick();
    expect(fleet.settled).toEqual([]);

    gate.open = true;
    await fleet.sweep();
    expect(fleet.settled).toHaveLength(1);
  });
});

describe('the sweep and a failed look noticing the same vanished terminal', () => {
  it('settle it once, however the two overlap, and the sweep that follows finds it stopped', async () => {
    const fleet = await watched('working', 'running', true);
    fleet.runner.reboot();

    // The look fails and the sweep ticks in the same instant: both notice, only one settle is asked.
    fleet.tick();
    await fleet.sweep();
    expect(fleet.settled).toHaveLength(1);

    // A later sweep reads the registry's own word: it is stopped, so nothing is asked and nothing is settled again.
    await fleet.sweep();
    await fleet.tick();
    expect(fleet.settled).toHaveLength(1);
    expect(fleet.log.lines.filter(line => line.level === 'warn')).toEqual([]);
  });
});

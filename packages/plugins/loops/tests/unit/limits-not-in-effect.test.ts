/**
 * THE FINDING, PROVED (24 Dec 2026): the spending and run limits of a loop are saved, shown and held, but nothing enforces them.
 *
 * `config/loops.yaml` `usdPerDay`, `runsPerDay`, `startsPerMinute`, `queueMax` and a project's `run.usd`, `perLoop.*`, `haltAfter`,
 * `selfHalt`, `usdPerDay`, `runsPerDay` reach the round runner through ONE channel, the `RoundLimits` port, and its real adapter
 * (`limitsAdapter`) hands over three numbers only: the machine's and the project's `concurrentRuns`, and the project's `run.minutes`.
 * `effectiveLimits` (contract/effective.ts), which would turn all of them into a decision, has no caller (the guard test
 * `round-starts-guard.test.ts` keeps that visible).
 *
 * Each test here uses the REAL adapter over REAL parsed files, the real round and run stores, and the real runner; only the
 * outside (ferrets, git, CI, the board) is a stand-in. The CONTROL (a key that IS read does stop a start) is what makes the
 * other rows mean something. When enforcement is built these rows turn red on purpose: change them then, not before.
 */
import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  MachineLoopCeilingSchema,
  ProjectLoopSettingsSchema,
} from '../../contract/index.ts';
import { limitsAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { HEAD_A, facts } from '../support/rounds-facts.ts';
import { CONFIG, rig, toReviewing } from '../support/rounds-rig.ts';

/** Every key nothing reads, set so low that it would stop everything if it were read. */
const TIGHT_MACHINE = MachineLoopCeilingSchema.parse({
  usdPerDay: 0.01,
  runsPerDay: 1,
  startsPerMinute: 1,
  queueMax: 1,
});
const TIGHT_PROJECT = ProjectLoopSettingsSchema.parse({
  run: { usd: 0.01 },
  perLoop: { usdPerDay: 0.01, runsPerDay: 1, maxRuns: 1, concurrent: 1 },
  haltAfter: 1,
  selfHalt: 1,
  usdPerDay: 0.01,
  runsPerDay: 1,
});

const adapter = (
  machine: ReturnType<typeof MachineLoopCeilingSchema.parse>,
  project: ReturnType<typeof ProjectLoopSettingsSchema.parse>,
) =>
  limitsAdapter({
    reconciler: { startGate: async () => ({ open: true }) },
    machine: () => machine,
    project: () => project,
  });

describe('the loop limits files, as the runner sees them', () => {
  test('every dollar and run limit set to almost nothing changes nothing the runner is told', async () => {
    const loose = adapter(DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS);
    const tight = adapter(TIGHT_MACHINE, TIGHT_PROJECT);
    expect(tight.ceiling('unfiled')).toEqual(loose.ceiling('unfiled'));
    expect(tight.roleMs('unfiled')).toBe(loose.roleMs('unfiled'));
    expect(await tight.gate('unfiled')).toEqual(await loose.gate('unfiled'));
  });

  test('CONTROL: the keys that ARE read do reach the runner', () => {
    const read = adapter(
      MachineLoopCeilingSchema.parse({ concurrentRuns: 3 }),
      ProjectLoopSettingsSchema.parse({ concurrentRuns: 2, run: { minutes: 5 } }),
    );
    expect(read.ceiling('unfiled')).toEqual({ machine: 3, project: 2 });
    expect(read.roleMs('unfiled')).toBe(5 * 60_000);
  });
});

describe('a round under limits that are far past on every count', () => {
  /** The same run twice, ticked the same number of times: which ferrets did it start, and is it still going? */
  const play = async (limits: ReturnType<typeof adapter>) => {
    const r = await rig({ ...CONFIG, runtimes: { builder: 'claude-build', reviewers: ['codex-a', 'glm-b'] } }, f => {
      f.task = facts({ size: 'medium' });
      f.limits = limits;
    });
    await toReviewing(r, HEAD_A);
    await r.ticks(1); // the second reviewer seat
    return {
      started: r.fakes.started.map(start => start.requestId),
      state: (await r.run())?.state,
      warnings: r.fakes.warnings,
    };
  };

  test('goes on exactly as under the default limits: same ferrets started, still active, nothing warned', async () => {
    const loose = await play(adapter(DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS));
    const tight = await play(adapter(TIGHT_MACHINE, TIGHT_PROJECT));
    expect(loose.started.length).toBeGreaterThanOrEqual(3);
    expect(tight).toEqual(loose);
    expect(tight.state).toBe('active');
    expect(tight.warnings).toEqual([]);
  });

  test('CONTROL: a limit that is read (live ferrets of the machine = 1) does hold the second seat back', async () => {
    const held = await play(
      adapter(MachineLoopCeilingSchema.parse({ concurrentRuns: 1 }), DEFAULT_PROJECT_LOOP_SETTINGS),
    );
    const loose = await play(adapter(DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS));
    expect(held.started.length).toBeLessThan(loose.started.length);
  });
});

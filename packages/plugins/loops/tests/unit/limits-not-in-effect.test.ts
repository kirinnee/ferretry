/**
 * THE SIX LOOP LIMITS THAT STILL DO NOTHING, PROVED (24 Dec 2026): `config/loops.yaml` `startsPerMinute` and `queueMax`, and a project's
 * `perLoop.maxRuns`, `perLoop.concurrent`, `haltAfter` and `selfHalt` are saved, shown and held, but nothing reads them. The round
 * runner is told limits through ONE channel, the `RoundLimits` port, whose real adapter (`limitsAdapter`) hands over three numbers only
 * (the machine's and the project's `concurrentRuns`, the project's `run.minutes`); the money and run counts reach it through the money
 * door (rounds/money.ts, `effectiveLimits`), and `effectiveLimits` reads none of these six into a decision.
 *
 * The limits that DO work have their own tests, not repeated here: the money per run, task, project and machine a day
 * (`rounds-money-boundaries.test.ts`, `money-settings-live.test.ts`), the runs a day (`money-review-liveness.test.ts`), and
 * `concurrentRuns` and `run.minutes` (`rounds-coverage.test.ts`, and the CONTROL below).
 *
 * Each test here uses the REAL adapter over REAL parsed files, the real round and run stores and the real runner; only the outside
 * (ferrets, git, CI, the board) is a stand-in. The CONTROL (a key that IS read does stop a start) is what makes the other rows mean
 * something. When one of these six is built, its row turns red on purpose: its builder deletes it here and takes it out of
 * contract/not-in-effect.ts.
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

/** The six keys nothing reads, set so low that they would stop everything if they were read. */
const TIGHT_MACHINE = MachineLoopCeilingSchema.parse({ startsPerMinute: 1, queueMax: 1 });
const TIGHT_PROJECT = ProjectLoopSettingsSchema.parse({
  perLoop: { maxRuns: 1, concurrent: 1 },
  haltAfter: 1,
  selfHalt: 1,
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
  test('the six limits set to almost nothing change nothing the runner is told', async () => {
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

describe('a round under the six limits set far below what it does', () => {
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

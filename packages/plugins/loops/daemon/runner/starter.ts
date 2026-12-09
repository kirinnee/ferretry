/**
 * START ONE RUN (PLAN §4, §5 step 5). The run's row is the lease:
 *
 *   1. `claim`   `queued → starting` in one guarded write (the picking itself)
 *   2. `reserve` the ferret's id for this run id, durably (F0): the same run id answers the same ferret, always
 *   3. write `runs.ferret` and `deadline_at` BEFORE anything is spawned
 *   4. `start`   with request id = run id (F0 probes the runner and attaches rather than spawning twice)
 *   5. `running`
 *
 * A daemon killed between any two of them leaves a `starting` row, and the boot drives it again from the top with the same ids:
 * `reserve` answers the same ferret, `start` finds the pane that exists. One ferret, whatever the crash.
 *
 * **Every run starts with `LaunchOrigin {kind: 'agent'}`, fenced.** The origin is a constant here, not a parameter: no loop, brief
 * or caller can ask for a person's or the daemon's, so a run never launches into the state home and never unfenced.
 */
import type { LaunchOrigin, StartFailure, StartRequest } from '@ferretry/core-ferrets/contract';
import type { EffectiveLimits } from '../../contract/index.ts';
import type { LoopFile } from '../../contract/index.ts';
import { requestDigest } from '@ferretry/kernel/worker-db';
import { buildBrief } from './brief.ts';
import type { RunnerPorts } from './ports.ts';
import type { RunnerRepo } from './repo.ts';
import type { RunView } from './state.ts';

export const RUN_ORIGIN: LaunchOrigin = { kind: 'agent' };

/** The loop as the starter needs it, read when the run starts (the file in effect NOW). */
export interface Definition {
  readonly file: LoopFile;
  readonly limits: EffectiveLimits;
}

export interface StarterDeps {
  readonly repo: RunnerRepo;
  readonly ports: RunnerPorts;
  readonly definition: (loopId: string) => Promise<Definition | undefined>;
}

/** A start the machine or the request cannot make however often it is tried: not a dead worker. */
const PERMANENT: ReadonlySet<StartFailure['code']> = new Set([
  'refused',
  'unservable_model',
  'folder',
  'state_home',
  'state_home_unresolved',
  'harness_not_installed',
]);

const MINUTE = 60_000;

export class Starter {
  constructor(private readonly deps: StarterDeps) {}

  /** Picks a queued run and starts it. `false` when another pass already took it. */
  async start(runId: string): Promise<boolean> {
    if (!(await this.deps.repo.claim(runId))) return false;
    await this.drive(runId);
    return true;
  }

  /** Drives a `starting` run from the top. Safe to repeat at any point: every step is idempotent on the run id. */
  async drive(runId: string): Promise<void> {
    const { repo, ports } = this.deps;
    const run = await repo.run(runId);
    if (run === undefined || run.state !== 'starting') return;
    const definition = await this.deps.definition(run.loopId);
    if (definition === undefined) return await this.fail(run, 'blocked', 'the loop has no file in effect');
    const folder = await ports.folderOf(run.project);
    if (folder === undefined) return await this.fail(run, 'blocked', `project ${run.project} has no folder to run in`);
    const digest = requestDigest({ run: runId });
    const reserved = await ports.lifecycle.reserve(runId, digest);
    if (!reserved.ok)
      return await this.fail(run, 'start-failed', `the ferret could not be reserved: ${reserved.error.code}`);
    await repo.markFerret(runId, reserved.value, ports.clock.nowMs() + definition.limits.runMinutes.value * MINUTE);
    // A replayed `markFerret` answers nothing: what matters is that the run is still ours to start.
    if ((await repo.run(runId))?.state !== 'starting') return;
    const started = await ports.lifecycle.start(await this.request(run, definition, folder), RUN_ORIGIN, {
      requestId: runId,
      digest,
    });
    if (!started.ok) {
      const { code, reason } = started.error;
      return await this.fail(run, PERMANENT.has(code) ? 'start-failed' : 'dead-worker', `${code}: ${reason}`);
    }
    await repo.markRunning(runId);
  }

  /** Re-drives every run a crash left `starting` (the boot). */
  async recover(): Promise<number> {
    const stuck = await this.deps.repo.starting();
    for (const run of stuck) await this.drive(run.runId);
    return stuck.length;
  }

  private async request(run: RunView, definition: Definition, folder: string): Promise<StartRequest> {
    const { file, limits } = definition;
    const key = file.card === undefined ? undefined : file.card.slice(1);
    const last = await this.deps.repo.lastReport(run.loopId, run.triggerKey);
    return {
      folder,
      name: `${file.title} ${run.runId}`.slice(0, 120),
      runtime: file.runtime,
      by: 'ferret',
      prompt: buildBrief({
        bin: this.deps.ports.bin,
        loopId: run.loopId,
        title: file.title,
        goal: file.goal,
        brief: file.brief,
        runId: run.runId,
        triggerKey: run.triggerKey,
        round: run.round,
        maxRounds: limits.maxRuns.value,
        minutes: limits.runMinutes.value,
        usd: limits.runUsd.value,
        lastReport: last,
        stopRule: file.stop.until === undefined ? 'the round limit' : `until ${file.stop.until}`,
      }),
      options: {
        mode: 'auto',
        purpose: 'other',
        label: `loop:${run.runId}`,
        ...(key === undefined ? {} : { card: key }),
      },
    };
  }

  private async fail(
    run: RunView,
    reasonClass: 'blocked' | 'start-failed' | 'dead-worker',
    text: string,
  ): Promise<void> {
    const { repo } = this.deps;
    // It never ran, so it cost nothing: a KNOWN zero (a dead worker's retry must not wait on spend nobody made).
    await repo.finish(run.runId, { state: 'failed', outcome: null, reasonClass, usd: 0 });
    await repo.journal(run.loopId, 'start-failed', `start:${reasonClass}`, `${run.runId}: ${text}`);
  }
}

/**
 * THE RUNNER (PLAN §5). The effectful shell around the pure rules: it reads one snapshot of the world (`snapshot()`), asks
 * `next()` what to do, applies the answer, and asks again until nothing new is decided (a run enqueued in one pass is started in
 * the next). Time is computed, not ticked: the answer carries the earliest instant it must look again, and ONE timer waits for it
 * (a 30-second job is the safety net under it).
 *
 * `boot()` is the only place a restart is handled, and it is short: record the boot (the crash-loop breaker reads them), drive
 * every run a crash left `starting` through the same idempotent steps, and tick. Deadlines need no arming of their own: a running
 * run past `deadline_at` is in the snapshot, so the rules ask for it to be stopped.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import type { Usage } from './admit.ts';
import { BREAKER_WINDOW_MS, breakerVerdict } from './breaker.ts';
import type { Deadlines } from './deadlines.ts';
import type { Definitions } from './definitions.ts';
import { derive } from './derive.ts';
import { MAX_DEAD_IN_A_ROW, next } from './next.ts';
import type { RunnerPorts, UsageHealth } from './ports.ts';
import type { DayUsage, RunnerRepo } from './repo.ts';
import type { StartGate } from '../lib/reconcile.ts';
import type { Starter } from './starter.ts';
import type { Decision, LiveRun, LoopView, RunnerState } from './state.ts';

const DAY_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;
/** A pass that enqueued or started something asks again; this bounds how many times in a row (200 loops due need two). */
const MAX_PASSES = 6;

export interface RunnerDeps {
  readonly repo: RunnerRepo;
  readonly ports: RunnerPorts;
  readonly definitions: Definitions;
  readonly usage: UsageHealth;
  readonly starter: Starter;
  readonly deadlines: Deadlines;
  /** L1's start gate: the halt row first, then the two files' standing. */
  readonly gate: (project: string) => Promise<StartGate>;
}

const sumUsage = (rows: readonly DayUsage[], alive: number): Usage => ({
  alive,
  dayRuns: rows.reduce((total, row) => total + row.runs, 0),
  dayUsdKnown: rows.reduce((total, row) => total + row.usd, 0),
  dayUnknown: rows.reduce((total, row) => total + row.unknown, 0),
});

export class Runner {
  private running: Promise<void> | undefined;
  private again = false;
  private holdUntil = 0;
  private cancelWake: (() => void) | undefined;

  constructor(private readonly deps: RunnerDeps) {}

  // ── boot and ticking ────────────────────────────────────────────────────────────────────────────────────────────

  /** A restart: the breaker first, then every run a crash left `starting`, then a pass. */
  async boot(): Promise<void> {
    const { repo, ports } = this.deps;
    await repo.boot();
    const now = ports.clock.nowMs();
    const verdict = breakerVerdict(await repo.bootsSince(now - BREAKER_WINDOW_MS), now);
    if (verdict.holding) {
      this.holdUntil = verdict.until;
      await repo.raise(verdict.raiseKey, null, verdict.text);
      await repo.journal(null, 'breaker', 'breaker', verdict.text);
    }
    await this.deps.starter.recover();
    await this.tick();
  }

  /** One decision pass (more while it keeps changing things). Calls that arrive during one are folded into one more pass. */
  tick(): Promise<void> {
    if (this.running !== undefined) {
      this.again = true;
      return this.running;
    }
    const pass = this.passes().finally(() => {
      this.running = undefined;
    });
    this.running = pass;
    return pass;
  }

  private async passes(): Promise<void> {
    do {
      this.again = false;
      let wake: number | undefined;
      for (let pass = 0; pass < MAX_PASSES; pass += 1) {
        const decisions = next(await this.snapshot());
        const result = await this.apply(decisions);
        wake = result.wake;
        if (!result.changed) break;
      }
      this.armWake(wake);
    } while (this.again);
  }

  private armWake(at: number | undefined): void {
    this.cancelWake?.();
    this.cancelWake = undefined;
    if (at === undefined) return;
    const { clock, log } = this.deps.ports;
    const delay = Math.max(at - clock.nowMs(), 0);
    this.cancelWake = clock.after(milliseconds(delay), () => {
      this.tick().catch((error: unknown) => log.warn('loops: a runner pass failed', { error: String(error) }));
    });
  }

  // ── applying what the rules decided ─────────────────────────────────────────────────────────────────────────────

  private async apply(decisions: readonly Decision[]): Promise<{ changed: boolean; wake: number | undefined }> {
    const { repo, starter, deadlines } = this.deps;
    let changed = false;
    let wake: number | undefined;
    for (const decision of decisions) {
      switch (decision.kind) {
        case 'enqueue': {
          const { kind: _kind, ...spec } = decision;
          const created = await repo.enqueue(spec);
          changed ||= created && decision.skip === undefined;
          break;
        }
        case 'supersede':
          changed =
            (await repo.skip(decision.runId, { reasonClass: 'superseded', text: 'its loop reached a newer slot' })) ||
            changed;
          break;
        case 'skip':
          changed = (await repo.skip(decision.runId, decision)) || changed;
          break;
        case 'start':
          changed = (await starter.start(decision.runId)) || changed;
          break;
        case 'retry':
          changed = (await repo.retry(decision.run)) || changed;
          break;
        case 'halt':
          changed =
            (await repo.halt(decision.loopId, decision.runId, decision.reasonClass, MAX_DEAD_IN_A_ROW)) || changed;
          await repo.raise(decision.raiseKey, decision.loopId, decision.text);
          break;
        case 'expire':
          await deadlines.expire(decision.runId);
          break;
        case 'ended':
          await deadlines.ended(decision.runId, decision.deadWorker);
          changed = true;
          break;
        case 'arm':
          await repo.arm(decision.loopId, decision.nextAt);
          break;
        case 'note':
          await repo.journal(decision.loopId, 'note', decision.reasonKey, decision.text);
          break;
        case 'raise':
          await repo.raise(decision.raiseKey, decision.loopId, decision.text);
          break;
        case 'wake':
          wake = decision.at;
          break;
      }
    }
    return { changed, wake };
  }

  // ── the snapshot ────────────────────────────────────────────────────────────────────────────────────────────────

  async snapshot(): Promise<RunnerState> {
    const { repo, ports, definitions } = this.deps;
    const now = ports.clock.nowMs();
    const [records, open, ended, usage, reasons] = await Promise.all([
      repo.loops(),
      repo.live(),
      repo.endedSince(now - DAY_MS),
      repo.usage(now - DAY_MS, now - MINUTE_MS),
      repo.lastReasons(),
    ]);
    const files = definitions.files();
    const gates = new Map<string, StartGate>();
    const parked = new Map<string, number | null>();
    const loops: LoopView[] = [];
    for (const record of records) {
      const file = files.get(record.slug);
      if (file === undefined) continue;
      const mine = open.filter(run => run.loopId === record.id);
      const queued = mine.filter(run => run.state === 'queued');
      const live: LiveRun[] = [];
      for (const run of mine.filter(each => each.state !== 'queued'))
        live.push({
          ...run,
          ferretEnded: run.state === 'running' && run.ferret !== null && (await this.ended(run.ferret)),
        });
      if (!gates.has(file.project)) gates.set(file.project, await this.deps.gate(file.project));
      if (queued.length > 0 && !parked.has(file.runtime))
        parked.set(file.runtime, await this.parkedUntil(file.runtime));
      const mineUsage = usage.filter(row => row.loopId === record.id);
      const continuing = !('every' in file.on);
      const { heads, deadHeads, deadStreak } = derive(
        ended.filter(run => run.loopId === record.id),
        mine,
        continuing,
      );
      loops.push({
        id: record.id,
        slug: record.slug,
        project: file.project,
        state: record.state,
        nextAt: record.nextAt,
        file,
        zone: file.tz ?? ports.zone(),
        limits: definitions.limitsOf(file),
        gate: gates.get(file.project) ?? { open: true },
        parkedUntil: parked.get(file.runtime) ?? null,
        usage: sumUsage(mineUsage, live.length),
        queued,
        live,
        heads,
        deadHeads,
        deadStreak,
        lastReasonKey: reasons.get(record.id) ?? null,
      });
    }
    const aliveRuns = open.filter(run => run.state !== 'queued');
    const projects = new Map<string, Usage>();
    for (const project of new Set(usage.map(row => row.project)))
      projects.set(
        project,
        sumUsage(
          usage.filter(row => row.project === project),
          aliveRuns.filter(run => run.project === project).length,
        ),
      );
    for (const project of new Set(aliveRuns.map(run => run.project)))
      if (!projects.has(project))
        projects.set(project, sumUsage([], aliveRuns.filter(run => run.project === project).length));
    return {
      now,
      loops,
      projects,
      machine: sumUsage(usage, aliveRuns.length),
      startsLastMinute: usage.reduce((total, row) => total + row.lastMinute, 0),
      usageUp: this.deps.usage.up,
      lastMachineReasonKey: reasons.get(null) ?? null,
      holdUntil: this.holdUntil,
    };
  }

  private async ended(ferret: FerretId): Promise<boolean> {
    try {
      return await this.deps.ports.ferretEnded(ferret);
    } catch {
      return false;
    }
  }

  /** A login whose quota cannot be read is not parked: a doubt about quota never stops work that limits already bound. */
  private async parkedUntil(runtime: string): Promise<number | null> {
    try {
      return await this.deps.ports.parkedUntil(runtime);
    } catch {
      return null;
    }
  }
}

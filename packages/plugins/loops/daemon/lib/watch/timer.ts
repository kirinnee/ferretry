/**
 * THE WATCH TIMER (job `loops-watch`, every 15 s). Each fire looks at the active watches and STARTS the probes that are due; it
 * does not wait for them, so one slow probe never holds the others. Everything it knows is in the database: a restarted
 * daemon runs only the latest due tick of each watch (Part D), and a probe that was in flight is simply due again.
 *
 * Rules kept here: a watch with no matching approval never runs (rule 1); a stopped watch is never due (D1); one probe per
 * watch at a time and at most `maxProbes` at once (rule 4); the lead must still exist, or the watch stops; a result that lands
 * after a stop, a restart or the window's end is dropped by the store's guard and never counted (D2, D3).
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { epochMs, type Instant } from '@ferretry/std';
import { stopWatch } from '../../../contract/index.ts';
import { approvedWatch } from './approval.ts';
import type { ProbeRunner } from './probes.ts';
import { countsForTick, plan, settle } from './step.ts';
import type { WatchRecord, WatchStore } from './store.ts';
import { pacificTime, type WakeSender, wakeMessage, wakeSendId } from './wake.ts';

const WATCH_LIST_LIMIT = 200;

export interface TimerDeps {
  readonly store: WatchStore;
  readonly runner: ProbeRunner;
  readonly clock: Clock;
  readonly wake: WakeSender;
  /** Whether the lead ferret still exists. */
  readonly leadExists: (lead: FerretId) => Promise<boolean>;
  /** The settings in effect now (`config/watch.yaml`). */
  readonly settings: () => { readonly brokenAfter: number; readonly maxProbes: number };
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

export class WatchTimer {
  readonly #flying = new Map<string, AbortController>();
  readonly #settling = new Set<Promise<void>>();

  constructor(private readonly deps: TimerDeps) {}

  /** Starts every probe that is due and returns; `settled()` waits for them. */
  async tick(): Promise<void> {
    const now = this.deps.clock.now();
    const rows = await this.deps.store.active(WATCH_LIST_LIMIT);
    for (const row of rows) {
      if (this.#flying.has(row.task)) continue;
      const step = plan(row.spec, row.stats, now);
      if (step.kind === 'end') {
        await this.deps.store.finish(row.task, row.stats, 'ended', row.stats);
        continue;
      }
      if (step.kind !== 'run') continue;
      // Rule 1, read again from the row: no approval for THIS spec, no probe.
      const approved = approvedWatch({ ...row, approvedDigest: row.approvedDigest });
      if (approved === undefined) continue;
      if (this.#flying.size >= this.deps.settings().maxProbes) break;
      const control = new AbortController();
      this.#flying.set(row.task, control);
      const work = this.check(row, step.tick, control)
        .catch((error: unknown) => this.deps.warn('a watch check failed', { task: row.task, error: String(error) }))
        .finally(() => {
          this.#flying.delete(row.task);
          this.#settling.delete(work);
        });
      this.#settling.add(work);
    }
  }

  /** Waits for every probe started so far. */
  async settled(): Promise<void> {
    while (this.#settling.size > 0) await Promise.allSettled([...this.#settling]);
  }

  /** A stop reached the daemon: the probe in flight is killed and its result will not be recorded. */
  abort(task: string): void {
    this.#flying.get(task)?.abort();
  }

  /** The daemon is stopping: nothing runs on. */
  shutdown(): void {
    for (const control of this.#flying.values()) control.abort();
  }

  private async check(row: WatchRecord, tick: Instant, control: AbortController): Promise<void> {
    const approved = approvedWatch(row);
    if (approved === undefined) return;
    if (!(await this.deps.leadExists(approved.lead))) {
      // Nobody to wake: the watch cannot do its one job. It stops, with the stop recorded (Part D's `stopWatch`).
      await this.deps.store.finish(row.task, row.stats, 'stopped', stopWatch(row.stats, this.deps.clock.now()));
      return;
    }
    const run = await this.deps.runner.run(approved, control.signal);
    if (control.signal.aborted) return;
    const finishedMs = epochMs(run.observation.at);
    if (!countsForTick(row.spec, run.startedAtMs, finishedMs)) return;
    const settled = settle({
      spec: row.spec,
      stats: row.stats,
      brokenReported: row.brokenReported,
      observation: run.observation,
      tick,
      brokenAfter: this.deps.settings().brokenAfter,
      format: pacificTime,
    });
    if (settled.wake !== undefined) {
      const sent = await this.deps.wake.send(
        approved.lead,
        wakeSendId(row.task, tick),
        wakeMessage(row.task, settled.wake),
      );
      if (!sent) return; // not recorded: the next fire runs this tick again and sends again (same send id: one message)
    }
    await this.deps.store.record(row.task, row.stats, {
      stats: settled.stats,
      brokenReported: settled.brokenReported,
      check: { tickAt: tick, at: run.observation.at, outcome: settled.outcome, reason: settled.reason },
    });
  }
}

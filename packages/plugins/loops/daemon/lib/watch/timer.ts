/**
 * THE WATCH TIMER (job `loops-watch`, every 15 s). Each fire looks at the active watches and STARTS the probes that are due; it
 * does not wait for them, so one slow probe never holds the others. Everything it knows is in the database: a restarted
 * daemon runs only the latest due tick of each watch (Part D), and a probe that was in flight is simply due again.
 *
 * Rules kept here: a watch with no matching approval never runs (rule 1); a stopped watch is never due (D1); one probe per
 * watch at a time and at most `maxProbes` at once (rule 4); the lead must still exist, or the watch stops; a result that lands
 * after a stop, a restart or the window's end is dropped by the store's guard (state, generation and last tick) and never
 * counted (D2, D3).
 *
 * A probe runs ONCE per tick, whatever happens after it: a wake that cannot be sent is kept (with its send id) and sent again
 * on its own, and a check that does not count still uses up its tick. Neither ever runs the probe again.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { epochMs, type Instant } from '@ferretry/std';
import { stopWatch } from '../../../contract/index.ts';
import type { LeadStanding } from '../lead-standing.ts';
import { type ApprovedWatch, approvedWatch } from './approval.ts';
import type { ProbeRunner } from './probes.ts';
import type { WatchFilters } from './filters.ts';
import type { WakeFile } from './wake-file.ts';
import { endFacts } from './window-end.ts';
import type { WindowEnds } from './window-ends.ts';
import { countsForTick, plan, settle } from './step.ts';
import type { WatchRecord, WatchStore } from './store.ts';
import { pacificTime, type WakeSender, wakeMessage, wakeSendId } from './wake.ts';

const WATCH_LIST_LIMIT = 200;
/** A wake that still cannot be sent after this long is dropped: a lead told a day late is told nothing useful. */
const WAKE_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface TimerDeps {
  readonly store: WatchStore;
  readonly runner: ProbeRunner;
  readonly clock: Clock;
  readonly wake: WakeSender;
  /** Tells the board and the lead how an ended window ended (E14): called each fire for what is still waiting. */
  readonly ends: Pick<WindowEnds, 'deliver'>;
  /** The decision API and the cheap model (E13): asked only when the fixed rules leave a doubt. */
  readonly filters: Pick<WatchFilters, 'ask'>;
  /** The folder a lead's probes run in (`undefined`: unreadable): an approval is bound to it, so a lead whose folder moved is asked about again. */
  readonly folderOf: (lead: FerretId) => string | undefined;
  /** Whether the lead ferret still exists. */
  readonly leadStanding: (lead: FerretId) => Promise<LeadStanding>;
  /** The settings in effect now (`config/watch.yaml`). */
  readonly settings: () => { readonly brokenAfter: number; readonly maxProbes: number };
  /** The wake file: the limit, the last reason said and the wakes of the last 24 hours (written BEFORE a wake is sent). */
  readonly wakes: WakeFile;
  /** A watch was stopped by its limit: the owner's items are looked at now. */
  readonly changed?: (task: string) => void;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

export class WatchTimer {
  readonly #flying = new Map<string, AbortController>();
  readonly #settling = new Set<Promise<void>>();
  /** Counts stops and shutdowns: a retry (it has no probe to abort) sends nothing when one landed during its checks. */
  #cancels = 0;

  constructor(private readonly deps: TimerDeps) {}

  /** Starts every probe that is due and returns; `settled()` waits for them. */
  async tick(): Promise<void> {
    await this.retryWakes();
    await this.deps.ends.deliver();
    const now = this.deps.clock.now();
    const all = await this.deps.store.active(WATCH_LIST_LIMIT);
    await this.deps.wakes.prune(new Map(all.map(row => [row.task, row.generation])), this.deps.clock.nowMs());
    const stopped = await this.finishLimitStops(all);
    const rows = all.filter(row => !stopped.has(row.task));
    for (const row of rows) {
      if (this.#flying.has(row.task)) continue;
      const step = plan(row.spec, row.stats, now);
      if (step.kind === 'end') {
        // The grid has no tick left, but a window ends when it PASSES: until then the watch idles, and a stop still counts as one.
        const facts = endFacts(row.spec, now, row.stats);
        if (facts === undefined) continue;
        await this.deps.store.finish(row.task, row, 'ended', row.stats, {
          facts,
          lead: row.lead,
          notify: true,
          at: now,
        });
        continue;
      }
      if (step.kind !== 'run') continue;
      // Rule 1: a watch nobody approved never runs. Whether the approval still stands for THIS spec, lead, folder and start is asked in
      // `check`, after the lead is looked at: a deleted lead stops its watch even when its folder can no longer be read.
      if (row.approvedDigest === null) continue;
      // A place is taken only by a watch that can really run NOW: a lead that is gone stops its watch, one not known yet (records still
      // loading) or a folder that cannot be read or no longer matches the approval costs nothing, so waiting or blocked watches never
      // keep an approved one from running on time.
      if (!(await this.eligible(row))) continue;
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

  /** Rule 1 on the row as it stands NOW: the approval must still be of this command, this lead, this lead's folder and this start. */
  private approvedNow(row: WatchRecord, wakeLimit: number | undefined): ReturnType<typeof approvedWatch> {
    return approvedWatch({
      wakeLimit,
      task: row.task,
      state: row.state,
      spec: row.spec,
      lead: row.lead,
      folder: this.deps.folderOf(row.lead as FerretId),
      startedAt: row.startedAt,
      generation: row.generation,
      approvedDigest: row.approvedDigest,
    });
  }

  /** The limit a start was approved with: its own number in the wake file, else (file missing or unreadable) the default, which adds nothing to the digest. */
  private async limitOf(row: WatchRecord): Promise<number | undefined> {
    const read = await this.deps.wakes.read(row.task, row.generation, this.deps.clock.nowMs());
    return read.ok ? read.facts.entry.limit : undefined;
  }

  /** Waits for every probe started so far. */
  async settled(): Promise<void> {
    while (this.#settling.size > 0) await Promise.allSettled([...this.#settling]);
  }

  /** A stop reached the daemon: the probe in flight is killed and its result will not be recorded. */
  abort(task: string): void {
    this.#cancels += 1;
    this.#flying.get(task)?.abort();
  }

  /** The daemon is stopping: nothing runs on. */
  shutdown(): void {
    this.#cancels += 1;
    for (const control of this.#flying.values()) control.abort();
  }

  /**
   * Sends again the wakes an earlier fire could not send. The probe is not run: the check is already recorded. EVERY retry goes through
   * the one door ({@link WakeFile.reserveWake}): the same tick is the same reservation (counted once), a wake that was never reserved
   * (one stored before the limit existed) is reserved now or not sent, and a stop mark, an unreadable file or a refused write sends nothing.
   */
  private async retryWakes(): Promise<void> {
    const waiting = await this.deps.store.unsent(WATCH_LIST_LIMIT, 0);
    for (const wake of waiting) {
      const cancels = this.#cancels;
      const row = await this.deps.store.get(wake.task);
      // The delivery belongs to the start it was queued under: a replacement start (a new generation) is never paired with it.
      if (row === undefined || row.generation !== wake.generation) continue;
      // Dropped, never sent: a lead told a day late is told nothing useful, (an owed wake of an EARLIER start is gone: a start deletes it in its own transaction).
      if (wake.tickAt < this.deps.clock.nowMs() - WAKE_RETRY_WINDOW_MS) {
        await this.deps.store.sent(wake.task, wake.tickAt);
        continue;
      }
      // Not approved now (stopped, another start waiting for approval, folder unreadable): no reservation, no send; it stays owed.
      if ((await this.standing(row)) === undefined) continue;
      const reserved = await this.deps.wakes.reserveWake({
        task: wake.task,
        generation: row.generation,
        nowMs: this.deps.clock.nowMs(),
        tick: wake.tickAt,
        reported: undefined,
        setReported: false,
      });
      if (reserved.kind !== 'ok') continue;
      // Asked again directly before the send: the reservation was awaited, and the stamp stays when this says no (one too many, never one too few).
      if ((await this.standing(row)) === undefined) continue;
      // A stop or shutdown that landed during the checks sends nothing (retries have no probe to abort, so the timer counts cancellations).
      if (cancels !== this.#cancels) continue;
      if (await this.send(wake.lead as FerretId, wake.sendId, wake.message))
        await this.deps.store.sent(wake.task, wake.tickAt);
    }
  }

  /**
   * May a wake go out NOW? The row as it stands: still active, the same start, the approval holds (the lead, the folder and the limit
   * are the ones approved, the folder can be read). `undefined`: no.
   */
  private async standing(row: WatchRecord): Promise<ReturnType<typeof approvedWatch>> {
    const now = await this.deps.store.get(row.task);
    if (now === undefined || now.state !== 'active' || now.generation !== row.generation) return undefined;
    // The wake file must be READABLE and hold no stop mark: a failed read is never the default limit here.
    const filed = await this.deps.wakes.read(now.task, now.generation, this.deps.clock.nowMs());
    if (!filed.ok || filed.facts.entry.limitStopped !== undefined) return undefined;
    const approved = this.approvedNow(now, filed.facts.entry.limit);
    return approved === undefined || approved.folder === undefined ? undefined : approved;
  }

  /** A send that throws is a send that did not happen: the wake is kept, never lost and never the reason a probe runs twice. */
  private async send(lead: FerretId, sendId: string, message: string): Promise<boolean> {
    try {
      return await this.deps.wake.send(lead, sendId, message);
    } catch (error) {
      this.deps.warn('a watch wake could not be sent', { error: String(error) });
      return false;
    }
  }

  /**
   * Is `approved` still the watch the owner approved, as the row stands NOW: active, the same start, the same lead and the lead's
   * folder is the one approved and can be read. Asked by the probe runner directly before it launches or reads.
   */
  async stillApproved(approved: ApprovedWatch, folder: string): Promise<boolean> {
    const row = await this.deps.store.get(approved.task);
    if (row === undefined) return false;
    const now = this.approvedNow(row, await this.limitOf(row));
    return (
      now !== undefined &&
      now.generation === approved.generation &&
      now.lead === approved.lead &&
      approved.folder !== undefined &&
      now.folder === approved.folder &&
      folder === approved.folder
    );
  }

  /** Can this approved row run now? A lead that is gone stops its watch here (nothing to wake); everything else that stops it is silent. */
  private async eligible(row: WatchRecord): Promise<boolean> {
    // First the lead, then the folder: a lead that is gone stops its watch, whatever can be read of its folder.
    const standing = await this.deps.leadStanding(row.lead as FerretId);
    if (standing === 'unknown') return false;
    if (standing === 'gone') {
      // Nobody to wake: the watch cannot do its one job. It stops, with the stop recorded; the board is still told (it finishes the
      // watch task) and nobody is messaged.
      const now = this.deps.clock.now();
      const stopped = stopWatch(row.stats, now);
      const facts = endFacts(row.spec, now, stopped);
      const end = facts === undefined ? undefined : { facts, lead: row.lead, notify: false, at: now };
      await this.deps.store.finish(row.task, row, 'stopped', stopped, end);
      return false;
    }
    // An unreadable folder is neither the approved one nor another one: nothing runs and nothing is asked, and the approval stays.
    const approved = this.approvedNow(row, await this.limitOf(row));
    return approved !== undefined && approved.folder !== undefined;
  }

  private async check(row: WatchRecord, tick: Instant, control: AbortController): Promise<void> {
    // Rule 1, read again from the row: no approval for THIS spec, lead, folder and start, no probe. An unreadable folder is neither the
    // approved one nor another one: nothing runs and nothing is asked, and the approval stays.
    const approved = this.approvedNow(row, await this.limitOf(row));
    if (approved === undefined || approved.folder === undefined) return;
    const run = await this.deps.runner.run(approved, control.signal);
    if (control.signal.aborted) return;
    const finishedMs = epochMs(run.observation.at);
    // A probe that ran past its time does not count, but its tick is spent: running it again at once would be a loop.
    if (!countsForTick(row.spec, run.startedAtMs, finishedMs)) {
      await this.deps.store.consume(row.task, row, tick);
      return;
    }
    const verdicts = await this.deps.filters.ask({ spec: row.spec, stats: row.stats, observation: run.observation });
    // A stop that landed while a filter was asked: the check is not recorded.
    if (control.signal.aborted) return;
    const nowMs = this.deps.clock.nowMs();
    const tickMs = epochMs(tick);
    const filed = await this.deps.wakes.read(row.task, row.generation, nowMs);
    // A tick already reserved decides again from the reason said BEFORE it (a retried check is the same decision, never a repeat of itself).
    const earlier = filed.ok ? filed.facts.entry.wakes.find(wake => wake.tick === tickMs) : undefined;
    const settled = settle({
      spec: row.spec,
      stats: row.stats,
      reported: filed.ok ? (earlier !== undefined ? earlier.prev : filed.facts.entry.reported) : undefined,
      brokenReported: row.brokenReported,
      observation: run.observation,
      verdicts,
      tick,
      brokenAfter: this.deps.settings().brokenAfter,
      format: pacificTime,
    });
    let unsent: { readonly sendId: string; readonly message: string } | undefined;
    let reason = settled.reason;
    let limited = false;
    if (settled.wake !== undefined) {
      // A stop that landed while the probe ran says nothing to the lead, and writes nothing.
      if (control.signal.aborted) return;
      const sendId = wakeSendId(row.task, tick);
      const message = wakeMessage(row.task, settled.wake);
      // THE DOOR: reserved (with the reason said, in the same write) BEFORE it is sent. A crash in between counts one wake too many, never one too few.
      const door = await this.deps.wakes.reserveWake({
        task: row.task,
        generation: row.generation,
        nowMs,
        tick: tickMs,
        reported: settled.reported,
        setReported: true,
      });
      if (door.kind === 'ok') {
        // Asked again directly before the send: a stop or a new approval that landed while the file was written sends nothing. The stamp stays.
        const standing = await this.standing(row);
        // Cancellation is asked once more AFTER the last awaited check, with nothing awaited between it and the send.
        if (standing === undefined || control.signal.aborted) return;
        if (!(await this.send(approved.lead, sendId, message))) unsent = { sendId, message };
      } else if (door.kind === 'limit' || door.kind === 'stopped') {
        limited = true;
        reason = `${reason} (not sent: the limit of wakes in 24 hours is used up, the watch stops)`.slice(0, 300);
      } else reason = `${reason} (not sent: the wake count cannot be read or written)`.slice(0, 300);
    } else if (filed.ok && filed.facts.entry.reported !== undefined && settled.reported === undefined) {
      // A quiet check ends the run: the next hit is new. (A repeat leaves what was reported as it is.)
      await this.deps.wakes.change(row.task, row.generation, nowMs, entry => {
        const { reported: _said, ...rest } = entry;
        return rest;
      });
    }
    if (control.signal.aborted) return;
    const recorded = await this.deps.store.record(row.task, row, {
      stats: settled.stats,
      brokenReported: settled.brokenReported,
      ...(unsent === undefined ? {} : { unsent }),
      check: { tickAt: tick, at: run.observation.at, outcome: settled.outcome, reason },
    });
    if (limited && recorded === 'recorded') await this.stopForLimit({ ...row, stats: settled.stats });
  }

  /** Stops a watch whose limit mark is in the file: today's ordinary `stopped` state, the lead told nothing more (the board still is). */
  private async stopForLimit(row: WatchRecord): Promise<void> {
    const now = this.deps.clock.now();
    const stopped = stopWatch(row.stats, now);
    const facts = endFacts(row.spec, now, stopped);
    const end = facts === undefined ? undefined : { facts, lead: row.lead, notify: false, at: now };
    await this.deps.store.finish(row.task, row, 'stopped', stopped, end);
    this.deps.changed?.(row.task);
  }

  /** A fire that died between the limit mark and the stop leaves an active watch whose start is marked: finish the stop. An unreadable file finishes nothing and loses nothing. */
  private async finishLimitStops(rows: readonly WatchRecord[]): Promise<ReadonlySet<string>> {
    const listed = await this.deps.wakes.limitStopped();
    const done = new Set<string>();
    if (!listed.ok) return done;
    const marked = new Map(listed.marks.map(mark => [mark.task, mark.generation]));
    for (const row of rows)
      if (marked.get(row.task) === row.generation && !this.#flying.has(row.task)) {
        await this.stopForLimit(row);
        done.add(row.task);
      }
    return done;
  }
}

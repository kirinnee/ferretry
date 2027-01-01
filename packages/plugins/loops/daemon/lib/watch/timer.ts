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
import { MAX_WATCH_LOG, stopWatch, type WatchSpec } from '../../../contract/index.ts';
import type { LeadStanding } from '../lead-standing.ts';
import { type ApprovedWatch, approvedWatch } from './approval.ts';
import { isLook, type LeadMode } from './look.ts';
import type { ProbeRunner } from './probes.ts';
import type { WatchFilters } from './filters.ts';
import { endFacts } from './window-end.ts';
import type { WindowEnds } from './window-ends.ts';
import { countsForTick, plan, settle } from './step.ts';
import { wallsOfBoth } from './lead-state.ts';
import { MAX_UNSENT_WAKES, type UnsentWake, type WatchRecord, type WatchStore } from './store.ts';
import { pacificTime, restartLine, type WakeSender, wakeMessage, wakeSendId } from './wake.ts';

const WATCH_LIST_LIMIT = 200;
/** A wake that still cannot be sent after this long is dropped: a lead told a day late is told nothing useful. */
const WAKE_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The only ways a task ends a watch. Built, proven, held, parked and snoozed tasks keep theirs. */
export type TaskEnd = 'dropped' | 'done' | 'superseded';
/** What the Board says of a task: how it ended, or that its plan was replaced and the new one has no yes yet (the watch RESTS). */
export type TaskRead = TaskEnd | 'rests';

/** Said after the one last wake of a done task whose last check could not run properly (a folder gone, a command that failed). */
const LAST_CHECK_NOTE =
  " The task is done, so this was the last check and the watch has ended: the check itself could not run properly (for example the lead's folder is gone), so look at the result yourself.";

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
  /**
   * Whether the lead's SESSION lives (not whether it is in a turn): a watch it started alone is for the ferret that waits, so a ferret a person stopped, or
   * that ended ends it and is never woken (a wake would start it again, and cost money). Only an end somebody CHOSE ends it (stopped, completed, clean exit):
   * a crash, a computer that went down or a login that ended is `waiting` (no check, no wake, the watch stays). `unknown`: the records cannot be read now.
   */
  readonly leadAlive: (lead: FerretId) => Promise<'alive' | 'ended' | 'waiting' | 'unknown'>;
  /** The lead's own mode NOW (`LeadMode`). Read before every check of a watch it started alone. */
  readonly leadMode: (lead: FerretId, spec: WatchSpec) => Promise<LeadMode>;
  /**
   * Whether the lead still has this message before it: it waits to be typed, or the turn it came in is not over. Until then what the checks find is kept and goes
   * out as one message. What cannot be read is no.
   */
  readonly hearing: (lead: FerretId, sendId: string) => Promise<boolean>;
  /** The walls of a ferret's runtime (see `leadWallsOf`). Absent: none. */
  readonly walled?: (ferret: FerretId) => Promise<'walls' | 'open' | 'unknown'>;
  /**
   * How the watch's task ended on the Board, when the Board SAYS it did for certain: dropped, done or superseded. `undefined` is "not
   * ended" and also "cannot tell" (the Board is off or unreadable): nothing ends then and the watch does what it did before.
   */
  readonly taskEnd: (task: string) => Promise<TaskRead | undefined>;
  /** Whether the topic the task is on is closed: nothing is checked and nobody is woken for it until it is open again. What cannot be read is open. */
  readonly topicClosed: (task: string) => Promise<boolean>;
  /** The settings in effect now (`config/watch.yaml`). */
  readonly settings: () => { readonly brokenAfter: number; readonly maxProbes: number };
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

/**
 * The finding of an owed wake, as the message names it beside a newer one: what follows "This one:" in the wake line, to the end of that sentence, WITHOUT the measured value ("p99 820 ms, over 500" and "p99 831 ms, over 500" are one
 * finding: the rule that was passed). An exit code is the finding itself and has no comma behind it, so it stays. A text that starts with "probe" (a probe that did not run) stays whole. The line does not say WHAT a text rule found,
 * so two phrases look alike: the sentence on the message therefore claims no more than that they found something.
 */
const findingOf = (message: string): string => {
  const marker = ' This one: ';
  const at = message.indexOf(marker);
  if (at < 0) return 'something';
  // What stands behind the finding says nothing of it, and has a comma of its own: "exit code 1" and "exit code 2" would be cut to the same words.
  const tail = message
    .slice(at + marker.length)
    .split('. ', 1)
    .join('')
    .replace(/\.$/u, '');
  if (tail.startsWith('probe')) return tail;
  const comma = tail.indexOf(', ');
  return comma < 0 ? tail : tail.slice(comma + 2);
};

/** How many other findings a message names before it only counts them. */
const NAMED = 3;
/**
 * True in every case: also for a wake kept because the plan rested or the lead still worked on the last one. What the earlier checks found is named once
 * each where it is not what the message itself is about.
 */
const earlierSentence = (earlier: readonly UnsentWake[], newest: UnsentWake): string => {
  const others = [...new Set(earlier.toReversed().map(wake => findingOf(wake.message)))].filter(
    finding => finding !== findingOf(newest.message),
  );
  const more = others.length - NAMED;
  const named = [...others.slice(0, NAMED), ...(more > 0 ? [`${String(more)} more`] : [])];
  // Only the newest are kept: a full store may have lost some.
  const least = earlier.length + 1 >= MAX_UNSENT_WAKES ? 'at least ' : '';
  const count = earlier.length === 1 ? '1 earlier check' : `${least}${String(earlier.length)} earlier checks`;
  return `${count} also found something and could not be sent to you then${named.length === 0 ? '' : `. Other findings among them: ${named.join('; ')}`}.`;
};

/** A lead that works on and on hears what was kept after this long all the same: nothing is held for a whole night. */
const HEARING_MAX_MS = 60 * 60_000;

export class WatchTimer {
  readonly #flying = new Map<string, AbortController>();
  readonly #settling = new Set<Promise<void>>();
  /** The watches whose rest was already said in the log: once for each rest, not on every pass. */
  readonly #resting = new Set<string>();
  /** The watches whose last message their lead has not finished with, by the id of that message. In memory: after a restart one message more may go out. */
  readonly #hearing = new Map<string, { readonly lead: FerretId; readonly sendId: string; readonly atMs: number }>();

  constructor(private readonly deps: TimerDeps) {}

  /** Starts every probe that is due and returns; `settled()` waits for them. */
  async tick(): Promise<void> {
    for (const [task, { lead, sendId, atMs }] of this.#hearing)
      if (
        this.deps.clock.nowMs() - atMs >= HEARING_MAX_MS ||
        !(await this.deps.hearing(lead, sendId).catch(() => false))
      )
        this.#hearing.delete(task);
    await this.retryWakes();
    await this.deps.ends.deliver();
    const now = this.deps.clock.now();
    const rows = await this.deps.store.active(WATCH_LIST_LIMIT);
    for (const row of rows) {
      // A task that is dropped or superseded ends its watch AT ONCE, with no last wake (the Board is asked before the first probe too). A task
      // that is DONE lets the check that is due next run once more (a merge that makes the task done must still be told), then ends the watch.
      const taskNow = await this.endedWithTask(row);
      if (taskNow === 'stopped') continue;
      // A resting watch says so once in the log (fy watch show cannot carry it without a contract change): a silent wait is the thing to avoid.
      if (taskNow !== 'rest') this.#resting.delete(row.task);
      else if (!this.#resting.has(row.task)) {
        this.#resting.add(row.task);
        this.deps.warn('a watch rests: its plan was replaced and has no yes yet', { task: row.task });
      }
      if (this.#flying.has(row.task)) continue;
      const step = plan(row.spec, row.stats, now);
      if (step.kind === 'end') {
        // The grid has no tick left, but a window ends when it PASSES: until then the watch idles, and a stop still counts as one.
        const facts = endFacts(row.spec, now, row.stats, row.approvedBy === 'self');
        if (facts === undefined) continue;
        await this.deps.store.finish(row.task, row, 'ended', row.stats, {
          facts,
          lead: row.lead,
          notify: true,
          at: now,
        });
        continue;
      }
      // A done task and no standing approval (never approved, or no longer the approved one): there will never be a check to wait for, so the
      // watch ends now. A folder that cannot be read means "cannot tell" (the approval needs a folder to hold), and a lead not known yet
      // too: those go on to `eligible` and wait.
      if (taskNow === 'done' && this.notApproved(row)) {
        await this.stopForTask(row, 'done');
        continue;
      }
      if (step.kind !== 'run') continue;
      // A task whose approved plan was replaced and whose new plan has no yes yet: the watch RESTS (no probe, no wake, nothing deleted). It
      // goes on after the yes, and its window still ends on its day (the end above is not held back).
      if (taskNow === 'rest') continue;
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
        .catch((error: unknown) => {
          this.deps.warn('a watch check failed', { task: row.task, error: String(error) });
          return undefined;
        })
        .then(async recorded => {
          // The last word of a done task: the watch ends only after a check that was really RECORDED (not aborted, not thrown, not spent
          // without counting), so a check that did not do its work runs again.
          if (recorded !== undefined && (taskNow === 'done' || recorded.done)) await this.stopAfterDone(row.task);
        })
        .catch((error: unknown) =>
          this.deps.warn('a watch could not be ended', { task: row.task, error: String(error) }),
        )
        .finally(() => {
          this.#flying.delete(row.task);
          this.#settling.delete(work);
        });
      this.#settling.add(work);
    }
  }

  /** Rule 1 on the row as it stands NOW: the approval must still be of this command, this lead, this lead's folder and this start. */
  private approvedNow(row: WatchRecord): ReturnType<typeof approvedWatch> {
    return approvedWatch({
      task: row.task,
      state: row.state,
      spec: row.spec,
      lead: row.lead,
      folder: this.deps.folderOf(row.lead as FerretId),
      startedAt: row.startedAt,
      generation: row.generation,
      approvedDigest: row.approvedDigest,
      approvedBy: row.approvedBy,
    });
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

  /** Sends again the wakes an earlier fire could not send. The probe is not run: the check is already recorded. */
  private async retryWakes(): Promise<void> {
    const waiting = await this.deps.store.unsent(WATCH_LIST_LIMIT, this.deps.clock.nowMs() - WAKE_RETRY_WINDOW_MS);
    // What is owed, per watch, oldest first: a lead that was away gets ONE message, the newest finding and the others named in it. Grouped FIRST, so the Board is asked once
    // for a group, directly before its send (not once for every wake, long before the sends).
    const owed = new Map<string, UnsentWake[]>();
    for (const wake of waiting) {
      owed.set(wake.task, [...(owed.get(wake.task) ?? []), wake]);
    }
    for (const same of owed.values()) {
      const newest = same[same.length - 1];
      if (newest === undefined) continue;
      // A watch stopped since this list was read: nothing goes out.
      const row = await this.deps.store.get(newest.task);
      if (row === undefined || row.state === 'stopped') continue;
      // A wake already owed by an ACTIVE watch whose task was dropped or superseded is never sent: the watch ends, which deletes what it owed. A watch whose window
      // ended still delivers (the Board finishing its own task is how a window ends, not a reason to say nothing).
      if (row.state === 'active') {
        const now = await this.endedWithTask(row);
        if (now === 'stopped' || now === 'rest') continue;
        // A done task whose watch is not (or no longer) the approved one: what it owed carries a command nobody approved any more, and goes with it.
        if (now === 'done' && this.notApproved(row)) {
          await this.stopForTask(row, 'done');
          continue;
        }
      }
      // A watch whose window ended still sends what it owed when the task is DONE (that is how a window ends); one whose task was dropped or
      // superseded after that sends nothing.
      if (row.state === 'ended') {
        const end = await this.taskEnd(newest.task);
        if (end === 'dropped' || end === 'superseded') {
          for (const wake of same) await this.deps.store.sent(wake.task, wake.tickAt);
          continue;
        }
      }
      if (await this.deps.topicClosed(newest.task)) continue;
      if (this.#hearing.has(newest.task)) continue;
      // A watch the lead started alone never wakes a lead that is stopped or ended: the wake stays owed, and a lead that lives again hears it.
      if (row.approvedBy === 'self' && (await this.deps.leadAlive(newest.lead as FerretId)) !== 'alive') continue;
      const earlier = same.slice(0, -1);
      const message = earlier.length === 0 ? newest.message : `${newest.message} ${earlierSentence(earlier, newest)}`;
      // The older ones are marked only after the newest was sent (a failed send loses none), and the newest last: a daemon that ends in between repeats at most one.
      if (!(await this.send(newest.task, newest.lead as FerretId, newest.sendId, message))) continue;
      for (const wake of same) await this.deps.store.sent(wake.task, wake.tickAt, wake !== newest);
    }
  }

  /** The Board's answer, or `undefined` when it cannot be read: an unreadable Board ends nothing. */
  private async taskEnd(task: string): Promise<TaskRead | undefined> {
    try {
      return await this.deps.taskEnd(task);
    } catch (error) {
      this.deps.warn('the task of a watch could not be read', { task, error: String(error) });
      return undefined;
    }
  }

  /**
   * What the Board says of the watch's task. Dropped or superseded: the watch is stopped like any stop (the probe in flight is killed, what it
   * owed is deleted), nobody is woken and the Board is not told (it ended the task itself): `'stopped'`, and the caller does nothing more with
   * it now (a stop that lost a race to a check is repeated on the next pass). Done: `'done'`, the watch is left to its next check, which
   * ends it (`stopAfterDone`). Anything else, or a Board that cannot be read: `'open'`. Nothing brings a stopped watch back: a task that
   * returns needs a new start.
   */
  private async endedWithTask(row: WatchRecord): Promise<'stopped' | 'done' | 'rest' | 'open'> {
    const end = await this.taskEnd(row.task);
    if (end === undefined) return 'open';
    if (end === 'done') return 'done';
    if (end === 'rests') return 'rest';
    await this.stopForTask(row, end);
    return 'stopped';
  }

  /**
   * Never approved, or no longer the approved one while the lead's folder CAN be read. A folder that cannot be read means "cannot tell" (the
   * approval needs a folder to hold): that is not this.
   */
  private notApproved(row: WatchRecord): boolean {
    return (
      row.approvedDigest === null ||
      (this.deps.folderOf(row.lead as FerretId) !== undefined && this.approvedNow(row) === undefined)
    );
  }

  /** The one place a watch ends with its task, and the one line that says why (`fy watch show` has no place for a reason without a contract change). */
  private async stopForTask(row: WatchRecord, end: TaskEnd, afterLastCheck = false): Promise<void> {
    this.abort(row.task);
    this.deps.warn('a watch ended because its task is over', { task: row.task, end });
    // The end AFTER a done task's last check is 'ended': it adds no message of its own and keeps every wake still owed (the retry sends it,
    // an older one too). Every other end is 'stopped', which deletes what is owed: dropped and superseded, and a watch that never was (or no
    // longer is) the approved one, whose old wake carries a command nobody approved any more. The owner's item reads 'stopped' for its words.
    await this.deps.store.finish(
      row.task,
      row,
      end === 'done' && afterLastCheck ? 'ended' : 'stopped',
      stopWatch(row.stats, this.deps.clock.now()),
    );
  }

  /** The check of a done task has run (and told the lead once if it had something to tell): the watch ends, whatever the check said. */
  private async stopAfterDone(task: string): Promise<void> {
    const row = await this.deps.store.get(task);
    if (row?.state === 'active') await this.stopForTask(row, 'done', true);
  }

  /** A send that throws is a send that did not happen: the wake is kept, never lost and never the reason a probe runs twice. */
  private async send(task: string, lead: FerretId, sendId: string, message: string): Promise<boolean> {
    try {
      const sent = await this.deps.wake.send(lead, sendId, message);
      if (sent) this.#hearing.set(task, { lead, sendId, atMs: this.deps.clock.nowMs() });
      return sent;
    } catch (error) {
      this.deps.warn('a watch wake could not be sent', { error: String(error) });
      return false;
    }
  }

  /**
   * Is `approved` still the watch the owner approved, as the row stands NOW: active, the same start, the same lead and the lead's
   * folder is the one approved and can be read. Asked by the probe runner directly before it launches or reads. `look`: its lead started it alone and may not run
   * anything unasked, so only the bounded look goes out.
   */
  async stillApproved(approved: ApprovedWatch, folder: string): Promise<'free' | 'look' | false> {
    const row = await this.deps.store.get(approved.task);
    if (row === undefined) return false;
    const now = this.approvedNow(row);
    let stands: 'free' | 'look' = 'free';
    if (row.approvedBy === 'self') {
      if ((await this.deps.leadAlive(row.lead as FerretId)) !== 'alive' || !(await this.readsAllowed(row)))
        return false;
      // A runtime with walls runs only the bounded look: a command is never spawned for it outside them. What cannot be read now is no check this time.
      if ((await this.wallsOf(row, folder)).walls !== 'open') {
        if (!isLook(row.spec, folder)) return false;
        stands = 'look';
      }
    }
    const same =
      now !== undefined &&
      now.generation === approved.generation &&
      now.lead === approved.lead &&
      approved.folder !== undefined &&
      now.folder === approved.folder &&
      folder === approved.folder;
    return same && stands;
  }

  /** The walls this watch runs behind: a look at GitHub goes through Ferretry's account, never a shell, so it has none. Only a command goes on with a starter nobody can read. */
  private async wallsOf(row: WatchRecord, folder: string): Promise<Awaited<ReturnType<typeof wallsOfBoth>>> {
    if (row.spec.probe.kind === 'github') return { walls: 'open', of: 'woken' };
    return await wallsOfBoth(this.deps.walled, row.lead as FerretId, row.creator, !isLook(row.spec, folder));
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
      const facts = endFacts(row.spec, now, stopped, row.approvedBy === 'self');
      const end = facts === undefined ? undefined : { facts, lead: row.lead, notify: false, at: now };
      await this.deps.store.finish(row.task, row, 'stopped', stopped, end);
      return false;
    }
    // A watch the lead started ALONE is looked at again before every check: the ferret must be alive, its runtime must still have no walls (or the check be only a look),
    // and its folder must be the one the start was bound to. Else it does not run: a command or a moved folder ends it and its ferret is told to start it anew.
    if (row.approvedBy === 'self' && !(await this.stillAlone(row))) return false;
    // An unreadable folder is neither the approved one nor another one: nothing runs and nothing is asked, and the approval stays.
    const approved = this.approvedNow(row);
    if (approved === undefined || approved.folder === undefined) return false;
    return !(await this.deps.topicClosed(row.task));
  }

  /**
   * The rule of a watch started alone, asked of the row as it stands now: `true` only while its ferret lives, its mode runs any command unasked (or the check
   * is only a look) and its folder is the approved one. A ferret that ended ends the watch (no message, no wake); a mode or place that changed takes the self-given yes back, so the
   * owner's card is raised once. What cannot be read changes nothing (it fails closed for THIS check only).
   */
  private async stillAlone(row: WatchRecord): Promise<boolean> {
    const alive = await this.deps.leadAlive(row.lead as FerretId);
    if (alive === 'unknown' || alive === 'waiting') return false;
    if (alive === 'ended') {
      const now = this.deps.clock.now();
      const stopped = stopWatch(row.stats, now);
      this.deps.warn('a watch ended with its ferret', { task: row.task });
      // The Board is told it was STOPPED (nothing proved, nobody messaged): its task does not stand as proving with no watch behind it.
      const facts = endFacts(row.spec, now, stopped, true);
      await this.deps.store.finish(
        row.task,
        row,
        'stopped',
        stopped,
        facts === undefined ? undefined : { facts, lead: row.lead, notify: false, at: now },
      );
      return false;
    }
    const folder = this.deps.folderOf(row.lead as FerretId);
    if (folder === undefined) return false;
    // A look through the person's GitHub account runs only while the person's setting allows it; every other watch has nothing to look at but its ferret and its place.
    if (row.spec.probe.kind === 'github') {
      const mode = await this.deps.leadMode(row.lead as FerretId, row.spec).catch(() => 'unknown' as const);
      // Not known just now (the setting cannot be read) is no check this time and NOTHING written: only a sure "asks" stops it.
      if (mode === 'unknown') return false;
      if (mode !== 'free') {
        await this.endStanding(
          row,
          "the owner's setting for reading GitHub no longer allows this look, so it is ended. If you still need it, ask the owner to switch it on, then start it again:",
        );
        return false;
      }
    }
    const { walls, of } = await this.wallsOf(row, folder);
    // What cannot be read now is no check this time for a command, and nothing is written; a look needs no shell and goes on.
    if (walls === 'unknown' && !isLook(row.spec, folder)) return false;
    if (walls === 'walls' && !isLook(row.spec, folder)) {
      await this.endStanding(
        row,
        `${of === 'starter' ? 'the runtime of the ferret that started it' : 'your runtime'} asks inside walls now, so this command can no longer run unasked, and it is ended. Start it again if you still need it; the owner is asked:`,
      );
      return false;
    }
    if (this.approvedNow(row) !== undefined) return true;
    await this.endStanding(
      row,
      'your folder moved, so this watch is ended. It is the same ferret with the same rights: start it anew for the new folder:',
    );
    return false;
  }

  /**
   * A watch that can no longer run and would stand still saying nothing ENDS: it is stopped (the Board is told it was stopped, nothing is proved) and its ferret
   * is told ONCE why, with the command that starts it anew.
   */
  private async endStanding(row: WatchRecord, why: string): Promise<void> {
    // Told FIRST, under a send id that is fixed for this start: a line that was not taken leaves the watch standing, and the next pass tries again, so it is never lost
    // and never heard twice. Only then is it stopped (the Board is told it was stopped, nothing is proved).
    const sent = await this.deps.wake
      .send(
        row.lead as FerretId,
        `watch-still:${row.task}:${String(row.generation)}`,
        wakeMessage(row.task, `${why} ${restartLine(row.task, row.spec, this.deps.clock.nowMs())}`),
      )
      .catch(() => false);
    if (!sent) return;
    const now = this.deps.clock.now();
    const stopped = stopWatch(row.stats, now);
    this.deps.warn('a watch started by its ferret can no longer run: it is ended', { task: row.task });
    const facts = endFacts(row.spec, now, stopped, true);
    const done = await this.deps.store.finish(
      row.task,
      row,
      'stopped',
      stopped,
      facts === undefined ? undefined : { facts, lead: row.lead, notify: false, at: now },
    );
    if (done === 'done') this.abort(row.task);
  }

  /** Whether the person's setting still allows this watch to read (only a look at GitHub is asked; what cannot be read is no). */
  private async readsAllowed(row: WatchRecord): Promise<boolean> {
    if (row.spec.probe.kind !== 'github') return true;
    return (await this.deps.leadMode(row.lead as FerretId, row.spec).catch(() => 'unknown' as const)) === 'free';
  }

  /** `undefined`: the check was not recorded (aborted, not approved, spent without counting, lost a race). `done`: the Board said the task is done when the wake was decided. */
  private async check(
    row: WatchRecord,
    tick: Instant,
    control: AbortController,
  ): Promise<{ readonly done: boolean } | undefined> {
    // Rule 1, read again from the row: no approval for THIS spec, lead, folder and start, no probe. An unreadable folder is neither the
    // approved one nor another one: nothing runs and nothing is asked, and the approval stays.
    const approved = this.approvedNow(row);
    if (approved === undefined || approved.folder === undefined) return undefined;
    if (row.approvedBy === 'self' && (await this.deps.leadAlive(row.lead as FerretId)) !== 'alive') return undefined;
    const run = await this.deps.runner.run(approved, control.signal);
    if (control.signal.aborted || run.noRoom === true) return undefined;
    const finishedMs = epochMs(run.observation.at);
    // A probe that ran past its time does not count, but its tick is spent: running it again at once would be a loop.
    if (!countsForTick(row.spec, run.startedAtMs, finishedMs)) {
      await this.deps.store.consume(row.task, row, tick);
      return undefined;
    }
    const verdicts = await this.deps.filters.ask({ spec: row.spec, stats: row.stats, observation: run.observation });
    // A stop that landed while a filter was asked: the check is not recorded.
    if (control.signal.aborted) return undefined;
    const settled = settle({
      task: row.task,
      spec: row.spec,
      stats: row.stats,
      brokenReported: row.brokenReported,
      observation: run.observation,
      verdicts,
      tick,
      brokenAfter: this.deps.settings().brokenAfter,
      owed: await this.deps.store.owes(row.task, this.deps.clock.nowMs() - WAKE_RETRY_WINDOW_MS),
      log: await this.deps.store.recent(row.task, MAX_WATCH_LOG),
      format: pacificTime,
    });
    let unsent: { readonly sendId: string; readonly message: string } | undefined;
    let done = false;
    if (settled.wake !== undefined) {
      // A stop that landed while the probe ran says nothing to the lead, and writes nothing.
      if (control.signal.aborted) return undefined;
      // A task dropped or superseded while the probe ran: no wake. The Board is asked again right before the send, the last thing before it
      // (a done task still gets this one wake: it is the last, the watch ends after it).
      const taskAtSend = await this.endedWithTask(row);
      if (taskAtSend === 'stopped') return undefined;
      done = taskAtSend === 'done';
      if (control.signal.aborted) return undefined;
      // A ferret that ended or was stopped while the probe ran is NOT woken: a message would start it again.
      if (row.approvedBy === 'self' && (await this.deps.leadAlive(row.lead as FerretId)) !== 'alive') return undefined;
      const sendId = wakeSendId(row.task, tick);
      const message =
        wakeMessage(row.task, settled.wake) + (done && run.observation.status !== 'ok' ? LAST_CHECK_NOTE : '');
      // A plan replaced while the check ran: the finding is not sent now, it is kept as owed and the check is recorded, so the lead hears it after
      // the yes and the window cannot count it as quiet. So is one that comes while the lead still works on the last: a watch that speaks at each check is no flood.
      if (
        taskAtSend === 'rest' ||
        this.#hearing.has(row.task) ||
        !(await this.send(row.task, approved.lead, sendId, message))
      )
        unsent = { sendId, message };
    }
    if (control.signal.aborted) return undefined;
    const answer = await this.deps.store.record(row.task, row, {
      stats: settled.stats,
      brokenReported: settled.brokenReported,
      ...(unsent === undefined ? {} : { unsent }),
      check: { tickAt: tick, at: run.observation.at, outcome: settled.outcome, reason: settled.reason },
    });
    return answer === 'recorded' ? { done } : undefined;
  }
}

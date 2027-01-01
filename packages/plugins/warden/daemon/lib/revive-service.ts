/**
 * The Warden's auto-revive: the loop that turns `revive.ts`'s rules into resumed sessions.
 *
 * WHY THIS IS NOT A VERDICT. A revive carries out no judgement of an LLM or of Jev: it is a rule about a
 * recorded fact (the session's last terminal event is an abnormal exit), exactly like closing a leftover
 * browser. It therefore does not go through `carryOut`, which declines terminal statuses, and it spends
 * nothing. It follows the same shape as `closeLeftovers`: only while the Warden is on, every outcome listed
 * under Recent actions and journalled, nothing thrown at the sweep.
 *
 * WHAT IT PROMISES.
 * - It never revives faster than the rules in `revive.ts` allow: waves of at most `waveSize`, `waveGapSeconds`
 *   apart, leads before their children.
 * - A ferret that keeps dying waits 10 s, 20 s, 40 s … 5 min between revives, and its THIRD death in a row on one login is
 *   not revived there: another login is PROPOSED through `moveLogin` (`revive-backoff.ts`). A wait that has not run out is
 *   not a refusal: nothing is recorded and the next sweep asks again. A proposal that is held, already made (before a restart,
 *   say) or cannot be told is NEVER followed by a revive on the login it keeps dying on; only a definite "no login can take it"
 *   is.
 * - Right before a ferret is started, its end is read again: a stop, a completion or another death that landed after the plan
 *   leaves it alone. (A stop between that read and Ferrets' own launch is the one race left: it is closed only by Ferrets
 *   refusing a resume whose death identity has changed, a read core/ferrets does not offer yet.)
 * - A durable handoff from the core boot pass is a `reboot` cause (`boot-revive.ts`) and
 *   goes through the same plan: waves, leads first, the cap, the breaker. The owner's stop is never a reboot.
 * - The login's spend cap is asked FIRST (`spendHeld`): a login past its budget starts nothing, and the lead is told why.
 * - After a fleet-wide death it waits for the tmux server to answer before the first wave. If it never does
 *   the revive is DEFERRED — nothing is recorded, no backoff is spent — and the next sweep tries again while
 *   the window lasts.
 * - A revive that is refused (by a rule here, or by the resume service) is journalled ONCE per death, so a
 *   standing refusal never refills the journal every sweep.
 * - When the breaker opens it is journalled and the owner is told once; when it lapses that is journalled too.
 *
 * Every durable fact is written through `persist` after each wave, so a daemon that dies mid-cascade has
 * already recorded the revives it made and will not make them twice.
 */

import { BootRevive, type BootRecovery } from './boot-revive.ts';
import { type LaunchOrigin, SAY_NOTHING } from '@ferretry/core-ferrets/contract';
import type { WardenAction, WardenConfig } from './protocol.ts';
import type { CutCommand } from './cut-command.ts';
import { judgeCauses, type CauseJudgement, type RebootRead } from './reboot.ts';
import { WARDEN_SWEEP_ORIGIN } from './remedy.ts';
import { withRevive } from './revive-backoff.ts';
import {
  AWAY_CAP_MS,
  STRUCK_CAP_MS,
  breakerVerdict,
  BUSY_WORD_AFTER_MS,
  byRestart,
  causeKey,
  causeText,
  classifyEnd,
  deathKey,
  EMPTY_REVIVE_STATE,
  HELD_BUSY_CAP_MS,
  type HeldTime,
  noteDiedAgain,
  type PlannedRevive,
  planRevives,
  REVIVE_BATCH_LIMIT,
  REVIVE_CAP_WINDOW_MS,
  REVIVE_HOURLY_CAP,
  REVIVE_RESTART_CAP,
  restartsAfter,
  restartsInCapWindow,
  revivesAfter,
  revivesInCapWindow,
  type ReviveCause,
  type ReviveEvent,
  type ReviveRefusal,
  type ReviveSessionRecord,
  type ReviveState,
  type ReviveSubject,
  reviveMessage,
} from './revive.ts';
import type { WardenFocusTask } from './focus-task.ts';
import type { LeadCause, LeftWhy } from './lead-report.ts';
import type { TellLead } from './lead-teller.ts';
import type { LeftCause } from './left-down-list.ts';
import type { WardenReviveFact } from './revive-notice.ts';
import { instantMs, isoFromMs, pacificOf } from './time.ts';
import { WARDEN_LABEL, type WardenSessionView } from './types.ts';

/** What the revive needs of the session journal, per session. */
interface WardenReviveEvents {
  /** A session's events, oldest first. Total: an unreadable journal is no events. */
  read(sessionId: string): Promise<readonly ReviveEvent[]>;
  /** Append one Warden event to a session's own journal. */
  emit(sessionId: string, type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
}

/**
 * What a resume came to. `ok` means the ferret was started, OR that it cannot be told whether it was (fail closed:
 * both count as a revive). `caveat` is then one sentence for the record where it differs from the plain story.
 */
export type WardenResumeOutcome =
  | { readonly ok: true; readonly caveat?: string; readonly doubt?: 'start_unknown' | 'not_told' }
  | {
      readonly ok: false;
      readonly reason: string /** The internet was down: nothing was asked, so nothing is charged or marked used. */;
      readonly offline?: true;
    };

/** What asking for another login came to (see {@link WardenRevivePorts.moveLogin}). */
export type WardenMoveAttempt =
  | { readonly kind: 'proposed'; readonly agent: string }
  | { readonly kind: 'none'; readonly reason: string }
  | { readonly kind: 'held'; readonly reason: string };

/** What the owner is told: the facts only. The words (title, sentence, details) are `reviveNoticeWords`, said in the feature that knows the ferret's name. */
export type WardenReviveNotice = WardenReviveFact;

export interface WardenRevivePorts {
  readonly events: WardenReviveEvents;
  /** Start the session again with `message` as its turn. Total: a refusal is `{ok:false}`, never a throw. */
  resume(sessionId: string, message: string, origin: LaunchOrigin): Promise<WardenResumeOutcome>;
  /** Whether the daemon's tmux server answers. */
  tmuxReady(): Promise<boolean>;
  /**
   * The machine's "Auto-resume after restart" switch: `true` on, `false` off, `undefined` when it cannot be read. There
   * is no per-ferret switch. Total: a throw or an absent owner is `undefined`, and anything but `true` means no revive.
   */
  autoResume(): Promise<boolean | undefined>;
  sleep(ms: number): Promise<void>;
  /**
   * What the machine's restart did to the fleet (`reboot.ts`): the boot id now, and each ferret's own cause record (the latest
   * lines, oldest first). Unreadable, absent, damaged or unknown-boot evidence holds the ferret. Absent: ordinary revival only.
   */
  readonly boot?: {
    bootId(): Promise<string | undefined>;
    causes(sessionId: string): Promise<RebootRead>;
  };
  /**
   * Why a ferret may not start on its login now: a budget over its trigger (`revive-spend.ts`), in words; `undefined` when it
   * may. Asked before anything is started or proposed. A throw holds the ferret, never guesses permission to spend.
   */
  readonly recovery?: BootRecovery;
  /** Fresh authoritative Ferrets read, independent of the sweep snapshot. */
  current?(ferret: string): Promise<WardenSessionView | 'gone' | undefined>;
  recoveryFault?(): Promise<void>;
  /** Machine load, read before every wave and launch. */
  startsHeld?(): boolean;
  /**
   * Starts are held ONLY because the machine's CPU is busy (memory, disk, the daemon and the internet are fine): then one ferret
   * may start now and then, as the start queue does. Read only while `startsHeld` is true. Absent: a hold is a full stop.
   */
  startsCpuOnly?(): boolean;
  /** The internet is known to be down (a part of `startsHeld`): that time is away time, not busy time, and the words say so. */
  startsOffline?(): boolean;
  /** Why starts are held, in the words a person reads: the internet being down is not machine load. */
  startsHeldWhy?(): string;
  spendHeld?(login: string): Promise<string | undefined>;
  /** A person, question or proposal holding this ferret. Unreadable holds; checked before proposing and again before resume. */
  ownerHold?(sessionId: string): Promise<string | undefined>;
  /**
   * Whether a question about WHERE this ferret goes (the Warden's move card) stands open: a ferret that died after a move onto a login that fails is
   * not started again, nor asked about anew, while that card stands. Total: unreadable says no. Absent: no such hold.
   */
  moveCardOpen?(sessionId: string): Promise<boolean>;
  /** The masked, still-open shell call from this ferret's own transcript. A failed or ambiguous read says nothing. */
  cutCommand?(sessionId: string): Promise<CutCommand | undefined>;
  /**
   * Whether the ferret's turn was FINISHED when it ended (Ferrets' read of the state it reported last). Only the first of TWO
   * proofs of a silent return (see `openWork`): `true` alone brings nothing back silently, and anything else (`false`,
   * `undefined`, a throw, no such read) keeps today's text.
   */
  endedBetweenTurns?(sessionId: string): Promise<boolean | undefined>;
  /**
   * Whether the ferret had work of its OWN open when it ended (Conversation's read of its transcript): a command left running in
   * the background, a helper agent, a monitor, a timer. A restart kills it and nothing would wake the ferret again, so a silent
   * return needs `'none'`; `'open'`, `undefined`, a throw, a read that is too slow and no such read keep today's text.
   */
  openWork?(sessionId: string): Promise<'none' | 'open' | undefined>;
  /**
   * A ferret's third death in a row on `from`: move it to another login, through the mover's own guard (its lock, the
   * owner-hold read, the hourly cap, the allowed logins). The move is PROPOSED to the owner and made on their Yes, so
   * `proposed` means "asked", not "moved". `none` is the ONE answer that lets the ferret be revived where it was: no login can
   * take it and nothing was asked. `held` is everything else (the owner holds the screen, an approval is already open, whether
   * one was asked could not be read): the ferret is NOT started on the login it keeps dying on. A throw reads as `held`.
   * Absent: no ferret is moved, and every death is revived in place.
   */
  moveLogin?(
    sessionId: string,
    from: string,
    config: WardenConfig,
    nowMs: number,
    because: string,
  ): Promise<WardenMoveAttempt>;
  /**
   * A ferret that died on a login the Warden struck off (a moved ferret's program ended at its start there): moved on to another
   * login by itself, never started again where it does not start. `not_struck` is the only answer that lets the revive go on as
   * ever; `held` says why it was neither moved nor started, and the login's own item already tells the owner. Absent: no such step.
   */
  goOn?(
    view: WardenSessionView,
    config: WardenConfig,
    nowMs: number,
  ): Promise<{ readonly kind: 'moved' | 'not_struck' } | { readonly kind: 'held'; readonly reason: string }>;
  /** Whether the login this ferret stands on is struck off right now (a move's program ended at its start there). Total. Absent: never. */
  loginStruck?(view: WardenSessionView, config: WardenConfig, nowMs: number): Promise<boolean>;
  /**
   * Whether the login a ferret stands on is struck off now, whether automatic moves are on or not (the wait above is counted only with them on).
   * Absent or unreadable: no. Such a ferret's deaths are told to its lead alone: the login's own item and the question are the owner's line.
   */
  loginBroken?(view: WardenSessionView, nowMs: number): Promise<boolean>;
  /** One notice to the owner. Total. */
  notifyOwner(notice: WardenReviveNotice): Promise<void>;
  /**
   * The task a session's work is attributed to, so a revived auto ferret is told to carry on with it
   * (`focus-task.ts`). Total: no task, or one that cannot be read, is `undefined`. Absent: no board.
   */
  focusCard?(sessionId: string): Promise<WardenFocusTask | undefined>;
  journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  /**
   * Tell the ferret's lead what became of a death (`lead-teller.ts`): once per death, to its live autonomous lead, else
   * to the owner's quiet list. Total. Absent: nobody is told, and the revive is exactly what it was.
   */
  readonly lead?: TellLead;
  /**
   * The ferrets left stopped, as ONE owner notice per cause instead of a line per ferret (`left-down-list.ts`). `note`: a ferret
   * was left for this cause; `reconcile`: these are the ferrets still stopped, every other one leaves its list. Total. Absent: each
   * ferret is told on its own, as before.
   */
  readonly leftList?: {
    note(cause: LeftCause, sessionId: string, name: string, since: string): Promise<void>;
    reconcile(down: ReadonlySet<string>): Promise<void>;
  };
}

/** A death's outcome as the lead reads it. */
type DiedOutcome = Extract<LeadCause, { kind: 'died' }>['outcome'];

/** A death the revive leaves be for good (a stop, a held conversation): the lead hears why, once. */
interface EndedDeath {
  readonly id: string;
  readonly key: string;
  readonly code: 'stopped' | 'lease_held';
  readonly at: string | undefined;
}

export interface WardenReviveInput {
  readonly fleet: readonly WardenSessionView[];
  readonly config: WardenConfig;
  readonly revive: ReviveState | undefined;
  readonly nowMs: number;
}

export interface WardenReviveResult {
  readonly revive: ReviveState;
  readonly actions: readonly WardenAction[];
  /** The sessions revived this run, so the sweep does not flag them as dead on the same pass. */
  readonly revived: ReadonlySet<string>;
}

/** How long, and how often, a fleet-wide death waits for the tmux server. */
export const REVIVE_TMUX_WAIT_TRIES = 12;
const REVIVE_TMUX_WAIT_MS = 5_000;

/** Candidates are read from sessions that failed within this many windows: older ones are not read at all. */
const CANDIDATE_WINDOWS = 2;
/**
 * When only the CPU holds starts, one crashed ferret goes through, then the next after this long. The same two minutes as the start
 * queue's own (`CPU_ONLY_EVERY_MS` in Ferrets: a plugin may not import another's source, so a test reads it as text and ties them).
 */
export const CPU_ONLY_EVERY_MS = 2 * 60_000;
/**
 * The Warden looks every two minutes, to the second, so a gap of exactly two minutes made a look that came 0.2 to 0.5 s before it
 * ended lose its turn, and the next ferret waited a whole extra look (walk 2: one every four minutes, not two). The Warden's own gap is
 * this much shorter, so one look a little early still lets one ferret through; it never lets two through one look.
 */
export const CPU_ONLY_LOOK_SLACK_MS = 10_000;
const DAY_MS = 24 * 60 * 60_000;
/** With revive off, the dead are looked for (a read of each one's events) at most this often: a report is told once anyway. */
const LEFT_SCAN_MS = 5 * 60_000;

/** Persist after each wave: the sweep applies the actions and writes the document. */
export type WardenRevivePersist = (revive: ReviveState, actions: readonly WardenAction[]) => Promise<void>;

export class WardenReviveService {
  private leftScanAt: number | undefined;
  /** When a crashed ferret last went through a CPU-only hold; in memory only, so a restart of the daemon starts with one. */
  private cpuOnlyAt: number | undefined;
  private readonly bootRecovery: BootRevive;

  constructor(private readonly ports: WardenRevivePorts) {
    this.bootRecovery = new BootRevive(ports);
  }

  /**
   * The internet is away, so the sweep does not run the revive pass (nothing starts, nothing is asked, nobody is told). What it may
   * do is WRITE: one row in Recent actions for each ferret that waits, and the one mark that says it was written. Nothing else:
   * no start, no question, no word to a lead or the owner, no change to the boot rows, and no cooldown or attempt (the mark is its own
   * key, never the death's). Owed boot rows are looked at whatever their age; other deaths only inside the revive window.
   */
  async holdOffline(input: WardenReviveInput, persist: WardenRevivePersist): Promise<void> {
    const { config, nowMs } = input;
    if (!config.enabled || !config.revive.enabled || !config.mayActAlone.resume) return;
    if ((await this.ports.autoResume().catch((): undefined => undefined)) !== true) return;
    const at = isoFromMs(nowMs);
    const horizon = config.revive.windowMinutes * 60_000 * CANDIDATE_WINDOWS;
    const owed = new Set<string>();
    for (const row of (await this.ports.recovery?.owed().catch(() => [])) ?? [])
      if (row.phase === 'owed') owed.add(row.ferret);
    const bootNow = (async () => await this.ports.boot?.bootId().catch((): undefined => undefined))();
    let state = input.revive ?? EMPTY_REVIVE_STATE;
    const rows: WardenAction[] = [];
    for (const view of input.fleet) {
      const id = view.config.id;
      const finished = instantMs(view.state.finishedAt);
      if (
        view.state.status !== 'failed' ||
        view.config.label?.trim() === WARDEN_LABEL ||
        view.config.wardenLineage === true ||
        view.config.credentialRevoked === true ||
        finished === undefined ||
        (!owed.has(id) && nowMs - finished > horizon)
      )
        continue;
      // A death while the switch was off is not the Warden's to bring back: it does not go on by itself.
      const armed = state.armedAt === undefined ? undefined : instantMs(state.armedAt);
      if (armed !== undefined && finished < armed) continue;
      const mark = `offline:${id}@${view.state.finishedAt}`;
      if (state.refused[mark] !== undefined) continue;
      // The mark is set ONLY together with the row, never for anything else: all of it is true only for a moment (the end line is
      // not written yet, or an older stop is the last one read; the core has not handed the ferret to the boot ledger yet; the cause
      // record or the boot id could not be read; the brake is open, the hour is used up, the parent is still stopped) and passes by
      // itself. Not marked, the events are read again at each look inside the window, as the ordinary pass does. (Marked too early,
      // the first round of a new daemon, which runs before the ledger has the ferret, hid the row for good.)
      let events: readonly ReviveEvent[];
      try {
        events = await this.ports.events.read(id);
      } catch {
        continue;
      }
      if (events.length === 0) continue;
      const verdict = classifyEnd(view.state.status, events);
      if (verdict.kind !== 'revive') continue;
      // A ferret in the boot ledger is brought back by the boot pass. Any other only when its cause record shows no restart (the
      // ordinary pass does not start a death of a previous boot) and no stop.
      const judged = await this.rebootOf(id, bootNow);
      if (judged.kind === 'held' || (!owed.has(id) && judged.kind !== 'ordinary')) continue;
      // Only a ferret the revive would really start by itself: the plan refuses a death too old, an open breaker, a stopped parent
      // and a used-up hour (its attempts are spent), and the words say "goes on by itself".
      const subject: ReviveSubject = {
        id,
        mode: view.config.mode,
        cause: owed.has(id) ? { kind: 'reboot' } : verdict.cause,
        diedAt: verdict.diedAt,
        ...(view.config.agent === undefined ? {} : { login: view.config.agent }),
        ...(view.config.parent === undefined ? {} : { parent: view.config.parent }),
      };
      const plan = planRevives(
        [subject],
        input.fleet.map(entry => ({
          id: entry.config.id,
          status: entry.state.status,
          ...(entry.config.parent === undefined ? {} : { parent: entry.config.parent }),
        })),
        state,
        nowMs,
        config.revive,
      );
      if (plan.refused.length > 0) continue;
      // ONE row in total for this death: its mark, and the held word of the pass that runs when the internet is back (key busy:)
      // marked as said.
      state = {
        ...state,
        refused: { ...state.refused, [mark]: at, [`busy:${deathKey(subject)}`]: at },
      };
      rows.push({
        at,
        sessionId: id,
        action: 'revive',
        by: 'warden',
        actor: 'auto',
        outcome: 'held',
        detail: `${subject.cause.kind === 'reboot' ? 'Ended when the computer restarted at' : 'Crashed at'} ${pacificOf(instantMs(verdict.diedAt) ?? nowMs)}, waits because the internet is down; goes on by itself.`,
      });
    }
    if (state !== (input.revive ?? EMPTY_REVIVE_STATE)) await persist(state, rows);
  }

  async run(input: WardenReviveInput, persist: WardenRevivePersist): Promise<WardenReviveResult> {
    const { config, nowMs } = input;
    const at = isoFromMs(nowMs);
    let none: WardenReviveResult = {
      revive: input.revive ?? EMPTY_REVIVE_STATE,
      actions: [],
      revived: new Set(),
    };
    // A revive IS a resume of a dead agent: an owner who has not let the Warden resume alone has not let it
    // revive alone either, whatever `revive.enabled` says.
    if (!config.enabled) return none;
    // The ferrets that are no longer stopped leave the lists of the ferrets left stopped, whatever else this sweep does.
    // (Awaited only when there is a list: one await more at the top of every sweep moves the later waits by a turn.)
    if (this.ports.leftList !== undefined)
      await this.ports.leftList
        .reconcile(new Set(input.fleet.filter(entry => entry.state.status === 'failed').map(entry => entry.config.id)))
        .catch((): undefined => undefined);
    const owed = await this.bootRecovery.rows();
    const bootSubjects = await this.bootRecovery.settle(owed, nowMs, async (id, diedAt) => {
      const key = `${id}@${diedAt}`;
      if (none.revive.refused[key] !== undefined) return;
      const revive = { ...none.revive, refused: { ...none.revive.refused, [key]: at } };
      await persist(revive, []);
      none = { ...none, revive };
    });
    input = { ...input, revive: none.revive };
    const pending = new Set(owed.map(row => row.ferret));
    // Not allowed to revive: nothing is started, but the lead still hears what died and why it was left.
    if (!config.revive.enabled) return await this.reportLeft(input, none, { code: 'revive_off' }, pending);
    if (!config.mayActAlone.resume) return await this.reportLeft(input, none, { code: 'resume_not_allowed' }, pending);
    // The machine's own switch for unattended resumes, fail closed: off or unreadable revives nothing. An operator's own
    // resume never comes through here.
    const switched = await this.ports.autoResume().catch((): undefined => undefined);
    if (switched !== true) {
      if (switched === false)
        for (const row of await this.bootRecovery.rows()) if (row.phase === 'owed') await this.bootRecovery.close(row);
      // Unreadable (not off): the rows stay owed and nothing starts; each owed ferret's lead hears it once.
      if (switched === undefined) {
        let revive = none.revive;
        for (const row of await this.bootRecovery.rows()) {
          const said = `switch-unread:${row.ferret}@${row.token}`;
          if (row.phase !== 'owed' || revive.refused[said] !== undefined) continue;
          revive = { ...revive, refused: { ...revive.refused, [said]: at } };
          // Written down first: a daemon that stops between the two says it at most once, never twice.
          // The one row in Recent actions: a ferret with no live lead is told to nobody else.
          const note: WardenAction = {
            at,
            sessionId: row.ferret,
            action: 'revive',
            by: 'warden',
            actor: 'auto',
            outcome: 'held',
            detail:
              'Waits after the computer restarted: the Auto-resume switch could not be read; goes on by itself when it can.',
          };
          await persist(revive, [note]);
          none = { ...none, revive, actions: [...none.actions, note] };
          await this.bootRecovery.switchUnreadable(row);
        }
        input = { ...input, revive };
      }
      // Switched off (not merely unreadable): remember it, so a death that happens while it is off is not brought back
      // by switching it on. Written once; the next sweeps find it already there.
      const before = input.revive ?? EMPTY_REVIVE_STATE;
      if (switched === false && before.offSince === undefined) {
        await persist({ ...before, offSince: at }, []);
        // Auto-revive going quiet must leave a trace: otherwise the first sign is a ferret that was never brought back.
        this.ports.journal.record('fleet.warden_revive_switched_off', { since: at });
      }
      return await this.reportLeft(input, none, { code: 'switched_off' }, pending);
    }

    let state = await this.accrue(this.housekeeping(input.revive ?? EMPTY_REVIVE_STATE, input.fleet, nowMs), input);
    // Switched on again after being off: only deaths from now on are the Warden's to revive.
    if (state.offSince !== undefined) {
      this.ports.journal.record('fleet.warden_revive_switched_on', { offSince: state.offSince, armedAt: at });
      const { offSince: _off, ...rest } = state;
      state = { ...rest, armedAt: at };
    }
    const found = await this.candidates(input, state, true, bootSubjects, pending);
    state = found.state;
    await this.tellEnded(found.ended);
    // Every death seen (handled or not) is remembered on its wave, so a wave whose members die across several sweeps still counts whole.
    const breakerDeaths = found.subjects.filter(subject => state.refused[`breaker:${deathKey(subject)}`] === undefined);
    if (state.breaker === undefined) state = noteDiedAgain(state, breakerDeaths, nowMs);
    else if (breakerDeaths.length > 0) {
      // A death first seen while the brake is OPEN is seen: marked, kept, and never counted, so the same deaths cannot open the brake
      // again the moment it closes (two restarts in two minutes hand the ferrets over a few seconds apart).
      state = {
        ...state,
        refused: {
          ...state.refused,
          ...Object.fromEntries(breakerDeaths.map(subject => [`breaker:${deathKey(subject)}`, at])),
        },
      };
      await persist(state, []);
    }
    const fresh = found.subjects.filter(
      subject => subject.cause.kind === 'reboot' || state.refused[deathKey(subject)] === undefined,
    );

    const tripped =
      state.breaker === undefined
        ? breakerVerdict(
            state,
            breakerDeaths.filter(subject => fresh.includes(subject)),
            nowMs,
            config.revive,
          )
        : undefined;
    if (tripped !== undefined) {
      // The waves are spent once the breaker opens: what it counted must not reopen it the moment it closes.
      state = {
        ...state,
        breaker: tripped,
        batches: [],
        refused: {
          ...state.refused,
          ...Object.fromEntries(breakerDeaths.map(subject => [`breaker:${deathKey(subject)}`, at])),
        },
      };
      await persist(state, []);
      this.ports.journal.record('fleet.warden_revive_breaker_opened', { why: tripped.why, until: tripped.until });
      const subject = fresh[0];
      if (subject !== undefined)
        await this.ports.notifyOwner({
          kind: 'breaker',
          sessionId: subject.id,
          seen: tripped.why,
          until: tripped.until,
        });
    }

    const plan = planRevives(
      fresh,
      input.fleet.map(entry => ({
        id: entry.config.id,
        status: entry.state.status,
        ...(entry.config.parent === undefined ? {} : { parent: entry.config.parent }),
      })),
      state,
      nowMs,
      config.revive,
    );

    for (const { subject, why } of plan.refused) {
      const bootEnd = subject.recovery !== undefined && why !== 'breaker_open' && why !== 'hourly_cap';
      if (bootEnd && subject.recovery !== undefined)
        await this.bootRecovery.end(subject.recovery, 'plan', `it cannot be revived: ${why}`);
      // A ferret the list holds is on the list only; one it could not hold keeps the owner card of its own, as before.
      const listedKey = `listed:${deathKey(subject)}`;
      let listed = state.refused[listedKey] !== undefined;
      if (state.refused[deathKey(subject)] === undefined) {
        await this.refuse(subject.id, why);
        // The note comes FIRST: the lead is told the ferret has no card of its own only once the note is written.
        if (!bootEnd && (why === 'too_old' || why === 'held_too_long' || why === 'hourly_cap'))
          listed = await this.listLeft(why, subject, input);
        if (!bootEnd)
          await this.tellDied(
            subject,
            { status: 'left', why: leftWhy(why, state, subject, nowMs) },
            undefined,
            undefined,
            listed,
          );
      }
      state = {
        ...state,
        refused: { ...state.refused, [deathKey(subject)]: at, ...(listed ? { [listedKey]: at } : {}) },
      };
      if (why === 'hourly_cap' && !listed) state = await this.tellCapped(subject, state, nowMs);
    }

    const actions: WardenAction[] = [];
    const revived = new Set<string>();
    const spend = new Map<string, Promise<string | undefined>>();
    if (plan.waves.length > 0 && plan.cascade && !(await this.untilTmuxReady())) {
      this.ports.journal.record('fleet.warden_revive_deferred', {
        why: 'tmux_unavailable',
        sessions: plan.waves.flat().map(planned => planned.id),
      });
      await persist(state, actions);
      return { revive: state, actions, revived };
    }

    // A death held for a minute by a busy computer is said once: Recent actions and its lead (remembered in the state).
    for (const subject of fresh) {
      const said = `busy:${deathKey(subject)}`;
      const reboot = subject.cause.kind === 'reboot';
      // After a restart of the computer a hold by the CPU alone lets a start through (startGate says free), so "busy" is said
      // only while the hold really stops it.
      const busy =
        (subject.busyMs ?? 0) >= BUSY_WORD_AFTER_MS &&
        (!reboot || (this.ports.startsHeld?.() === true && this.ports.startsCpuOnly?.() !== true));
      if ((!busy && (subject.offMs ?? 0) < BUSY_WORD_AFTER_MS) || state.refused[said] !== undefined) continue;
      if (plan.refused.some(entry => entry.subject.id === subject.id)) continue;
      state = { ...state, refused: { ...state.refused, [said]: at } };
      const row: WardenAction = {
        at,
        sessionId: subject.id,
        action: 'revive',
        by: 'warden',
        actor: 'auto',
        outcome: 'held',
        detail: `${reboot ? 'Ended when the computer restarted at' : 'Crashed at'} ${pacificOf(instantMs(subject.diedAt) ?? nowMs)}, waits because ${busy ? 'the computer is busy' : 'the internet is down'}; goes on by itself.`,
      };
      actions.push(row);
      await persist(state, [row]);
      await this.tellDied(
        subject,
        { status: 'left', why: { code: busy ? 'machine_busy' : 'internet_down' } },
        undefined,
        `${deathKey(subject)}|busy`,
      );
    }

    let startedBefore = false;
    for (const [index, wave] of plan.waves.entries()) {
      // Under a hold the gap is only for a wave that follows one that started something and has one that may start: skipped
      // ferrets (not their turn) must not make the sweep, and the locks behind it, wait many wave gaps for nothing.
      const held = this.ports.startsHeld?.() === true;
      if (
        index > 0 &&
        (!held || (startedBefore && wave.some(planned => this.startGate(planned.cause, nowMs) !== 'shut')))
      )
        await this.ports.sleep(config.revive.waveGapSeconds * 1000);
      if (this.ports.startsHeld?.() && this.ports.startsCpuOnly?.() !== true) break;
      const done: string[] = [];
      const waveActions: WardenAction[] = [];
      for (const planned of wave) {
        const gate = this.startGate(planned.cause, nowMs);
        if (gate === 'shut') {
          if (this.ports.startsCpuOnly?.() === true) continue;
          break;
        }
        const outcome = await this.reviveOne(planned, state, input, spend, persist, gate !== 'open');
        // The spacing starts only when a ferret really started: a start that changed since the plan, or a move that was only proposed, spends no slot.
        if (gate === 'one' && outcome.revived) this.cpuOnlyAt = nowMs;
        state = outcome.state;
        if (outcome.action !== undefined) {
          waveActions.push(outcome.action);
          actions.push(outcome.action);
        }
        if (outcome.revived) {
          done.push(planned.id);
          revived.add(planned.id);
        }
      }
      if (done.length > 0)
        state = {
          ...state,
          batches: [...state.batches, { at: isoFromMs(nowMs), ids: done }].slice(-REVIVE_BATCH_LIMIT),
        };
      startedBefore = done.length > 0;
      await persist(state, waveActions);
    }
    if (plan.waves.length === 0 || this.ports.startsHeld?.()) await persist(state, []);
    return { revive: state, actions, revived };
  }

  /**
   * Whether a start may go now. `open`: nothing holds. `shut`: held (and, for a crash held by the CPU alone, not yet its turn).
   * `one`: only the CPU holds and this crashed ferret is the one let through (the next waits `CPU_ONLY_EVERY_MS` less `CPU_ONLY_LOOK_SLACK_MS`). `free`: a death
   * from a computer restart is not held by the CPU, as Ferretry's own resume is not: one after the other, leads first.
   */
  private startGate(cause: ReviveCause, nowMs: number): 'open' | 'free' | 'one' | 'shut' {
    if (this.ports.startsHeld?.() !== true) return 'open';
    if (this.ports.startsCpuOnly?.() !== true) return 'shut';
    if (cause.kind === 'reboot') return 'free';
    const last = this.cpuOnlyAt;
    return last === undefined || nowMs < last || nowMs - last >= CPU_ONLY_EVERY_MS - CPU_ONLY_LOOK_SLACK_MS
      ? 'one'
      : 'shut';
  }

  /**
   * Write down the time each death waited that is not its age: busy time (the computer awake, starts held, two hours at most) and a
   * gap (nobody looked: the daemon was down or the machine asleep; longer than two of the Warden's own passes and five minutes, twelve
   * hours at most). Two sums, so a night asleep never eats the busy allowance. An entry lives only while its ferret is still dead.
   */
  private async accrue(state: ReviveState, input: WardenReviveInput): Promise<ReviveState> {
    const { nowMs, config } = input;
    const last = state.lastPassAt === undefined ? undefined : instantMs(state.lastPassAt);
    const horizon = config.revive.windowMinutes * 60_000 * CANDIDATE_WINDOWS;
    const gapAfter = Math.max(5 * 60_000, 2 * config.intervalMinutes * 60_000);
    const away = last !== undefined && nowMs - last > gapAfter;
    const holding = last !== undefined && !away && this.ports.startsHeld?.() === true;
    const offline = holding && this.ports.startsOffline?.() === true;
    const busy = holding && !offline;
    const held: Record<string, HeldTime> = {};
    for (const entry of input.fleet) {
      if (entry.state.status !== 'failed') continue;
      const finished = instantMs(entry.state.finishedAt);
      // Its age at the LAST look decides whether it is still kept: a gap past its cap must still be seen once, to be told.
      if (
        finished === undefined ||
        Math.min(nowMs, last ?? nowMs) - finished > horizon + HELD_BUSY_CAP_MS + AWAY_CAP_MS
      )
        continue;
      const key = `${entry.config.id}@${entry.state.finishedAt}`;
      const before = state.held?.[key];
      let time = before;
      // It stands dead on a login the Warden struck off and waits for another one to take it: that wait is no age.
      const struck =
        last !== undefined &&
        !away &&
        !(busy || offline) &&
        (await this.ports.loginStruck?.(entry, config, nowMs).catch(() => false)) === true;
      if (struck && last !== undefined) {
        const span = nowMs - Math.max(last, finished);
        if (span > 0) time = { ...before, struck: Math.min((before?.struck ?? 0) + span, STRUCK_CAP_MS) };
      }
      if (last !== undefined && (away || busy || offline)) {
        const wasCandidate =
          last - finished - (before?.busy ?? 0) - (before?.gap ?? 0) - (before?.struck ?? 0) <= horizon;
        const span = nowMs - Math.max(last, finished);
        if (wasCandidate && span > 0) {
          const total = (away || offline ? (before?.gap ?? 0) : (before?.busy ?? 0)) + span;
          time =
            away || offline
              ? {
                  ...before,
                  gap: Math.min(total, AWAY_CAP_MS),
                  ...(offline ? { off: (before?.off ?? 0) + span } : {}),
                  ...(total > AWAY_CAP_MS ? { gapOver: true as const } : {}),
                }
              : { ...before, busy: Math.min(total, HELD_BUSY_CAP_MS) };
        }
      }
      if (time !== undefined) held[key] = time;
    }
    return { ...state, held, lastPassAt: isoFromMs(nowMs) };
  }

  /** Close a lapsed breaker, and forget what is too old to matter. */
  private housekeeping(state: ReviveState, fleet: readonly WardenSessionView[], nowMs: number): ReviveState {
    let next = state;
    if (next.breaker !== undefined && (instantMs(next.breaker.until) ?? 0) <= nowMs) {
      this.ports.journal.record('fleet.warden_revive_breaker_closed', { openedAt: next.breaker.openedAt });
      const { breaker: _closed, ...rest } = next;
      next = rest;
    }
    const known = new Set(fleet.map(entry => entry.config.id));
    return {
      ...next,
      sessions: Object.fromEntries(Object.entries(next.sessions).filter(([id]) => known.has(id))),
      refused: Object.fromEntries(
        Object.entries(next.refused).filter(([, at]) => nowMs - (instantMs(at) ?? 0) < DAY_MS),
      ),
    };
  }

  /**
   * The Warden may not start a ferret again (revive off, resume not allowed, the machine's switch off): it starts nothing and
   * writes nothing, but the lead of each ferret that died still hears that it was left, and why. Nothing is read without a
   * port to tell through.
   */
  private async reportLeft(
    input: WardenReviveInput,
    none: WardenReviveResult,
    why: LeftWhy,
    pending: ReadonlySet<string>,
  ): Promise<WardenReviveResult> {
    if (this.ports.lead === undefined) return none;
    // Every sweep would otherwise read the events of every recently failed ferret to tell what was already told.
    if (this.leftScanAt !== undefined && input.nowMs - this.leftScanAt < LEFT_SCAN_MS) return none;
    this.leftScanAt = input.nowMs;
    const found = await this.candidates(input, input.revive ?? EMPTY_REVIVE_STATE, false, [], pending);
    await this.tellEnded(found.ended);
    for (const subject of found.subjects) await this.tellDied(subject, { status: 'left', why });
    return none;
  }

  /**
   * ONE notice for all the ferrets left for one cause, naming each. `true` only when the note was written; a list that is absent or
   * fails says `false`, and the ferret then keeps the owner notice it had before the list existed.
   */
  private async listLeft(why: LeftCause, subject: ReviveSubject, input: WardenReviveInput): Promise<boolean> {
    if (this.ports.leftList === undefined) return false;
    try {
      await this.ports.leftList.note(
        why,
        subject.id,
        input.fleet.find(entry => entry.config.id === subject.id)?.config.teammate ?? '',
        subject.diedAt,
      );
      return true;
    } catch {
      return false;
    }
  }

  private async tellDied(
    subject: Pick<ReviveSubject, 'id' | 'cause' | 'diedAt' | 'unrecorded'>,
    outcome: DiedOutcome,
    doubt?: 'start_unknown' | 'not_told',
    key?: string,
    listed = false,
    asked = false,
  ): Promise<void> {
    await this.ports.lead?.({
      sessionId: subject.id,
      causeKey: key ?? deathKey(subject),
      cause: {
        kind: 'died',
        dying:
          subject.cause.kind === 'reboot'
            ? 'was running when the machine restarted'
            : `died because ${causeText(subject.cause)}`,
        diedAt: subject.diedAt,
        outcome,
        ...(subject.unrecorded === true ? { unrecorded: true as const } : {}),
        ...(doubt === undefined ? {} : { doubt }),
      },
      // The teller verifies actual owner coverage; a successful top-level revival still gets its quiet notice.
      // The owner's line for it is the question, or the login's own item: the lead hears the death, and the teller writes the owner's item for
      // a ferret nobody leads unless it is told BOTH flags (a caller's boolean alone is not evidence).
      ...(asked ? { ownerFallback: false, leadOnly: true as const } : {}),
      ...(!asked &&
      outcome.status === 'left' &&
      (outcome.why.code === 'hourly_cap' ||
        // The brake's own notice ("Auto-revive is paused until …") says it once for all of them: no card of its own for each ferret.
        outcome.why.code === 'breaker_open' ||
        outcome.why.code === 'machine_busy' ||
        outcome.why.code === 'internet_down' ||
        (listed && (outcome.why.code === 'too_old' || outcome.why.code === 'held_too_long')))
        ? { ownerFallback: false }
        : {}),
      // After a restart nearly every lead is down too: the held word of a reboot death is for a live lead alone, never an owner
      // item for each ferret of a thing that goes on by itself. The Recent actions row is what says it to a person. With the internet
      // down the teller answers "unsent" at once and keeps nothing, so a lead does NOT hear the internet word: only that row says it.
      ...(subject.cause.kind === 'reboot' &&
      outcome.status === 'left' &&
      (outcome.why.code === 'machine_busy' || outcome.why.code === 'internet_down')
        ? { leadOnly: true as const }
        : {}),
    });
  }

  private async tellEnded(ended: readonly EndedDeath[]): Promise<void> {
    for (const death of ended)
      await this.ports.lead?.({
        sessionId: death.id,
        causeKey: death.key,
        cause: {
          kind: 'died',
          dying:
            death.code === 'stopped'
              ? 'was stopped and is not running'
              : 'exited because another writer holds its conversation, so its launch was refused',
          ...(death.at === undefined ? {} : { diedAt: death.at }),
          outcome: { status: 'left', why: { code: death.code } },
        },
        // A ferret a person LEFT (Stop, /exit) needs nobody: its lead may hear it, but it is never a line on the owner's list of
        // what needs somebody (and never reads "It died" there). A held conversation does need somebody.
        ...(death.code === 'stopped' ? { leadOnly: true as const } : {}),
      });
  }

  /** The failed, non-investigator sessions whose journal ends in an abnormal exit. */
  private async candidates(
    input: WardenReviveInput,
    state: ReviveState,
    record = true,
    bootSubjects: readonly ReviveSubject[] = [],
    pending: ReadonlySet<string> = new Set(),
  ): Promise<{
    readonly subjects: readonly ReviveSubject[];
    readonly state: ReviveState;
    readonly ended: readonly EndedDeath[];
  }> {
    const horizon = input.config.revive.windowMinutes * 60_000 * CANDIDATE_WINDOWS;
    // Read once per run, and only if a death needs it.
    const bootNow = (async () => await this.ports.boot?.bootId().catch((): undefined => undefined))();
    const at = isoFromMs(input.nowMs);
    // settle() has no state, so a boot-recovery ferret comes without the time it waited: the held time of its death is added here
    // (the same record the ordinary deaths read below, keyed by the ferret and its finish time).
    const subjects: ReviveSubject[] = bootSubjects.map(subject => {
      const finishedAt = input.fleet.find(entry => entry.config.id === subject.id)?.state.finishedAt;
      const waited = finishedAt === undefined ? undefined : state.held?.[`${subject.id}@${finishedAt}`];
      return waited === undefined
        ? subject
        : {
            ...subject,
            busyMs: waited.busy ?? 0,
            awayMs: waited.gap ?? 0,
            offMs: waited.off ?? 0,
            struckMs: waited.struck ?? 0,
          };
    });
    const ended: EndedDeath[] = [];
    let next = state;
    for (const view of input.fleet) {
      if (pending.has(view.config.id)) continue;
      if (view.state.status !== 'failed') continue;
      if (view.config.label?.trim() === WARDEN_LABEL || view.config.wardenLineage === true) continue;
      // A person cut it off: only a person brings it back. Its own crash must not undo the revoke.
      if (view.config.credentialRevoked === true) continue;
      const finished = instantMs(view.state.finishedAt);
      const waited = state.held?.[`${view.config.id}@${view.state.finishedAt}`];
      if (
        finished === undefined ||
        (input.nowMs - finished - (waited?.busy ?? 0) - (waited?.gap ?? 0) - (waited?.struck ?? 0) > horizon &&
          waited?.gapOver !== true)
      )
        continue;
      // It died while auto-resume was off: switching it on is not a request to bring this one back.
      const armed = state.armedAt === undefined ? undefined : instantMs(state.armedAt);
      if (armed !== undefined && finished !== undefined && finished < armed) continue;
      const verdict = classifyEnd(view.state.status, await this.ports.events.read(view.config.id));
      if (verdict.kind === 'leave') {
        if (verdict.why === 'lease_held' || verdict.why === 'stopped')
          ended.push({
            id: view.config.id,
            key: `${view.config.id}@${verdict.why}@${view.state.finishedAt}`,
            code: verdict.why,
            at: view.state.finishedAt,
          });
        if (verdict.why === 'stopped' && record) {
          const key = `${view.config.id}@stopped@${view.state.finishedAt}`;
          if (next.refused[key] === undefined) {
            next = { ...next, refused: { ...next.refused, [key]: at } };
            await this.refuse(view.config.id, 'stopped');
          }
        }
        continue;
      }
      const subject: ReviveSubject = {
        id: view.config.id,
        mode: view.config.mode,
        ...(view.config.agent === undefined ? {} : { login: view.config.agent }),
        ...(view.config.parent === undefined ? {} : { parent: view.config.parent }),
        cause: verdict.cause,
        diedAt: verdict.diedAt,
        ...(waited === undefined
          ? {}
          : {
              busyMs: waited.busy ?? 0,
              awayMs: waited.gap ?? 0,
              offMs: waited.off ?? 0,
              struckMs: waited.struck ?? 0,
            }),
      };
      const evidence = await this.rebootOf(subject.id, bootNow);
      if (evidence.kind === 'held') {
        const key = deathKey(subject);
        if (next.refused[key] === undefined) {
          if (record) next = { ...next, refused: { ...next.refused, [key]: at } };
          await this.refuse(subject.id, `refused:${evidence.why}`);
          await this.tellDied(subject, { status: 'left', why: { code: 'refused', reason: evidence.why } });
        }
        continue;
      }
      // A clean read of a ferret's cause record that ends in a start or revive, never a stop, is a death nobody asked for.
      if (evidence.kind === 'ordinary')
        subjects.push(this.ports.boot === undefined ? subject : { ...subject, unrecorded: true });
    }
    return { subjects, state: next, ended };
  }

  /** A reboot needs a checked launch on another known boot AND a terminal death compatible with being live at reboot. */
  private async rebootOf(sessionId: string, bootNow: Promise<string | undefined>): Promise<CauseJudgement> {
    if (this.ports.boot === undefined) return { kind: 'ordinary' };
    const read = await this.ports.boot.causes(sessionId).catch((): RebootRead => ({ kind: 'unavailable' }));
    return judgeCauses(read, await bootNow);
  }

  /** Spend is read once per login per sweep. A failed read grants no permission to start. */
  private spendReason(login: string, asked: Map<string, Promise<string | undefined>>): Promise<string | undefined> {
    const known = asked.get(login);
    if (known !== undefined) return known;
    const reason = (async (): Promise<string | undefined> => {
      try {
        return this.ports.spendHeld === undefined
          ? 'its spend cap could not be checked'
          : await this.ports.spendHeld(login);
      } catch {
        return 'its spend cap could not be checked';
      }
    })();
    asked.set(login, reason);
    return reason;
  }

  private async untilTmuxReady(): Promise<boolean> {
    for (let attempt = 0; attempt < REVIVE_TMUX_WAIT_TRIES; attempt++) {
      if (await this.ports.tmuxReady()) return true;
      await this.ports.sleep(REVIVE_TMUX_WAIT_MS);
    }
    return false;
  }

  /**
   * The ferret that died a 4th time inside the hour is left dead, and the owner is told in ONE sentence on that ferret: the
   * breaker's notice style, once per ferret per hour (`capNoticedAt`), so a ferret that keeps dying raises no item per death.
   */
  private async tellCapped(subject: ReviveSubject, state: ReviveState, nowMs: number): Promise<ReviveState> {
    const record = state.sessions[subject.id];
    if (record === undefined) return state;
    const told = record.capNoticedAt === undefined ? undefined : instantMs(record.capNoticedAt);
    if (told !== undefined && nowMs - told < REVIVE_CAP_WINDOW_MS) return state;
    const restart = byRestart(subject);
    const times = (restart ? restartsInCapWindow(record, nowMs) : revivesInCapWindow(record, nowMs)).length;
    await this.ports.notifyOwner({
      kind: 'cap',
      sessionId: subject.id,
      times,
      ...(restart ? { restart: true as const } : {}),
    });
    return { ...state, sessions: { ...state.sessions, [subject.id]: { ...record, capNoticedAt: isoFromMs(nowMs) } } };
  }

  /**
   * The third death in a row on one login: ask for another login. `undefined` only when NO login can take it and nothing was
   * asked (or there is no mover): the ferret is then revived where it was. Every other answer — proposed, held, already asked,
   * unreadable — leaves it unstarted, because an approval may be open or the owner may be holding it.
   */
  private async proposeMove(
    planned: PlannedRevive,
    from: string,
    input: WardenReviveInput,
  ): Promise<Pick<WardenAction, 'outcome' | 'detail'> | undefined> {
    if (this.ports.moveLogin === undefined) return undefined;
    let attempt: WardenMoveAttempt;
    try {
      attempt = await this.ports.moveLogin(
        planned.id,
        from,
        input.config,
        input.nowMs,
        `it died ${planned.crash} times in a row on ${from}`,
      );
    } catch (error) {
      attempt = { kind: 'held', reason: failureText(error) };
    }
    if (attempt.kind === 'none') {
      this.ports.journal.record('fleet.warden_revive_move_none', {
        sessionId: planned.id,
        from,
        message: attempt.reason,
      });
      return undefined;
    }
    if (attempt.kind === 'held') {
      const why = `it died ${planned.crash} times in a row on ${from}, and moving it to another login could not be asked (${attempt.reason}), so it was not started there`;
      this.ports.journal.record('fleet.warden_revive_move_held', {
        sessionId: planned.id,
        from,
        message: attempt.reason,
      });
      await this.refuse(planned.id, `refused:${why}`);
      await this.tellDied(planned, { status: 'left', why: { code: 'refused', reason: why } });
      return { outcome: 'held', detail: `Not started again on ${from}: ${why}.` };
    }
    const why = `it died ${planned.crash} times in a row on ${from}, so moving it to ${attempt.agent} was proposed to you`;
    await this.ports.events.emit(planned.id, 'warden.revive_move_proposed', {
      from,
      to: attempt.agent,
      crash: planned.crash,
    });
    this.ports.journal.record('fleet.warden_revive_move_proposed', {
      sessionId: planned.id,
      from,
      to: attempt.agent,
      crash: planned.crash,
    });
    // The question IS the owner's one line for it: the lead may hear it, but no "died" item and no "a stop needs you" beside the question.
    await this.tellDied(
      planned,
      { status: 'left', why: { code: 'refused', reason: why } },
      undefined,
      undefined,
      false,
      true,
    );
    return { outcome: 'held', detail: `Not started again on ${from}: ${why}.` };
  }

  /**
   * Why the ferret must NOT be started now, read from its own end again right before the resume: a stop, a completion, another
   * death, or a start by someone else since the plan. `undefined` when it is still the death that was planned.
   */
  private async changedSincePlan(planned: PlannedRevive): Promise<string | undefined> {
    const verdict = classifyEnd(
      'failed',
      await this.ports.events.read(planned.id).catch((): readonly ReviveEvent[] => []),
    );
    // The WHOLE end must be the one that was planned: when it came and what it was (an altered exit or signal at the same
    // instant is another death). A terminal that vanished in a fleet-wide death was planned as the tmux server's end.
    if (verdict.kind === 'revive' && verdict.diedAt === planned.diedAt) {
      const bootNow = (async () => await this.ports.boot?.bootId().catch(() => undefined))();
      const evidence = await this.rebootOf(planned.id, bootNow);
      if (evidence.kind === 'held') return evidence.why;
      if (sameEnd(planned.cause, verdict.cause)) return undefined;
    }
    return 'its end changed after the revive was planned (stopped, finished, started or ended again), so it was not started';
  }

  private async refuse(sessionId: string, why: ReviveRefusal): Promise<void> {
    await this.ports.events.emit(sessionId, 'warden.revive_refused', { why });
    this.ports.journal.record('fleet.warden_revive_refused', { sessionId, why });
  }

  private async reviveOne(
    planned: PlannedRevive,
    state: ReviveState,
    input: WardenReviveInput,
    spend: Map<string, Promise<string | undefined>>,
    persist: WardenRevivePersist,
    letThrough = false,
  ): Promise<{ readonly state: ReviveState; readonly action?: WardenAction; readonly revived: boolean }> {
    const { nowMs } = input;
    const at = isoFromMs(nowMs);
    const cause = causeKey(planned.cause);
    const base = {
      at,
      sessionId: planned.id,
      action: 'revive' as const,
      by: 'warden' as const,
      actor: 'auto' as const,
    };
    // A ferret that waits for a login that did not start is planned once, not at every look.
    if (state.refused[`${deathKey(planned)}#waits`] === undefined)
      await this.ports.events.emit(planned.id, 'warden.revive_planned', {
        cause,
        wave: planned.wave,
        crash: planned.crash,
      });
    const bootHeld =
      planned.cause.kind === 'reboot'
        ? await this.bootRecovery.guard(planned, async () =>
            planned.login === undefined
              ? 'its login is unknown, so its spend cap could not be checked'
              : await this.spendReason(planned.login, spend),
          )
        : undefined;
    const held = bootHeld?.reason;
    if (held !== undefined) {
      const why: ReviveRefusal = `refused:${held}`;
      if (bootHeld?.settled !== true && state.refused[deathKey(planned)] === undefined) {
        await this.refuse(planned.id, why);
        await this.tellDied(planned, { status: 'left', why: { code: 'refused', reason: held } });
      }
      return {
        state: { ...state, refused: { ...state.refused, [deathKey(planned)]: at } },
        action: {
          ...base,
          outcome: 'held',
          detail: `Not started again after ${causeText(planned.cause)}: ${held}.`,
        },
        revived: false,
      };
    }
    // Died on a login that was struck off: not started there again. It is moved on by itself (the login's own item already told the
    // owner, so no line of its own), or left quietly while nothing can take it, and started as ever once the login is free again.
    const view = this.ports.goOn === undefined ? undefined : input.fleet.find(entry => entry.config.id === planned.id);
    if (view !== undefined && planned.login !== undefined) {
      const went = await this.ports.goOn?.(view, input.config, nowMs);
      if (went?.kind === 'moved')
        return {
          state: { ...state, refused: { ...state.refused, [deathKey(planned)]: at } },
          action: {
            ...base,
            outcome: 'done',
            detail: `Not started again on ${planned.login}, which did not start: moved on to another login instead.`,
          },
          revived: false,
        };
      // One line for the whole wait on a login that did not start: its reason carries an age ("last read 3 min ago") that is new at every look.
      if (went?.kind === 'held' && state.refused[`${deathKey(planned)}#waits`] !== undefined)
        return { state, revived: false };
      if (went?.kind === 'held')
        return {
          state: { ...state, refused: { ...state.refused, [`${deathKey(planned)}#waits`]: at } },
          action: {
            ...base,
            outcome: 'held',
            detail: `Not started again on ${planned.login}, which did not start: ${went.reason}.`,
          },
          revived: false,
        };
    }
    // The question where it goes stands: nothing starts the ferret, proposes a second way or tells of a death meanwhile; the answer decides.
    if ((await this.ports.moveCardOpen?.(planned.id).catch(() => false)) === true)
      return {
        state,
        action: {
          ...base,
          outcome: 'held',
          detail: `Not started again after ${causeText(planned.cause)}: a question about where it goes stands, and nothing starts it until it is answered.`,
        },
        revived: false,
      };
    if (planned.move && planned.login !== undefined) {
      const moved = await this.proposeMove(planned, planned.login, input);
      if (moved !== undefined)
        return {
          state: { ...state, refused: { ...state.refused, [deathKey(planned)]: at } },
          action: { ...base, ...moved },
          revived: false,
        };
    }
    // Only an auto ferret is told what to carry on with: an interactive one gets the notice alone.
    const task = planned.mode === 'auto' ? await this.ports.focusCard?.(planned.id).catch(() => undefined) : undefined;
    const cut =
      planned.cause.kind === 'reboot' ? await this.ports.cutCommand?.(planned.id).catch(() => undefined) : undefined;
    const changed = planned.cause.kind === 'reboot' ? undefined : await this.changedSincePlan(planned);
    if (changed !== undefined) {
      const why: ReviveRefusal = `refused:${changed}`;
      await this.refuse(planned.id, why);
      return {
        // Ordinary changed deaths remain eligible for their own judgement.
        state,
        action: {
          ...base,
          outcome: 'held',
          detail: `Not started again after ${causeText(planned.cause)}: ${changed}.`,
        },
        revived: false,
      };
    }
    // Asked again here, after the reads above took their time: held, and not by the CPU alone (or not let through), is still held.
    if (this.ports.startsHeld?.() && !(letThrough && this.ports.startsCpuOnly?.() === true))
      return {
        state,
        action: { ...base, outcome: 'held', detail: this.ports.startsHeldWhy?.() ?? 'machine load holds starts' },
        revived: false,
      };
    const previous = state.sessions[planned.id];
    const unspent = state;
    if (planned.cause.kind === 'reboot') {
      // Persist accounting before entering a launch of uncertain outcome. The boot row remains durable.
      const attempted: ReviveState = {
        ...state,
        refused: { ...state.refused, [deathKey(planned)]: at },
        sessions: {
          ...state.sessions,
          [planned.id]: {
            revivedAt: at,
            attempts: (previous?.attempts ?? 0) + 1,
            recent: revivesAfter(previous, planned, nowMs, at),
            crashRevives: previous?.crashRevives ?? 0,
            ...streakAfter(previous, planned, at),
            ...restartsField(previous, planned, nowMs, at),
            ...(previous?.capNoticedAt === undefined ? {} : { capNoticedAt: previous.capNoticedAt }),
          },
        },
      };
      const held = await this.bootRecovery.start(planned, async () => await persist(attempted, []));
      if (held !== undefined) {
        if (held.settled !== true && state.refused[deathKey(planned)] === undefined)
          await this.tellDied(planned, { status: 'left', why: { code: 'refused', reason: held.reason } });
        return {
          state: { ...state, refused: { ...state.refused, [deathKey(planned)]: at } },
          action: { ...base, outcome: 'held', detail: held.reason },
          revived: false,
        };
      }
      state = attempted;
    }
    // A ferret whose turn was FINISHED and that left no work of its own open comes back silently, whatever its mode: a typed
    // message costs it a paid turn for work that was done. Anything else (cut mid-turn, a background job or a timer it was
    // waiting on, a doubt, a command that was cut) is told as before: the text is what wakes it.
    const rested =
      cut === undefined &&
      (await this.ports.endedBetweenTurns?.(planned.id).catch(() => undefined)) === true &&
      (await this.ports.openWork?.(planned.id).catch(() => undefined)) === 'none';
    const outcome = await this.ports.resume(
      planned.id,
      rested ? SAY_NOTHING : reviveMessage(planned.cause, planned.diedAt, planned.mode, task, cut),
      // Nobody asked for this revive: the Warden did, unattended, so it is an agent's launch.
      WARDEN_SWEEP_ORIGIN,
    );
    // The internet went before Ferrets was asked: nothing started, so nothing is charged, refused or told, and the ferret is looked at
    // again by the next online sweep. (A boot recovery's own row was written before the launch, by design.)
    if (!outcome.ok && outcome.offline === true) {
      if (planned.cause.kind === 'reboot') await this.bootRecovery.reopen(planned);
      return {
        state: unspent,
        action: {
          ...base,
          outcome: 'held',
          detail: `Not started again after ${causeText(planned.cause)}: the internet is down.`,
        },
        revived: false,
      };
    }
    if (planned.cause.kind === 'reboot') await this.bootRecovery.finish(planned, outcome);
    const key = deathKey(planned);
    if (!outcome.ok) {
      const why: ReviveRefusal = `refused:${outcome.reason}`;
      await this.refuse(planned.id, why);
      if (planned.cause.kind !== 'reboot')
        await this.tellDied(planned, {
          status: 'left',
          why: {
            code: 'refused',
            reason: outcome.reason,
          },
        });
      return {
        state: { ...state, refused: { ...state.refused, [key]: at } },
        action: {
          ...base,
          outcome: 'failed',
          detail: `Could not start it again after ${causeText(planned.cause)}: ${outcome.reason}.`,
        },
        revived: false,
      };
    }
    const attempts = (previous?.attempts ?? 0) + 1;
    await this.ports.events.emit(planned.id, 'warden.revived', { cause, attempt: attempts });
    this.ports.journal.record('fleet.warden_revived', {
      sessionId: planned.id,
      cause,
      attempt: attempts,
      wave: planned.wave,
    });
    // A ferret on a login that did not start: its deaths are the lead's to hear; the owner's line is the login's own item (or the question).
    const seen = input.fleet.find(entry => entry.config.id === planned.id);
    const broken = seen !== undefined && (await this.ports.loginBroken?.(seen, nowMs).catch(() => false)) === true;
    await this.tellDied(planned, { status: 'revived' }, outcome.doubt, undefined, false, broken);
    return {
      state: {
        ...state,
        sessions: {
          ...state.sessions,
          [planned.id]: {
            revivedAt: at,
            attempts,
            recent: revivesAfter(previous, planned, nowMs, at),
            ...streakAfter(previous, planned, at),
            ...restartsField(previous, planned, nowMs, at),
            crashRevives: (previous?.crashRevives ?? 0) + (planned.cause.kind === 'agent_crashed' ? 1 : 0),
            // The cap notice is once per ferret per hour: a revive that rolls the cap window forward must not forget it.
            ...(previous?.capNoticedAt === undefined ? {} : { capNoticedAt: previous.capNoticedAt }),
          },
        },
        refused: { ...state.refused, [key]: at },
      },
      action: {
        ...base,
        outcome: 'done',
        detail: `Started it again: ${causeText(planned.cause)}. ${outcome.caveat ?? (rested ? 'Its turn had finished, so nothing was typed to it.' : planned.mode === 'interactive' ? 'Told it so, nothing more.' : 'Told it why, and to re-read its last turn and continue.')}`,
      },
      revived: true,
    };
  }
}

/** Whether the end read now is the one planned: the same cause, a lone vanished terminal being what a cascade planned as tmux's. */
function sameEnd(planned: ReviveCause, now: ReviveCause): boolean {
  const key = (cause: ReviveCause): string =>
    cause.kind === 'tmux_crashed' ? causeKey({ kind: 'terminal_gone' }) : causeKey(cause);
  return key(planned) === key(now);
}

const failureText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A planner refusal as the lead reads it: the same reason, with the facts that make its sentence. */
function leftWhy(why: ReviveRefusal, state: ReviveState, subject: ReviveSubject, nowMs: number): LeftWhy {
  const sessionId = subject.id;
  if (why === 'hourly_cap') {
    if (byRestart(subject))
      return {
        code: 'hourly_cap',
        times: restartsInCapWindow(state.sessions[sessionId], nowMs).length,
        cap: REVIVE_RESTART_CAP,
        restart: true,
      };
    return {
      code: 'hourly_cap',
      times: revivesInCapWindow(state.sessions[sessionId], nowMs).length,
      cap: REVIVE_HOURLY_CAP,
    };
  }
  if (why === 'breaker_open')
    return { code: 'breaker_open', ...(state.breaker === undefined ? {} : { until: state.breaker.until }) };
  if (why.startsWith('refused:')) return { code: 'refused', reason: why.slice('refused:'.length) };
  return { code: why as Exclude<ReviveRefusal, 'hourly_cap' | 'breaker_open' | `refused:${string}`> };
}

/** The list of starts after a computer restart this start leaves: the old ones still in the hour, and this one if it follows a restart. */
function restartsField(
  previous: ReviveSessionRecord | undefined,
  planned: ReviveSubject,
  nowMs: number,
  at: string,
): Pick<ReviveSessionRecord, 'restarts'> {
  const restarts = restartsAfter(previous, planned, nowMs, at);
  return restarts.length === 0 ? {} : { restarts };
}

/**
 * The streak of crashes a ferret is in after this revive. A revive after a computer restart is no crash of its own, so it is
 * not added: the streak stays as it was (and absent stays absent), and three quick restarts never reach the move.
 */
function streakAfter(
  previous: ReviveSessionRecord | undefined,
  planned: ReviveSubject,
  at: string,
): Pick<ReviveSessionRecord, 'streak'> {
  if (byRestart(planned)) return previous?.streak === undefined ? {} : { streak: previous.streak };
  return { streak: withRevive(previous?.streak, planned.login, at) };
}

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
 * - A death the machine's restart caused (the ferret's own cause record shows an earlier boot, `reboot.ts`) is a `reboot` cause and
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

import type { BootRecoveryRow } from '../../contract/boot-recovery.ts';
import type { LaunchOrigin } from '@ferretry/core-ferrets/contract';
import type { WardenAction, WardenConfig } from './protocol.ts';
import type { CutCommand } from './cut-command.ts';
import { judgeCauses, type CauseJudgement, type RebootRead } from './reboot.ts';
import { WARDEN_SWEEP_ORIGIN } from './remedy.ts';
import { withRevive } from './revive-backoff.ts';
import {
  breakerVerdict,
  causeKey,
  causeText,
  classifyEnd,
  deathKey,
  EMPTY_REVIVE_STATE,
  noteDiedAgain,
  type PlannedRevive,
  planRevives,
  REVIVE_BATCH_LIMIT,
  REVIVE_CAP_WINDOW_MS,
  REVIVE_HOURLY_CAP,
  revivesInCapWindow,
  type ReviveCause,
  type ReviveEvent,
  type ReviveRefusal,
  type ReviveState,
  type ReviveSubject,
  reviveMessage,
} from './revive.ts';
import type { WardenFocusTask } from './focus-task.ts';
import type { LeadCause, LeftWhy } from './lead-report.ts';
import type { TellLead } from './lead-teller.ts';
import { fitOwnerNotice } from './owner-notice.ts';
import { instantMs, isoFromMs } from './time.ts';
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
  | { readonly ok: true; readonly caveat?: string }
  | { readonly ok: false; readonly reason: string };

/** What asking for another login came to (see {@link WardenRevivePorts.moveLogin}). */
export type WardenMoveAttempt =
  | { readonly kind: 'proposed'; readonly agent: string }
  | { readonly kind: 'none'; readonly reason: string }
  | { readonly kind: 'held'; readonly reason: string };

export interface WardenReviveNotice {
  /** Which owner-facing sentence this is: the breaker's pause, or one ferret left dead at the hourly cap. */
  readonly kind?: 'breaker' | 'cap';
  readonly sessionId: string;
  readonly title: string;
  readonly subject: string;
  readonly why: string;
}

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
  readonly recovery?: {
    owed(): Promise<readonly BootRecoveryRow[]>;
    close(ferret: string): Promise<void>;
  };
  /** Machine load, read before every wave and launch. */
  startsHeld?(): boolean;
  spendHeld?(login: string): Promise<string | undefined>;
  /** A person, question or proposal holding this ferret. Unreadable holds; checked before proposing and again before resume. */
  ownerHold?(sessionId: string): Promise<string | undefined>;
  /** The masked, still-open shell call from this ferret's own transcript. A failed or ambiguous read says nothing. */
  cutCommand?(sessionId: string): Promise<CutCommand | undefined>;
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
const DAY_MS = 24 * 60 * 60_000;
/** With revive off, the dead are looked for (a read of each one's events) at most this often: a report is told once anyway. */
const LEFT_SCAN_MS = 5 * 60_000;

/** Persist after each wave: the sweep applies the actions and writes the document. */
export type WardenRevivePersist = (revive: ReviveState, actions: readonly WardenAction[]) => Promise<void>;

export class WardenReviveService {
  private leftScanAt: number | undefined;

  constructor(private readonly ports: WardenRevivePorts) {}

  async run(input: WardenReviveInput, persist: WardenRevivePersist): Promise<WardenReviveResult> {
    const { config, nowMs } = input;
    const at = isoFromMs(nowMs);
    const owed = (await this.ports.recovery?.owed()) ?? [];
    const none: WardenReviveResult = {
      revive: input.revive ?? EMPTY_REVIVE_STATE,
      actions: [],
      revived: new Set(),
    };
    // A revive IS a resume of a dead agent: an owner who has not let the Warden resume alone has not let it
    // revive alone either, whatever `revive.enabled` says.
    if (!config.enabled) return none;
    // Not allowed to revive: nothing is started, but the lead still hears what died and why it was left.
    if (!config.revive.enabled) return await this.reportLeft(input, none, { code: 'revive_off' });
    if (!config.mayActAlone.resume) return await this.reportLeft(input, none, { code: 'resume_not_allowed' });
    // The machine's own switch for unattended resumes, fail closed: off or unreadable revives nothing. An operator's own
    // resume never comes through here.
    const switched = await this.ports.autoResume().catch((): undefined => undefined);
    if (switched !== true) {
      if (switched === false) for (const row of owed) await this.ports.recovery?.close(row.ferret);
      // Switched off (not merely unreadable): remember it, so a death that happens while it is off is not brought back
      // by switching it on. Written once; the next sweeps find it already there.
      const before = input.revive ?? EMPTY_REVIVE_STATE;
      if (switched === false && before.offSince === undefined) {
        await persist({ ...before, offSince: at }, []);
        // Auto-revive going quiet must leave a trace: otherwise the first sign is a ferret that was never brought back.
        this.ports.journal.record('fleet.warden_revive_switched_off', { since: at });
      }
      return await this.reportLeft(input, none, { code: 'switched_off' });
    }

    let state = this.housekeeping(input.revive ?? EMPTY_REVIVE_STATE, input.fleet, nowMs);
    // Switched on again after being off: only deaths from now on are the Warden's to revive.
    if (state.offSince !== undefined) {
      this.ports.journal.record('fleet.warden_revive_switched_on', { offSince: state.offSince, armedAt: at });
      const { offSince: _off, ...rest } = state;
      state = { ...rest, armedAt: at };
    }
    const found = await this.candidates(input, state);
    state = found.state;
    await this.tellEnded(found.ended);
    // Every death seen (handled or not) is remembered on its wave, so a wave whose members die across several sweeps still counts whole.
    state = noteDiedAgain(state, found.subjects);
    const fresh = found.subjects.filter(
      subject => subject.cause.kind === 'reboot' || state.refused[deathKey(subject)] === undefined,
    );

    const tripped = state.breaker === undefined ? breakerVerdict(state, fresh, nowMs, config.revive) : undefined;
    if (tripped !== undefined) {
      // The waves are spent once the breaker opens: what it counted must not reopen it the moment it closes.
      state = { ...state, breaker: tripped, batches: [] };
      this.ports.journal.record('fleet.warden_revive_breaker_opened', { why: tripped.why, until: tripped.until });
      const subject = fresh[0];
      if (subject !== undefined)
        await this.ports.notifyOwner({
          kind: 'breaker',
          sessionId: subject.id,
          title: 'Auto-revive paused',
          ...fitOwnerNotice({
            subject: `Auto-revive is paused until ${tripped.until}: ${tripped.why}.`,
            why: `Ferretry started sessions again after they died, and they died again (${tripped.why}). It will not revive anything else until ${tripped.until}. Turn auto-revive off in config/warden.yaml (revive.enabled: false) to stop it altogether.`,
          }),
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
      if (subject.cause.kind === 'reboot' && why !== 'breaker_open' && why !== 'hourly_cap')
        await this.ports.recovery?.close(subject.id);
      if (state.refused[deathKey(subject)] === undefined) {
        await this.refuse(subject.id, why);
        await this.tellDied(subject, { status: 'left', why: leftWhy(why, state, subject.id, nowMs) });
      }
      state = { ...state, refused: { ...state.refused, [deathKey(subject)]: at } };
      if (why === 'hourly_cap') state = await this.tellCapped(subject, state, nowMs);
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

    for (const [index, wave] of plan.waves.entries()) {
      if (index > 0) await this.ports.sleep(config.revive.waveGapSeconds * 1000);
      if (this.ports.startsHeld?.()) break;
      const done: string[] = [];
      const waveActions: WardenAction[] = [];
      for (const planned of wave) {
        if (this.ports.startsHeld?.()) break;
        const outcome = await this.reviveOne(planned, state, input, spend, persist);
        state = outcome.state;
        waveActions.push(outcome.action);
        actions.push(outcome.action);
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
      await persist(state, waveActions);
    }
    if (plan.waves.length === 0 || this.ports.startsHeld?.()) await persist(state, []);
    return { revive: state, actions, revived };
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
  ): Promise<WardenReviveResult> {
    if (this.ports.lead === undefined) return none;
    // Every sweep would otherwise read the events of every recently failed ferret to tell what was already told.
    if (this.leftScanAt !== undefined && input.nowMs - this.leftScanAt < LEFT_SCAN_MS) return none;
    this.leftScanAt = input.nowMs;
    const found = await this.candidates(input, input.revive ?? EMPTY_REVIVE_STATE, false);
    await this.tellEnded(found.ended);
    for (const subject of found.subjects) await this.tellDied(subject, { status: 'left', why });
    return none;
  }

  private async tellDied(
    subject: Pick<ReviveSubject, 'id' | 'cause' | 'diedAt'>,
    outcome: DiedOutcome,
    phase?: string,
  ): Promise<void> {
    await this.ports.lead?.({
      sessionId: subject.id,
      causeKey: deathKey(subject) + (phase === undefined ? '' : `@${phase}`),
      cause: {
        kind: 'died',
        dying:
          subject.cause.kind === 'reboot'
            ? 'was running when the machine restarted'
            : `died because ${causeText(subject.cause)}`,
        diedAt: subject.diedAt,
        outcome,
      },
      // The teller verifies actual owner coverage; a successful top-level revival still gets its quiet notice.
      ...(outcome.status === 'left' && outcome.why.code === 'hourly_cap' ? { ownerFallback: false } : {}),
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
      });
  }

  /** The failed, non-investigator sessions whose journal ends in an abnormal exit. */
  private async candidates(
    input: WardenReviveInput,
    state: ReviveState,
    record = true,
  ): Promise<{
    readonly subjects: readonly ReviveSubject[];
    readonly state: ReviveState;
    readonly ended: readonly EndedDeath[];
  }> {
    const horizon = input.config.revive.windowMinutes * 60_000 * CANDIDATE_WINDOWS;
    // Read once per run, and only if a death needs it.
    const bootNow = (async () => await this.ports.boot?.bootId().catch((): undefined => undefined))();
    const at = isoFromMs(input.nowMs);
    const owed = (await this.ports.recovery?.owed()) ?? [];
    const pending = new Map(owed.map(row => [row.ferret, row]));
    for (const row of owed)
      if (!input.fleet.some(view => view.config.id === row.ferret)) await this.ports.recovery?.close(row.ferret);
    const subjects: ReviveSubject[] = [];
    const ended: EndedDeath[] = [];
    let next = state;
    for (const view of input.fleet) {
      const row = pending.get(view.config.id);
      if (row !== undefined) {
        const expired = input.nowMs - Date.parse(row.askedAt) >= DAY_MS;
        if (view.state.status !== 'failed' || expired) {
          await this.ports.recovery?.close(row.ferret);
          if (expired)
            await this.tellDied(
              { id: row.ferret, diedAt: row.askedAt, cause: { kind: 'reboot' } },
              { status: 'left', why: { code: 'refused', reason: 'its boot recovery waited 24 hours' } },
            );
          continue;
        }
      }
      if (view.state.status !== 'failed') continue;
      if (view.config.label?.trim() === WARDEN_LABEL || view.config.wardenLineage === true) continue;
      // A person cut it off: only a person brings it back. Its own crash must not undo the revoke.
      if (view.config.credentialRevoked === true) continue;
      const finished = instantMs(view.state.finishedAt);
      if (row === undefined && (finished === undefined || input.nowMs - finished > horizon)) continue;
      // It died while auto-resume was off: switching it on is not a request to bring this one back.
      const armed = state.armedAt === undefined ? undefined : instantMs(state.armedAt);
      if (row === undefined && armed !== undefined && finished !== undefined && finished < armed) continue;
      const verdict = classifyEnd(view.state.status, await this.ports.events.read(view.config.id));
      if (verdict.kind === 'leave') {
        if (row !== undefined) await this.ports.recovery?.close(row.ferret);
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
      };
      if (row !== undefined) {
        if (Date.parse(verdict.diedAt) > Date.parse(row.askedAt)) {
          await this.ports.recovery?.close(row.ferret);
          continue;
        }
        subjects.push({ ...subject, cause: { kind: 'reboot' }, recoveryAskedAt: row.askedAt });
        continue;
      }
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
      if (evidence.kind === 'ordinary') subjects.push(subject);
    }
    return { subjects, state: next, ended };
  }

  /** A reboot needs a checked launch on another known boot AND a terminal death compatible with being live at reboot. */
  private async rebootOf(
    sessionId: string,
    bootNow: Promise<string | undefined>,
    askedAt?: string,
  ): Promise<CauseJudgement> {
    if (this.ports.boot === undefined) return { kind: 'ordinary' };
    const read = await this.ports.boot.causes(sessionId).catch((): RebootRead => ({ kind: 'unavailable' }));
    const last = read.kind === 'read' ? read.causes.at(-1) : undefined;
    if (
      askedAt !== undefined &&
      last?.act !== 'stop' &&
      last?.at !== undefined &&
      Date.parse(last.at) >= Date.parse(askedAt)
    )
      return { kind: 'held', why: 'somebody launched it after the boot handoff, so that obligation is closed' };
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

  private async heldReason(id: string): Promise<string | undefined> {
    if (this.ports.ownerHold === undefined) return 'whether a person or question holds it could not be checked';
    return await this.ports.ownerHold(id).catch(() => 'whether a person or question holds it could not be checked');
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
    const times = revivesInCapWindow(record, nowMs).length;
    await this.ports.notifyOwner({
      kind: 'cap',
      sessionId: subject.id,
      title: 'Ferret left stopped',
      ...fitOwnerNotice({
        subject: `Ferretry started ${subject.id} again ${times} times in the last hour and it died again, so it is left stopped.`,
        why: `Auto-revive brings one ferret back at most ${REVIVE_HOURLY_CAP} times an hour so a crash cannot become a loop. Look at why it keeps dying, then resume it yourself.`,
      }),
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
    await this.tellDied(planned, { status: 'left', why: { code: 'refused', reason: why } });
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
      const evidence = await this.rebootOf(planned.id, bootNow, planned.recoveryAskedAt);
      if (evidence.kind === 'held') {
        if (planned.cause.kind === 'reboot') {
          await this.ports.recovery?.close(planned.id);
        }
        return evidence.why;
      }
      const cause: ReviveCause = planned.cause.kind === 'reboot' ? { kind: 'reboot' } : verdict.cause;
      if (sameEnd(planned.cause, cause))
        return planned.cause.kind === 'reboot' ? await this.heldReason(planned.id) : undefined;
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
  ): Promise<{ readonly state: ReviveState; readonly action: WardenAction; readonly revived: boolean }> {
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
    if (planned.cause.kind === 'reboot') {
      const switched = await this.ports.autoResume().catch(() => undefined);
      if (switched !== true) {
        if (switched === false) await this.ports.recovery?.close(planned.id);
        return {
          state,
          action: { ...base, outcome: 'held', detail: 'Auto-resume is off or unreadable' },
          revived: false,
        };
      }
    }
    await this.ports.events.emit(planned.id, 'warden.revive_planned', {
      cause,
      wave: planned.wave,
      crash: planned.crash,
    });
    // The spend cap comes first: a login past its budget starts nothing new, so nothing here would take (nor is a move asked of it).
    const spendHeld =
      planned.cause.kind !== 'reboot'
        ? undefined
        : planned.login === undefined
          ? 'its login is unknown, so its spend cap could not be checked'
          : await this.spendReason(planned.login, spend);
    const evidence =
      spendHeld === undefined && planned.cause.kind === 'reboot'
        ? await this.rebootOf(planned.id, (async () => await this.ports.boot?.bootId())(), planned.recoveryAskedAt)
        : undefined;
    if (evidence?.kind === 'held') {
      await this.ports.recovery?.close(planned.id);
      await this.tellDied(planned, { status: 'left', why: { code: 'refused', reason: evidence.why } });
      return {
        state: { ...state, refused: { ...state.refused, [deathKey(planned)]: at } },
        action: { ...base, outcome: 'held', detail: evidence.why },
        revived: false,
      };
    }
    const held = spendHeld ?? (planned.cause.kind === 'reboot' ? await this.heldReason(planned.id) : undefined);
    if (held !== undefined) {
      const why: ReviveRefusal = `refused:${held}`;
      if (state.refused[deathKey(planned)] === undefined) {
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
    const changed = await this.changedSincePlan(planned);
    if (changed !== undefined) {
      if (planned.cause.kind === 'reboot' && state.refused[deathKey(planned)] === undefined)
        await this.tellDied(planned, { status: 'left', why: { code: 'refused', reason: changed } });
      const why: ReviveRefusal = `refused:${changed}`;
      await this.refuse(planned.id, why);
      return {
        // Ordinary changed deaths remain eligible for their own judgement.
        state:
          planned.cause.kind === 'reboot'
            ? { ...state, refused: { ...state.refused, [deathKey(planned)]: at } }
            : state,
        action: {
          ...base,
          outcome: 'held',
          detail: `Not started again after ${causeText(planned.cause)}: ${changed}.`,
        },
        revived: false,
      };
    }
    if (this.ports.startsHeld?.())
      return { state, action: { ...base, outcome: 'held', detail: 'machine load holds starts' }, revived: false };
    const previous = state.sessions[planned.id];
    if (planned.cause.kind === 'reboot') {
      // Persist the attempt BEFORE closing the obligation and entering a launch of uncertain outcome.
      state = {
        ...state,
        refused: { ...state.refused, [deathKey(planned)]: at },
        sessions: {
          ...state.sessions,
          [planned.id]: {
            revivedAt: at,
            attempts: (previous?.attempts ?? 0) + 1,
            recent: [...revivesInCapWindow(previous, nowMs), at],
            crashRevives: previous?.crashRevives ?? 0,
            streak: withRevive(previous?.streak, planned.login, at),
            ...(previous?.capNoticedAt === undefined ? {} : { capNoticedAt: previous.capNoticedAt }),
          },
        },
      };
      await persist(state, []);
      await this.ports.recovery?.close(planned.id);
    }
    const outcome = await this.ports.resume(
      planned.id,
      reviveMessage(planned.cause, planned.diedAt, planned.mode, task, cut),
      // Nobody asked for this revive: the Warden did, unattended, so it is an agent's launch.
      WARDEN_SWEEP_ORIGIN,
    );
    const key = deathKey(planned);
    if (!outcome.ok) {
      const why: ReviveRefusal = `refused:${outcome.reason}`;
      await this.refuse(planned.id, why);
      await this.tellDied(
        planned,
        {
          status: 'left',
          why: {
            code: 'refused',
            reason: planned.cause.kind === 'reboot' ? `its start was refused: ${outcome.reason}` : outcome.reason,
          },
        },
        planned.cause.kind === 'reboot' ? 'launch-refused' : undefined,
      );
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
    await this.tellDied(planned, { status: 'revived' });
    return {
      state: {
        ...state,
        sessions: {
          ...state.sessions,
          [planned.id]: {
            revivedAt: at,
            attempts,
            recent: [...revivesInCapWindow(previous, nowMs), at],
            streak: withRevive(previous?.streak, planned.login, at),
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
        detail: `Started it again: ${causeText(planned.cause)}. ${outcome.caveat ?? (planned.mode === 'interactive' ? 'Told it so, nothing more.' : 'Told it why, and to re-read its last turn and continue.')}`,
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
function leftWhy(why: ReviveRefusal, state: ReviveState, sessionId: string, nowMs: number): LeftWhy {
  if (why === 'hourly_cap')
    return {
      code: 'hourly_cap',
      times: revivesInCapWindow(state.sessions[sessionId], nowMs).length,
      cap: REVIVE_HOURLY_CAP,
    };
  if (why === 'breaker_open')
    return { code: 'breaker_open', ...(state.breaker === undefined ? {} : { until: state.breaker.until }) };
  if (why.startsWith('refused:')) return { code: 'refused', reason: why.slice('refused:'.length) };
  return { code: why as Exclude<ReviveRefusal, 'hourly_cap' | 'breaker_open' | `refused:${string}`> };
}

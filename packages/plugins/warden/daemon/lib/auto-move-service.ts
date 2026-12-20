/**
 * Moving a ferret that hit a limit — the loop that turns `auto-move.ts`'s rules into moves.
 *
 * WHY THIS IS NOT A VERDICT. Like auto-revive, a move here carries out no judgement of an LLM or of Jev: it is a
 * rule about a recorded fact — the ferret's login is out of quota, or past its hard budget — and the owner's
 * explicit `autoMove` setting. So it spends nothing, and it is listed under Recent actions as `auto`.
 *
 * A MOVE TO ANOTHER LOGIN needs either the owner's exact approval or two logins they marked allowed for automatic
 * moves and a fresh target reading. Both paths pass one final live gate under the move lock; an open approval or owner
 * No prevents an automatic move, across stays and without expiry. Warden never closes or withdraws an approval.

 *
 * THE MOVE IS `fy move`'S. Same session id, same conversation, same card and lineage: the move restamps
 * the ferret's login and relaunches its conversation there, through the move's own preflight. The only
 * thing the Warden adds is choosing the login, and — when the owner allowed it — clearing the way.
 *
 * WHAT IT NEVER DOES:
 * - move a ferret with an input card open, a secret it holds, or a prompt waiting on the owner (`ownerHold`);
 * - move one more than `maxMovesPerHour` times an hour;
 * - move one onto a login that is not ready, holds spend, is out of quota or short of `minHeadroomPercent`, is the
 *   one that ran out, or — unless named — belongs to another provider (`chooseMoveTarget`);
 * - stop a background job the owner did not let it stop. Without `forceStopBackground` the ferret is ASKED, with
 *   the same message `fy move` sends, and given `waitMinutes`; then the owner is told.
 *
 * A LOGIN THAT ENDED (`login_ended`) is the one trigger that is not a quota. Dead is a LEVEL: every sweep re-reads the logins'
 * `ended` fact, a fresh read before the wave, and PROPOSES moving each ferret on an ended login to another login
 * of the same harness and provider, spread by headroom ({@link pickSpread}). Each is keyed `ferret|login|signIn`, so a replay
 * of the same end asks nothing twice. Every such ferret is `parked` where it is while the owner decides, and so is one with nowhere to go;
 * It resumes on its own login once that is signed in again ({@link WardenAutoMoveService.run}).
 *
 * WHERE NOTHING QUALIFIES the ferret waits where it is and is resumed by rule once its limit has reset
 * ({@link WardenAutoMoveService.run}; once per reset, only where `mayActAlone.resume` allows, never under something of the
 * owner's), with Jev and triage off. The owner is told once, with the reset time in Pacific.
 *
 * Each reason a ferret is not moved is recorded ONCE per episode (the same trigger, login and reason), and the
 * owner is told once, so a standing refusal never refills Recent actions every sweep.
 */

import type { WardenAction, WardenAutoMoveTrigger, WardenConfig } from './protocol.ts';
import type { AgentJob } from './foreign.ts';
import type { FleetRuntimeView, PackFleetFacts } from './foreign.ts';
import {
  type AutoMoveMemory,
  type AutoMoveSessionMemory,
  type AutoMoveSubject,
  autoMoveHoldKey,
  chooseFailoverTarget,
  chooseMoveTarget,
  EMPTY_AUTO_MOVE_MEMORY,
  endKey,
  loginEndedSubjects,
  type LoginEndRecord,
  movesInLastHour,
  moveTriggers,
  noFreshReading,
  parseAutoMoveMemory,
  pickSpread,
  pruneAutoMoveMemory,
  rankMoveTargets,
  rateLimitedSubjects,
  runtimeNamed,
  recordMove,
  sessionMemory,
  triedLine,
  withEnd,
  withoutEnd,
  withSession,
} from './auto-move.ts';
import type { WardenMoveCandidates } from './prompt.ts';
import { instantMs } from './time.ts';
import { FactsUnavailableError } from './facts-unavailable.ts';
import { fitOwnerNotice } from './owner-notice.ts';
import { isoFromMs, pacificOf } from './time.ts';
import type { WardenSessionView } from './types.ts';
import { type AllowedMove, allowedMove } from './auto-move-allowed.ts';
import { type MoveProposal, proposalKey, proposalOfKey, proposedLine } from './move-proposal.ts';
import type { LeadCause } from './lead-report.ts';
import type { TellLead } from './lead-teller.ts';
import { readMoveLaunch, retryableMoveRefusal, retryLater, retryPending } from './move-retry.ts';

/** What stopping a ferret's own jobs did: what was stopped, and what is somehow still running. */
export interface StoppedAgentJobs {
  readonly stopped: readonly AgentJob[];
  readonly survivors: readonly AgentJob[];
}

interface WardenAutoMoveNotice {
  readonly sessionId: string;
  /** What moves the ferret: the owner's words and the agenda item's context differ for a login that ended. */
  readonly trigger: WardenAutoMoveTrigger;
  readonly title: string;
  readonly subject: string;
  readonly why: string;
}

/** What a move must not change: the model (selector included) and the effort the ferret runs on. */
export interface MoveKeep {
  readonly model: string;
  readonly effort?: string;
}

export interface WardenAutoMovePorts {
  /** Mask raw provider detail before notice clipping or failed-move listing. A failure emits no unmasked notice. */
  mask?(text: string): Promise<string>;
  /** The fleet's facts as `fy recommend` reads them. Throws when they cannot be read: no login is chosen blind. */
  facts(): Promise<PackFleetFacts>;
  /**
   * Why the ferret must not be moved right now — an input card open, a secret it holds, a surface it handed to
   * the owner, a prompt waiting on them — or `undefined`. Total: a check that cannot be made is a reason.
   */
  ownerHold(sessionId: string): Promise<string | undefined>;
  /** The ferret's own background jobs that keep the move's safety check from passing. Throws when it cannot look. */
  blockingJobs(sessionId: string): Promise<readonly AgentJob[]>;
  /** Stop the ferret's own jobs under its own pane, and nothing else. */
  stopJobs(sessionId: string): Promise<StoppedAgentJobs>;
  /** Move the ferret — same session — to `agent`. `note` opens the turn it is handed. Throws when it did not move. */
  move(
    sessionId: string,
    request: { readonly agent: string; readonly from: string; readonly note: string; readonly keep: MoveKeep },
  ): Promise<void>;
  /**
   * Resume the ferret in place — the guarded resume every Warden act shares, as the Warden's own origin — when the
   * limit it sat on has reset. `message` is the turn it is handed (a live ferret is told it by a send; a stopped one
   * starts on it). Throws when Ferrets refused it, with the reason.
   */
  resume(sessionId: string, message: string): Promise<void>;
  /**
   * The login the ferret is on NOW, read inside the mover's lock — a sweep and a budget stop may both have meant to
   * move it, and the second must see that the first already did. `undefined` when it cannot be read or is gone.
   */
  agentOf(sessionId: string): Promise<string | undefined>;
  /**
   * The model (its exact selector, `[1m]` included) and the effort the ferret runs on NOW, read live; `undefined` when they
   * cannot be established (no model recorded, the ferret is gone). A failed read throws. Every move is refused without it.
   */
  launchOf(sessionId: string): Promise<MoveKeep | undefined>;
  /**
   * Who has been moved, when, and what each was asked or held for (`auto-move.ts`). The mover owns it: every
   * read and write happens inside its one lock, so two paths can never both pass the hourly cap.
   */
  readonly ledger: {
    read(): Promise<unknown>;
    write(memory: AutoMoveMemory, actions?: readonly WardenAction[]): Promise<void>;
  };
  /**
   * Asks the owner to approve moving a ferret to another login (one approval per proposal, the same one again while it
   * stands). `because` is the trigger's own sentence; `reading` is set when the login has no fresh usage reading ("no fresh
   * reading: unknown (last read 4 min ago)"), so the owner is told it is not known to have room. `'raised'`, or why it could
   * not be asked (a full board, say).
   */
  propose(proposal: MoveProposal, because: string, reading?: string): Promise<'raised' | { readonly refused: string }>;
  /** One notice to the owner. Total. */
  notifyOwner(notice: WardenAutoMoveNotice): Promise<void>;
  /** Append one Warden event to the ferret's own journal. Total. */
  emit(sessionId: string, type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
  journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  /**
   * The Warden could not move `sessionId`; `detail` says why. Lists the ferret on the one machine item of ferrets the
   * Warden could not move (`auto-move-failures.ts`). Absent: nothing is listed. Total: a throw is swallowed.
   */
  failed?(sessionId: string, detail: string, quiet: boolean): Promise<void>;
  /** A run is over: drop what no longer needs a move (moved, stopped or gone) from that list. Absent: nothing is dropped. */
  settled?(): Promise<void>;
  /** The owner was asked to approve moving `sessionId`: drop it from that list, since it now waits on them. Total. */
  proposed?(sessionId: string): Promise<void>;
  /**
   * Tell the ferret's lead what stopped a move (`lead-teller.ts`): once per cause, to its live autonomous lead, else (where the
   * owner has no item of their own for it) to the owner's quiet list. Total. Absent: nobody is told; nothing else changes.
   */
  readonly lead?: TellLead;
  /** Exact approvals and original raise times on this source login, including archived owner answers. Throws on unknown. */
  approvals(
    sessionId: string,
    from: string,
    sinceMs?: number,
    askId?: string,
  ): Promise<{
    readonly open: number;
    readonly rejected: boolean;
    readonly approval?: NonNullable<AutoMoveSessionMemory['proposed']>;
  }>;
}

export interface WardenAutoMoveInput {
  readonly fleet: readonly WardenSessionView[];
  readonly config: WardenConfig;
  readonly nowMs: number;
}

export interface WardenAutoMoveResult {
  readonly actions: readonly WardenAction[];
  /** The ferrets moved this run, so the sweep does not flag them on the same pass. */
  readonly moved: ReadonlySet<string>;
  /** The ferrets resumed at their reset this run, so the sweep does not flag `quota_reset_passed` for them. */
  readonly resumed: ReadonlySet<string>;
}

/**
 * One wave of `login_ended` moves: the fleet's facts read FRESH for it (never carried from an earlier sweep), and how many
 * ferrets each login has been given so far, which is what spreads them.
 */
interface Wave {
  readonly facts: PackFleetFacts;
  readonly placed: Map<string, number>;
}

interface Considered {
  readonly failure?: LeadCause;
  /** The current refusal remains readable even when its Activity row was already recorded. */
  readonly refused?: string;
  readonly memory: AutoMoveMemory;
  readonly action?: WardenAction;
  readonly moved: boolean;
}

/** Reasons that end an episode: nothing is tried again until the ferret is on another login or off its limit. */
const STICKY_REASONS = ['failed', 'survivors', 'error'] as const;

const TRIGGER_WORDS: Readonly<Record<WardenAutoMoveTrigger, (agent: string) => string>> = {
  rate_limited: agent => `${agent} hit its usage limit`,
  budget_exceeded: agent => `${agent} passed its hard spend budget on this machine`,
  login_ended: agent => `${agent} ended and needs signing in again`,
};

/**
 * A job as the OWNER's words name it — a notice that pings their phone, Recent actions a paired device reads, the
 * journal: its pid and its program, never its command line, which can carry a credential the vault does not know.
 * The ferret that started it is told the whole (redacted) command in its own turn ({@link moveNote}).
 */
const program = (job: AgentJob): string => job.command.trim().split(/\s+/u)[0]?.split('/').at(-1) || '?';
const jobList = (jobs: readonly AgentJob[]): string => jobs.map(job => `pid ${job.pid} (${program(job)})`).join(', ');
const jobFacts = (jobs: readonly AgentJob[]) => jobs.map(job => ({ pid: job.pid, program: program(job) }));
const commandList = (jobs: readonly AgentJob[]): string =>
  jobs.map(job => `pid ${job.pid} (${job.command})`).join(', ');

/** What happens to a ferret that has nowhere to go: it waits, and when it carries on by itself. */
function stayPutWords(subject: AutoMoveSubject, config: WardenConfig, nowMs: number): string {
  // An interactive ferret is a person's own terminal: the Warden never hands it a turn, so it promises none.
  if (subject.mode === 'interactive' && subject.resetAt !== undefined)
    return `It stays where it is; you can resume it yourself after ${pacificOf(subject.resetAt)}.`;
  if (subject.resetAt === undefined || !config.mayActAlone.resume)
    return 'It stays where it is; resume it yourself when the limit is over.';
  return subject.resetAt > nowMs
    ? `It stays where it is and resumes on its own at ${pacificOf(subject.resetAt)}.`
    : 'It stays where it is and is being resumed now, its limit has reset.';
}

const HOUR_MS = 60 * 60_000;

/** When its limit resets, and whether the Warden resumes it by itself then: only what a reading gave, and only still ahead. */
function resetFacts(
  subject: AutoMoveSubject,
  config: WardenConfig,
  nowMs: number,
): { readonly resetAt?: number; readonly resumesItself?: boolean } {
  if (subject.resetAt === undefined || subject.resetAt <= nowMs) return {};
  return {
    resetAt: subject.resetAt,
    ...(subject.mode === 'auto' && config.mayActAlone.resume ? { resumesItself: true } : {}),
  };
}

/** The sentence a verdict's move reads under: the investigation found it stuck. */
const verdictWords = (agent: string): string => `the Warden's investigation found it stuck on ${agent}`;

/** No login could take the ferret: a DEFINITE answer, reached only after every guard of `failover` (identity, hold, open approval). */
export class NoMoveTargetError extends Error {}

/** What a refused `failoverTarget` says when no login could take the ferret, minus its first words. */
const NO_LOGIN = /^no login could take it\. (.*)$/su;

/** What tells this limit, sign-in or budget stop from a later one of the same ferret (the proposal's key carries it). */
function episodeOf(subject: AutoMoveSubject, nowMs: number): string {
  if (subject.trigger === 'login_ended') return `e${String(subject.signIn ?? 0)}`;
  return subject.resetAt === undefined ? `h${String(Math.floor(nowMs / HOUR_MS))}` : `r${String(subject.resetAt)}`;
}

/** A return to the same login within an hour/reset must not replay that earlier stay's Asks raise key. */
function proposalEpisode(memory: AutoMoveMemory, id: string, episode: string): string {
  const since = instantMs(sessionMemory(memory, id).stay?.since) ?? 0;
  return since === 0 ? episode : `${episode}-s${since}`;
}

/** One quiet Activity explanation per limit/reset, independent of the wall-clock hour. */
const vetoEpisode = (subject: AutoMoveSubject): string =>
  `${subject.trigger}|${subject.agent}|${subject.resetAt ?? subject.signIn ?? 'limit'}`;

/** The owner was already asked off this login: time never clears an open question or an owner veto. */
const proposedFrom = (memory: AutoMoveMemory, subject: Pick<AutoMoveSubject, 'id' | 'agent'>): boolean =>
  sessionMemory(memory, subject.id).proposed?.from === subject.agent;

const sameMemory = (left: AutoMoveMemory, right: AutoMoveMemory): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

const failureMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class WardenAutoMoveService {
  /**
   * The one lock every move runs under — a sweep's and a budget stop's alike. The ledger is read and written only
   * inside it, so the hourly cap counts every move however the two paths interleave, and a ferret is never
   * considered by both at once.
   */
  private lock: Promise<unknown> = Promise.resolve();

  /** Whether this outage of the facts is already journalled: one line per outage, cleared by the first good read. */
  private unavailableJournalled = false;

  constructor(private readonly ports: WardenAutoMovePorts) {}

  /** One sweep's moves: every ferret sitting on a usage limit, when that is a trigger. */
  async run(input: WardenAutoMoveInput): Promise<WardenAutoMoveResult> {
    const { fleet, config, nowMs } = input;
    const limited = rateLimitedSubjects(fleet, config);
    const live = new Set(fleet.map(view => view.config.id));
    const result = await this.exclusive(async () => {
      const stored = await this.load();
      // A sweep snapshot never establishes a departure or discards an owner veto.
      const loginOf = new Map<string, string | undefined>();
      for (const view of fleet) {
        try {
          loginOf.set(view.config.id, await this.ports.agentOf(view.config.id));
        } catch {
          /* An unreadable live login cannot change its stay. */
        }
      }
      const read = stored;
      const opened = await this.openWave(config, read);
      // An ended login wins over a limit: the ferret is moved for the stronger reason, once.
      const ended = opened.wave === undefined ? [] : loginEndedSubjects(fleet, config, opened.wave.facts);
      const endedIds = new Set(ended.map(subject => subject.id));
      const subjects = [...ended, ...limited.filter(subject => !endedIds.has(subject.id))];
      let memory = pruneAutoMoveMemory(this.settle(read, subjects, opened.unread, loginOf, nowMs), live, nowMs);
      if (opened.wave !== undefined) memory = await this.closeIntents(memory);
      if (!sameMemory(memory, stored)) await this.ports.ledger.write(memory);
      const actions: WardenAction[] = [];
      const moved = new Set<string>();
      const resumed = new Set<string>();
      for (const subject of subjects) {
        const result = await this.guarded(subject, config, memory, nowMs, opened.wave);
        // Written after each ferret, not at the end: a daemon that dies mid-run has already counted the moves made.
        if (!sameMemory(result.memory, memory))
          await this.ports.ledger.write(result.memory, result.action === undefined ? [] : [result.action]);
        memory = result.memory;
        if (result.action !== undefined) actions.push(result.action);
        if (result.moved) moved.add(subject.id);
        if (subject.trigger === 'login_ended') {
          // Whatever kept it on the dead login (cap, owner hold, jobs, a refused move), it is PARKED, so `restoreParked`
          // resumes it once the login is signed in again. It never waits for a usage-limit reset: it cannot run until then.
          const parked = this.parkEnded(subject, memory, nowMs);
          if (!sameMemory(parked, memory)) await this.ports.ledger.write(parked);
          memory = parked;
          continue;
        }
        // Nowhere to go (or held): the ferret waits where it is, and carries on by itself once its limit has reset.
        const wake = await this.resumeAtReset(subject, config, memory, nowMs);
        if (!sameMemory(wake.memory, memory)) await this.ports.ledger.write(wake.memory);
        memory = wake.memory;
        if (wake.action !== undefined) actions.push(wake.action);
        if (wake.resumed) resumed.add(subject.id);
      }
      if (opened.wave !== undefined) {
        const back = await this.restoreParked(opened.wave, config, memory, fleet, nowMs);
        if (!sameMemory(back.memory, memory)) await this.ports.ledger.write(back.memory);
        actions.push(...back.actions);
        for (const id of back.resumed) resumed.add(id);
      }
      return { actions, moved, resumed };
    });
    // After every run, so a ferret since moved, stopped or gone leaves the list of ferrets the Warden could not move.
    try {
      await this.ports.settled?.();
    } catch {
      // The list is a courtesy; a sweep never fails over it.
    }
    return result;
  }

  /**
   * The fresh read a wave of `login_ended` moves is made from — only when that trigger is on, or a ferret is parked waiting
   * for its login. Logins that cannot answer is a RETRYABLE miss: nothing moves on unknown facts, the sweep after tries again,
   * and what was held for an ended login is kept (`unread`) so the owner is not told twice.
   */
  private async openWave(
    config: WardenConfig,
    memory: AutoMoveMemory,
  ): Promise<{ readonly wave?: Wave; readonly unread: boolean }> {
    const parked = Object.values(memory.ends ?? {}).some(end => end.phase === 'parked');
    if (!moveTriggers(config).has('login_ended') && !parked) return { unread: false };
    try {
      const facts = await this.ports.facts();
      this.unavailableJournalled = false;
      return { wave: { facts, placed: new Map() }, unread: false };
    } catch (error) {
      if (!this.unavailableJournalled) {
        this.unavailableJournalled = true;
        this.ports.journal.record('fleet.warden_auto_move_unavailable', { message: failureMessage(error) });
      }
      return { unread: true };
    }
  }

  /**
   * A `login_ended` ferret left on its dead login records the `parked` end unless this sign-in's end already has a record
   * that says so: a `done` move or an earlier `parked` stays, and an `intent` that was then held (it did not move this
   * sweep) becomes `parked`, so the login being signed in again resumes it. The first instant stands.
   */
  private parkEnded(subject: AutoMoveSubject, memory: AutoMoveMemory, nowMs: number): AutoMoveMemory {
    if (subject.loginId === undefined) return memory;
    const key = endKey(subject.id, subject.loginId, subject.signIn ?? 0);
    const known = memory.ends?.[key];
    if (known?.phase === 'intent') {
      const { to: _target, ...rest } = known;
      return withEnd(memory, key, { ...rest, phase: 'parked' });
    }
    if (known !== undefined) return memory;
    return withEnd(memory, key, endRecord(subject, 'parked', undefined, nowMs));
  }

  /**
   * A crash between the two phases: an `intent` whose ferret is no longer on the login it was on was moved (the move landed,
   * its `done` did not) and is closed; one that is gone is forgotten; one still on the dead login stays, and the loop below
   * does it again to the recorded target. A ferret that cannot be read stays as it is until it can.
   */
  private async closeIntents(memory: AutoMoveMemory): Promise<AutoMoveMemory> {
    let next = memory;
    for (const [key, end] of Object.entries(memory.ends ?? {})) {
      if (end.phase !== 'intent') continue;
      try {
        const now = await this.ports.agentOf(end.ferret);
        if (now === undefined) next = withoutEnd(next, key);
        else if (now !== end.agent) next = withEnd(next, key, { ...end, phase: 'done' });
      } catch {
        // Unreadable now: read again next sweep.
      }
    }
    return next;
  }

  /**
   * Ferrets left where they were because their login ended (or no login to take them) carry on by
   * themselves once that login is signed in again: the guarded resume, only where `mayActAlone.resume` allows, never into
   * the owner's own terminal and never under something of theirs. A login that ended AGAIN since (a later sign-in) ends this
   * episode; the new one parks afresh.
   */
  private async restoreParked(
    wave: Wave,
    config: WardenConfig,
    memory: AutoMoveMemory,
    fleet: readonly WardenSessionView[],
    nowMs: number,
  ): Promise<{
    readonly memory: AutoMoveMemory;
    readonly actions: readonly WardenAction[];
    readonly resumed: ReadonlySet<string>;
  }> {
    let next = memory;
    const actions: WardenAction[] = [];
    const resumed = new Set<string>();
    for (const [key, end] of Object.entries(memory.ends ?? {})) {
      if (end.phase !== 'parked') continue;
      const login = wave.facts.credentials.find(credential => credential.id === end.login);
      if (login === undefined) continue;
      if (login.ended !== undefined) {
        if (login.ended.signIn > end.signIn) next = withoutEnd(next, key);
        continue;
      }
      const view = fleet.find(candidate => candidate.config.id === end.ferret);
      try {
        if (
          view === undefined ||
          (await this.ports.agentOf(end.ferret)) !== end.agent ||
          view.config.mode === 'interactive'
        ) {
          next = withoutEnd(next, key);
          continue;
        }
        if (!config.mayActAlone.resume || (await this.holdNow(end.ferret)) !== undefined) continue;
        const base = {
          at: isoFromMs(nowMs),
          sessionId: end.ferret,
          action: 'resume' as const,
          by: 'warden' as const,
          actor: 'auto' as const,
          fromAgent: end.agent,
        };
        next = withoutEnd(next, key);
        try {
          await this.ports.resume(
            end.ferret,
            `Ferretry's Warden: ${end.agent} is signed in again. Re-read your last turn, then continue from where you stopped.`,
          );
        } catch (error) {
          const detail = `Tried to resume it because ${end.agent} is signed in again, and it did not start: ${failureMessage(error)}.`;
          await this.toLead(
            end.ferret,
            `${key}:resume`,
            {
              kind: 'cannot_move',
              from: end.agent,
              because: `${end.agent} was signed in again`,
              why: { code: 'resume_refused', reason: failureMessage(error) },
            },
            true,
          );
          actions.push({ ...base, outcome: 'failed', detail });
          continue;
        }
        this.ports.journal.record('fleet.warden_auto_resumed', { sessionId: end.ferret, agent: end.agent });
        actions.push({ ...base, outcome: 'done', detail: `Resumed it on its own: ${end.agent} is signed in again.` });
        resumed.add(end.ferret);
      } catch (error) {
        this.ports.journal.record('fleet.warden_auto_move_failed', {
          sessionId: end.ferret,
          message: failureMessage(error),
        });
      }
    }
    return { memory: next, actions, resumed };
  }

  /**
   * A ferret whose limit has reset and that is still waiting is resumed — a rule, not a verdict, so it needs no Jev
   * and spends nothing. Once per reset ({@link AutoMoveSessionMemory.resumed}), only where the owner lets the Warden
   * resume alone, and never under something of the owner's.
   */
  private async resumeAtReset(
    subject: AutoMoveSubject,
    config: WardenConfig,
    memory: AutoMoveMemory,
    nowMs: number,
  ): Promise<{ readonly memory: AutoMoveMemory; readonly action?: WardenAction; readonly resumed: boolean }> {
    const { resetAt } = subject;
    const none = { memory, resumed: false };
    // Never a turn typed into the owner's own terminal, and no wait remembered for it: the notice is all it gets.
    if (subject.mode === 'interactive') return none;
    if (resetAt === undefined || !config.mayActAlone.resume) return none;
    const reset = isoFromMs(resetAt);
    if (resetAt > nowMs) {
      // Still waiting: remember for which reset, so the ferret is found again when Ferrets stops showing its limit.
      if (sessionMemory(memory, subject.id).waiting === reset) return none;
      return { memory: withSession(memory, subject.id, entry => ({ ...entry, waiting: reset })), resumed: false };
    }
    if (sessionMemory(memory, subject.id).resumed === reset) return none;
    try {
      if ((await this.ports.agentOf(subject.id)) !== subject.agent) return none;
      if ((await this.holdNow(subject.id)) !== undefined) return none;
      const next = withSession(memory, subject.id, entry => ({ ...entry, resumed: reset }));
      const base = {
        at: isoFromMs(nowMs),
        sessionId: subject.id,
        action: 'resume' as const,
        by: 'warden' as const,
        actor: 'auto' as const,
        fromAgent: subject.agent,
      };
      try {
        await this.ports.resume(
          subject.id,
          `Ferretry's Warden: the usage limit on ${subject.agent} has reset (${pacificOf(resetAt)}). Re-read your last turn, then continue from where you stopped.`,
        );
      } catch (error) {
        // Counted either way: a resume Ferrets refused is not asked again every sweep, and the flag stays for Jev.
        const detail = `Tried to resume it because the ${subject.agent} limit reset at ${pacificOf(resetAt)}, and it did not start: ${failureMessage(error)}.`;
        await this.toLead(
          subject.id,
          `${subject.id}:reset:${reset}`,
          {
            kind: 'cannot_move',
            from: subject.agent,
            because: `the ${subject.agent} limit reset at ${pacificOf(resetAt)}`,
            why: { code: 'resume_refused', reason: failureMessage(error) },
          },
          true,
        );
        return { memory: next, action: { ...base, outcome: 'failed', detail }, resumed: false };
      }
      this.ports.journal.record('fleet.warden_auto_resumed', { sessionId: subject.id, agent: subject.agent });
      const detail = `Resumed it on its own: the ${subject.agent} limit reset at ${pacificOf(resetAt)}.`;
      return { memory: next, action: { ...base, outcome: 'done', detail }, resumed: true };
    } catch (error) {
      this.ports.journal.record('fleet.warden_auto_move_failed', {
        sessionId: subject.id,
        message: failureMessage(error),
      });
      await this.listFailed(subject.id, `Not moved: ${failureMessage(error)}.`);
      return none;
    }
  }

  /**
   * One ferret, now, for a trigger outside the sweep — a login past its hard budget, about to be stopped. There
   * is no waiting here: a ferret whose jobs would have to be asked about is left to the stop that was coming.
   * `away` is true when the ferret is no longer on the login that ran out — moved now, or by a sweep that held the
   * lock first — so there is nothing left on that login to stop.
   */
  async relocate(
    subject: AutoMoveSubject,
    config: WardenConfig,
    nowMs: number,
  ): Promise<{ readonly action?: WardenAction; readonly away: boolean }> {
    if (!moveTriggers(config).has(subject.trigger)) return { away: false };
    // A login that ended is moved by the sweep's wave only: it needs the fresh facts and the spread that wave holds.
    if (subject.trigger === 'login_ended') return { away: false };
    return await this.exclusive(async () => {
      if ((await this.ports.agentOf(subject.id)) !== subject.agent) return { away: true };
      const stored = await this.load();
      const memory = this.observeStay(stored, subject.id, subject.agent, nowMs);
      const result = await this.guarded(subject, config, memory, nowMs);
      if (!sameMemory(result.memory, stored))
        await this.ports.ledger.write(result.memory, result.action === undefined ? [] : [result.action]);
      return { ...(result.action === undefined ? {} : { action: result.action }), away: result.moved };
    });
  }

  /**
   * The login an LLM verdict's `MOVE (agent)` really moves a ferret to: the one it named when the rules allow
   * it, else the best login they do allow. Throws, with every reason, when there is none — a verdict is never
   * carried out onto a login nobody checked.
   */
  async failoverTarget(
    source: {
      readonly agent: string;
      readonly harness: AutoMoveSubject['harness'];
      readonly model?: string;
      readonly effort?: string;
    },
    named: string,
    config: WardenConfig,
  ): Promise<{ readonly agent: string; readonly note?: string; readonly reading?: string }> {
    const facts = await this.ports.facts();
    if (!facts.runtimes.some(runtime => runtimeNamed(runtime, source.agent)))
      throw new Error(`the source login ${source.agent} is unknown, so no move or resume is allowed`);
    const choice = chooseFailoverTarget({
      source,
      named,
      facts,
      targets: config.autoMove.targets,
      minHeadroomPercent: config.autoMove.minHeadroomPercent,
    });
    if (choice.kind === 'none') throw new NoMoveTargetError(`no login could take it. ${triedLine(choice.tried)}`);
    const refused = 'refusedNamed' in choice ? choice.refusedNamed : undefined;
    return {
      agent: choice.runtime.wrapper,
      ...(refused === undefined
        ? {}
        : { note: `${named} was turned down (${refused.why}), so it went to ${choice.runtime.name} instead.` }),
      ...(choice.reading === undefined ? {} : { reading: choice.reading }),
    };
  }

  /**
   * An investigation's `MOVE (agent)`, under the SAME guard as a scheduled move: the one lock, a fail-closed owner-hold
   * read and the hourly cap. The target is always another login, so the move is PROPOSED to the owner and nothing is moved
   * now; it is made when they approve (`approve`). Throws, with the reason, when it cannot be proposed — the verdict is
   * then a failed act. Whether a verdict may act alone at all (`mayActAlone.failover`) is the caller's, and unchanged.
   */
  async failover(
    request: {
      readonly sessionId: string;
      readonly source: { readonly agent: string; readonly harness: AutoMoveSubject['harness'] };
      readonly named: string;
      /** Why it is asked, in the owner's words (a revive's "died 3 times in a row"); absent: an investigation found it stuck. */
      readonly because?: string;
    },
    config: WardenConfig,
    nowMs: number,
  ): Promise<{ readonly agent: string; readonly note?: string }> {
    const { sessionId, source, named } = request;
    return await this.exclusive(async () => {
      // Moved since the verdict was read — by a sweep, a budget stop or a person: there is nothing left to move.
      if ((await this.ports.agentOf(sessionId)) !== source.agent)
        throw new Error('it is no longer on the login the verdict was about, so it was not moved');
      const blocked = await this.holdNow(sessionId);
      if (blocked !== undefined) throw new Error(`not moved: ${blocked}`);
      const stored = await this.load();
      const observed = this.observeStay(stored, sessionId, source.agent, nowMs);
      const resolved = await this.resolveApproval(observed, sessionId, source.agent);
      if (resolved === undefined)
        throw new Error(
          'not moved: whether you were already asked about it could not be checked, so it was not proposed',
        );
      const memory = resolved;
      if (!sameMemory(memory, stored)) await this.ports.ledger.write(memory);
      if (proposedFrom(memory, { id: sessionId, agent: source.agent }))
        throw new Error(
          `not moved: you were already asked about moving it off ${source.agent}, so it was not proposed again`,
        );
      const moves = movesInLastHour(memory, sessionId, nowMs);
      const because = request.because ?? verdictWords(source.agent);
      if (moves >= config.autoMove.maxMovesPerHour) {
        await this.toLead(sessionId, `${source.agent}->${named}:cap`, {
          kind: 'move_rejected',
          from: source.agent,
          because,
          why: { code: 'cap', moves, max: config.autoMove.maxMovesPerHour },
        });
        throw new Error(
          `not moved: it was already moved ${moves === 1 ? 'once' : `${moves} times`} in the last hour, the most the Warden settings allow`,
        );
      }
      let target: Awaited<ReturnType<WardenAutoMoveService['failoverTarget']>>;
      try {
        const launch = await this.ports.launchOf(sessionId);
        // Only the LIVE model counts: whatever the caller carried is not evidence of what the ferret runs on now.
        const { agent, harness } = source;
        target = await this.failoverTarget({ agent, harness, ...launch }, named, config);
      } catch (error) {
        const none = NO_LOGIN.exec(failureMessage(error));
        if (none?.[1] !== undefined)
          await this.toLead(sessionId, `${source.agent}->${named}:no_login`, {
            kind: 'cannot_move',
            from: source.agent,
            because,
            why: { code: 'no_login', tried: none[1] },
          });
        throw error;
      }
      const proposal: MoveProposal = {
        sessionId,
        from: source.agent,
        to: target.agent,
        trigger: 'verdict',
        episode: proposalEpisode(memory, sessionId, `h${String(Math.floor(nowMs / HOUR_MS))}`),
      };
      const pending = withSession(memory, sessionId, entry => ({
        ...entry,
        proposed: this.proposalIntent(proposal, nowMs, because, target.reading),
      }));
      await this.ports.ledger.write(pending);
      const outcome = await this.ports
        .propose(proposal, because, target.reading)
        .catch(error => ({ refused: failureMessage(error) }));
      if (outcome !== 'raised') throw new Error(`not moved: it could not be proposed to you: ${outcome.refused}`);
      this.ports.journal.record('fleet.warden_move_proposed', {
        sessionId,
        from: source.agent,
        to: target.agent,
        trigger: 'verdict',
      });
      await this.toLead(
        sessionId,
        `${source.agent}->${target.agent}:${proposal.episode}`,
        {
          kind: 'move_rejected',
          from: source.agent,
          to: target.agent,
          because,
          why:
            target.reading === undefined
              ? { code: 'investigation' }
              : { code: 'no_fresh_reading', reading: target.reading },
        },
        false,
        proposalKey(proposal),
      );
      const raised = await this.resolveApproval(pending, sessionId, source.agent);
      if (raised !== undefined) await this.ports.ledger.write(raised);
      const note = [target.note, target.reading === undefined ? undefined : `${target.agent} has ${target.reading}.`]
        .filter((part): part is string => part !== undefined)
        .join(' ');
      return { agent: target.agent, ...(note === '' ? {} : { note }) };
    });
  }

  /** Lists a ferret that could not be moved on the machine item. Total: the list is a courtesy to the owner, never a reason to throw. */
  private async listFailed(sessionId: string, detail: string): Promise<void> {
    try {
      await this.ports.failed?.(sessionId, (await this.ports.mask?.(detail)) ?? detail, false);
    } catch {
      // Total: see above.
    }
  }

  /** The owner-hold read, total: a read that throws is a reason not to move. */
  private async holdNow(sessionId: string): Promise<string | undefined> {
    try {
      return await this.ports.ownerHold(sessionId);
    } catch (error) {
      return `whether something of the owner's is open on it could not be checked (${failureMessage(error)})`;
    }
  }

  /**
   * For each ferret, the logins an investigation may pick for it (`fy move -a <login>`): the ready ones, most
   * headroom first. A ferret whose login cannot be read, or any ferret when the facts cannot be, gets an empty list —
   * which the prompt reads as "do not move".
   */
  async moveCandidates(
    sessions: readonly Pick<WardenSessionView, 'config'>[],
    config: WardenConfig,
  ): Promise<readonly WardenMoveCandidates[]> {
    const facts = await this.ports.facts().catch(() => undefined);
    const live = await Promise.all(
      sessions.map(async view => {
        const launch = await this.ports.launchOf(view.config.id).catch(() => undefined);
        return { ...view, config: { ...view.config, model: launch?.model, effort: launch?.effort } };
      }),
    );
    return live.flatMap(({ config: session }) => {
      if (session.agent === undefined || session.harness === undefined) return [];
      const ready =
        facts === undefined
          ? []
          : rankMoveTargets({
              source: {
                agent: session.agent,
                harness: session.harness,
                ...(session.model === undefined ? {} : { model: session.model }),
                ...(session.effort === undefined ? {} : { effort: session.effort }),
              },
              facts,
              targets: config.autoMove.targets,
              minHeadroomPercent: config.autoMove.minHeadroomPercent,
            }).ready;
      return [{ sessionId: session.id, currentAgent: session.agent, candidates: ready.map(r => r.wrapper) }];
    });
  }

  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.lock.then(work, work);
    this.lock = run.catch(() => undefined);
    return await run;
  }

  /** The ledger as stored. One that cannot be read as a ledger starts over, and says so in the journal. */
  private async load(): Promise<AutoMoveMemory> {
    const parsed = parseAutoMoveMemory(await this.ports.ledger.read());
    if (parsed !== undefined) return parsed;
    this.ports.journal.record('fleet.warden_auto_move_ledger_reset', {});
    return EMPTY_AUTO_MOVE_MEMORY;
  }

  /**
   * A ferret that is no longer a candidate — its limit reset, it was moved, it finished — has no episode left:
   * whatever it was asked or held for is over, so a new limit tomorrow is told about afresh.
   */
  private settle(
    memory: AutoMoveMemory,
    subjects: readonly AutoMoveSubject[],
    keepEnded: boolean,
    loginOf: ReadonlyMap<string, string | undefined>,
    nowMs: number,
  ): AutoMoveMemory {
    const current = new Map(subjects.map(subject => [subject.id, subject]));
    let next = memory;
    for (const [id, session] of Object.entries(memory.sessions)) {
      const subject = current.get(id);
      const askedStill = session.asked !== undefined && subject !== undefined && session.asked.from === subject.agent;
      // Logins that could not be read say nothing about an ended login: what was held for one stands until they can.
      const heldStill =
        session.held !== undefined &&
        ((keepEnded && session.held.startsWith('login_ended|')) ||
          (subject !== undefined && session.held.startsWith(`${subject.trigger}|${subject.agent}|`)));
      // Only a live-confirmed departure clears this cache; Asks preserves the owner's No across stays.
      const proposedStill =
        session.proposed !== undefined &&
        (!loginOf.has(id) || loginOf.get(id) === undefined || loginOf.get(id) === session.proposed.from);
      // Its resume at that reset stands while it still sits on that same reset (a lagging read), and ends with it.
      const resumedStill =
        session.resumed !== undefined &&
        subject?.resetAt !== undefined &&
        isoFromMs(subject.resetAt) === session.resumed;
      // Its wait is over when it is no longer parked on a limit, or on a later one.
      const waitingStill =
        session.waiting !== undefined &&
        subject?.resetAt !== undefined &&
        isoFromMs(subject.resetAt) === session.waiting;
      if (
        askedStill === (session.asked !== undefined) &&
        heldStill === (session.held !== undefined) &&
        proposedStill === (session.proposed !== undefined) &&
        resumedStill === (session.resumed !== undefined) &&
        waitingStill === (session.waiting !== undefined)
      )
        continue;
      // A sweep with nothing to move is not the end of a refused try's pause: only its time is.
      const retryStill = session.retry !== undefined && nowMs < session.retry.after;
      next = withSession(next, id, entry => ({
        moves: entry.moves,
        ...(entry.stay === undefined ? {} : { stay: entry.stay }),
        ...(entry.vetoTold === undefined ? {} : { vetoTold: entry.vetoTold }),
        ...(askedStill && entry.asked !== undefined ? { asked: entry.asked } : {}),
        ...(heldStill && entry.held !== undefined ? { held: entry.held } : {}),
        ...(proposedStill && entry.proposed !== undefined ? { proposed: entry.proposed } : {}),
        ...(resumedStill && entry.resumed !== undefined ? { resumed: entry.resumed } : {}),
        ...(waitingStill && entry.waiting !== undefined ? { waiting: entry.waiting } : {}),
        ...(retryStill && entry.retry !== undefined ? { retry: entry.retry } : {}),
      }));
    }
    for (const [id, from] of loginOf) {
      if (from !== undefined) next = this.observeStay(next, id, from, nowMs);
    }
    return next;
  }

  private observeStay(memory: AutoMoveMemory, id: string, from: string, nowMs: number): AutoMoveMemory {
    const entry = sessionMemory(memory, id);
    if (entry.stay?.from === from) return memory;
    const changed = entry.stay !== undefined || (entry.proposed !== undefined && entry.proposed.from !== from);
    const { proposed, vetoTold: _told, ...rest } = entry;
    return withSession(memory, id, () => ({
      ...rest,
      stay: { from, since: isoFromMs(changed ? nowMs : 0) },
      ...(!changed && proposed !== undefined ? { proposed } : {}),
    }));
  }

  private async guarded(
    subject: AutoMoveSubject,
    config: WardenConfig,
    memory: AutoMoveMemory,
    nowMs: number,
    wave?: Wave,
  ): Promise<Considered> {
    try {
      // Moved since the fleet was read — by the other path, or by a person: this episode is over.
      if ((await this.ports.agentOf(subject.id)) !== subject.agent) return { memory, moved: false };
      const observed = this.observeStay(memory, subject.id, subject.agent, nowMs);
      const resolved = await this.resolveApproval(observed, subject.id, subject.agent);
      if (resolved === undefined)
        return this.hold(
          subject,
          observed,
          nowMs,
          'approvals_unread',
          'Not moved: the move approval could not be checked. No move or new approval is allowed until Asks can be read.',
        );
      const asked = sessionMemory(resolved, subject.id).proposed;
      if (asked?.from === subject.agent) {
        if (asked.askId === undefined)
          return this.hold(
            subject,
            resolved,
            nowMs,
            'proposal_intent',
            'Not moved: the request for a move approval is still unresolved; no approval has been confirmed raised. The Warden will retry the same request on its next check.',
          );
        const episode = vetoEpisode(subject);
        if (sessionMemory(resolved, subject.id).vetoTold === episode) return { memory: resolved, moved: false };
        const resolve = asked.rejected
          ? 'Review the rejected move approval; move the ferret yourself to change its login.'
          : 'Open the move approval to approve it, or move the ferret yourself.';
        const why = asked.rejected
          ? `of your No on ${pacificOf(instantMs(asked.rejectedAt ?? asked.at) ?? nowMs)}`
          : 'the move approval is still unanswered';
        const detail = `Automatic moves off ${subject.agent} stay off because ${why}. ${resolve} Both logins must be marked "Allow automatic moves" for future automatic moves.`;
        return {
          moved: false,
          memory: withSession(resolved, subject.id, entry => ({ ...entry, vetoTold: episode })),
          action: {
            at: isoFromMs(nowMs),
            sessionId: subject.id,
            action: 'failover',
            outcome: 'held',
            by: 'warden',
            actor: 'auto',
            fromAgent: subject.agent,
            detail,
          },
        };
      }
      const read = await readMoveLaunch(this.ports, subject, resolved, nowMs);
      const { launch } = read;
      if (launch === undefined)
        return this.hold(
          subject,
          read.memory,
          nowMs,
          'launch_unread',
          'Not moved: its current model could not be established; the Warden will check again.',
        );
      const { effort: _staleEffort, ...current } = subject;
      return await this.consider({ ...current, ...launch }, config, read.memory, nowMs, wave);
    } catch (error) {
      // A provider outage is not this ferret's failure: it waits where it is, listed once, and the next sweep tries again.
      if (error instanceof FactsUnavailableError) return await this.holdUnavailable(subject, memory, nowMs, error);
      // Nothing here may throw at the sweep or the budget tick: an unexpected failure is one failed action.
      this.ports.journal.record('fleet.warden_auto_move_failed', {
        sessionId: subject.id,
        message: failureMessage(error),
      });
      await this.listFailed(subject.id, `Not moved: ${failureMessage(error)}.`);
      return await this.holdAndLead(
        subject,
        memory,
        nowMs,
        'error',
        `Not moved: ${failureMessage(error)}.`,
        {
          kind: 'cannot_move',
          from: subject.agent,
          because: TRIGGER_WORDS[subject.trigger](subject.agent),
          why: { code: 'unexpected', reason: failureMessage(error) },
          ...resetFacts(subject, config, nowMs),
        },
        'failed',
      );
    }
  }

  private async consider(
    subject: AutoMoveSubject,
    config: WardenConfig,
    memory: AutoMoveMemory,
    nowMs: number,
    wave?: Wave,
  ): Promise<Considered> {
    const settings = config.autoMove;
    const because = TRIGGER_WORDS[subject.trigger](subject.agent);
    const endedKey =
      subject.trigger === 'login_ended' && subject.loginId !== undefined
        ? endKey(subject.id, subject.loginId, subject.signIn ?? 0)
        : undefined;
    // This sign-in's end was already dealt with (moved, or the move is being redone below): nothing twice.
    if (endedKey !== undefined && memory.ends?.[endedKey]?.phase === 'done') return { memory, moved: false };
    // A move that failed, or jobs that outlived being stopped, will not go better on the next sweep: the owner was
    // told, and this episode is theirs now.
    if (retryPending(memory, subject, nowMs)) return { memory, moved: false };
    const held = sessionMemory(memory, subject.id).held;
    if (STICKY_REASONS.some(reason => held === autoMoveHoldKey(subject, reason))) return { memory, moved: false };

    const owner = await this.holdNow(subject.id);
    if (owner !== undefined)
      return this.hold(subject, memory, nowMs, 'owner', `Not moved although ${because}: ${owner}.`);

    const moves = movesInLastHour(memory, subject.id, nowMs);
    if (moves >= settings.maxMovesPerHour)
      return await this.holdAndTell(
        subject,
        memory,
        nowMs,
        'cap',
        `Not moved although ${because}: it was already moved ${moves === 1 ? 'once' : `${moves} times`} in the last hour, the most the Warden settings allow.`,
        {
          kind: 'move_rejected',
          from: subject.agent,
          because,
          why: { code: 'cap', moves, max: settings.maxMovesPerHour },
          ...resetFacts(subject, config, nowMs),
        },
      );

    let target: FleetRuntimeView;
    let reading: string | undefined;
    let facts: PackFleetFacts;
    if (endedKey !== undefined && wave !== undefined) {
      facts = wave.facts;
      const picked = await this.chooseEnded(subject, config, memory, nowMs, wave, endedKey, because);
      if ('target' in picked) {
        target = picked.target;
        reading = noFreshReading(target, wave.facts);
      } else return picked;
    } else {
      facts = await this.ports.facts();
      const choice = chooseMoveTarget({
        source: subject,
        facts,
        targets: settings.targets,
        minHeadroomPercent: settings.minHeadroomPercent,
      });
      if (choice.kind === 'none')
        return await this.holdAndTell(
          subject,
          memory,
          nowMs,
          'no_target',
          `Not moved although ${because}: no login could take it. ${triedLine(choice.tried)} ${stayPutWords(subject, config, nowMs)}`,
          {
            kind: 'cannot_move',
            from: subject.agent,
            because,
            why: { code: 'no_login', tried: triedLine(choice.tried) },
            ...resetFacts(subject, config, nowMs),
          },
        );
      target = choice.runtime;
      reading = choice.reading;
    }

    // Every target is another login (never the one that ran out). Between two logins the owner marked allowed the Warden
    // moves it by itself, under the same checks an approved move makes; any other pair is the owner's to approve, so nothing
    // is stopped or moved now (its jobs are dealt with when they approve).
    // A ferret the owner was already asked about, and who said no (or has not answered), stays as they left it: the
    // marks never turn an open or rejected proposal into a move behind their back.
    // A target with no fresh usage reading is never moved to by itself either: it is proposed, with the reason.
    const allowed =
      proposedFrom(memory, subject) || reading !== undefined ? undefined : allowedMove(facts, subject.agent, target);
    if (allowed === undefined)
      return await this.propose(subject, config, target, memory, nowMs, because, wave, reading);
    const result = await this.carryOut(subject, config, memory, nowMs, target, because);
    if (!result.moved) return result;
    wave?.placed.set(target.wrapper, (wave.placed.get(target.wrapper) ?? 0) + 1);
    // A moved ferret's end is dealt with: it is not parked (and so not resumed) as a ferret left on its dead login.
    return endedKey === undefined
      ? result
      : { ...result, memory: withEnd(result.memory, endedKey, endRecord(subject, 'done', target.wrapper, nowMs)) };
  }

  /**
   * Asks the owner to approve moving this ferret to `target`, once per episode: the standing approval is the answer, and a
   * rejected one is never asked again automatically on that source login. The ferret stays where it is
   * meanwhile, as it does when nowhere qualifies.
   */
  private async propose(
    subject: AutoMoveSubject,
    config: WardenConfig,
    target: FleetRuntimeView,
    memory: AutoMoveMemory,
    nowMs: number,
    because: string,
    wave?: Wave,
    reading?: string,
  ): Promise<Considered> {
    // Asked already for this ferret on this login, by whichever trigger saw it first: one approval, not two.
    if (proposedFrom(memory, subject)) return { memory, moved: false };
    const proposal: MoveProposal = {
      sessionId: subject.id,
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
      episode: proposalEpisode(memory, subject.id, episodeOf(subject, nowMs)),
    };
    const pending = withSession(memory, subject.id, entry => ({
      ...entry,
      proposed: this.proposalIntent(proposal, nowMs, because, reading),
    }));
    await this.ports.ledger.write(pending);
    const outcome = await this.ports
      .propose(proposal, because, reading)
      .catch(error => ({ refused: failureMessage(error) }));
    if (outcome !== 'raised') {
      const detail = `Not moved although ${because}: it could not be proposed to you: ${outcome.refused}.`;
      await this.listFailed(subject.id, detail);
      return await this.holdAndLead(
        subject,
        pending,
        nowMs,
        'proposal_raise_failed',
        detail,
        {
          kind: 'move_rejected',
          from: subject.agent,
          to: target.wrapper,
          because,
          why: { code: 'proposal_refused', reason: outcome.refused },
          ...resetFacts(subject, config, nowMs),
        },
        'failed',
      );
    }
    await this.ports.proposed?.(subject.id).catch(() => undefined);
    // The next ferret of the wave is spread as if this one had gone: proposals do not all pile onto the same login.
    wave?.placed.set(target.wrapper, (wave.placed.get(target.wrapper) ?? 0) + 1);
    this.ports.journal.record('fleet.warden_move_proposed', {
      sessionId: subject.id,
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
    });
    // The lead learns why the ferret was not moved: the owner holds the approval, so it is the lead alone who is told.
    await this.toLead(
      subject.id,
      `${subject.agent}->${target.wrapper}:${proposal.episode}`,
      {
        kind: 'move_rejected',
        from: subject.agent,
        to: target.wrapper,
        because,
        why: reading === undefined ? { code: 'not_allowed' } : { code: 'no_fresh_reading', reading },
        ...resetFacts(subject, config, nowMs),
      },
      false,
      proposalKey(proposal),
    );
    const told = this.hold(subject, memory, nowMs, 'proposed', proposedLine(proposal, because, reading));
    const remembered = withSession(told.memory, subject.id, entry => ({
      ...entry,
      proposed: sessionMemory(pending, subject.id).proposed,
    }));
    return { ...told, memory: (await this.resolveApproval(remembered, subject.id, subject.agent)) ?? remembered };
  }

  private proposalIntent(
    proposal: MoveProposal,
    nowMs: number,
    because: string,
    reading?: string,
  ): NonNullable<AutoMoveSessionMemory['proposed']> {
    const raiseKey = proposalKey(proposal);
    if (raiseKey === undefined) throw new Error('its login names cannot be written into an approval');
    return {
      at: isoFromMs(nowMs),
      from: proposal.from,
      trigger: proposal.trigger,
      raiseKey,
      because,
      ...(reading === undefined ? {} : { reading }),
    };
  }

  /** Read exact identity and original time. Unknown never grants a move, even when both logins are marked. */
  private async resolveApproval(
    memory: AutoMoveMemory,
    sessionId: string,
    from: string,
  ): Promise<AutoMoveMemory | undefined> {
    try {
      const entry = sessionMemory(memory, sessionId);
      // Scan every stay: a delayed snapshot must never scope away an owner No.
      if (entry.proposed?.askId !== undefined) await this.ports.approvals(sessionId, from, 0, entry.proposed.askId);
      let seen = await this.ports.approvals(sessionId, from, 0);
      let reconciled = false;
      if ((seen.open > 0 || seen.rejected) && seen.approval === undefined)
        throw new Error('the approval identity is unknown');
      if (!seen.rejected && entry.proposed?.rejected === true)
        throw new Error('the recorded owner No could not be resolved to an approval');
      if (
        seen.approval === undefined &&
        entry.proposed?.askId === undefined &&
        entry.proposed?.raiseKey !== undefined
      ) {
        const proposal = proposalOfKey(entry.proposed.raiseKey);
        if (proposal === undefined || proposal.sessionId !== sessionId || proposal.from !== from)
          throw new Error('the pending approval key has a different identity');
        // Replaying the SAME raise is idempotent, including a crash before Asks committed it.
        const outcome = await this.ports
          .propose(proposal, entry.proposed.because ?? 'the ferret needs another login', entry.proposed.reading)
          .catch(error => ({ refused: failureMessage(error) }));
        if (outcome === 'raised') {
          seen = await this.ports.approvals(sessionId, from, 0);
          reconciled = true;
        }
      }
      if ((seen.open > 0 || seen.rejected) && seen.approval === undefined)
        throw new Error('the approval identity is unknown');
      if (seen.approval !== undefined)
        return withSession(memory, sessionId, current => ({ ...current, proposed: seen.approval }));
      // An exact pending raise is replayed until reconciled. A legacy placeholder with no replay key
      // and no matching Asks row is definitely uncommitted; a resolved non-owner Clear is no veto.
      if (
        entry.proposed !== undefined &&
        (entry.proposed.askId !== undefined || entry.proposed.raiseKey === undefined || reconciled)
      )
        return withSession(memory, sessionId, current => {
          const { proposed: _gone, ...rest } = current;
          // Older versions used the sticky move-failed marker for a raise that never committed.
          if (entry.proposed?.askId === undefined && current.held === `${entry.proposed?.trigger}|${from}|failed`) {
            const { held: _raiseFailure, ...cleared } = rest;
            return cleared;
          }
          return rest;
        });
      return memory;
    } catch (error) {
      this.ports.journal.record('fleet.warden_move_approvals_unread', { sessionId, reason: failureMessage(error) });
      return undefined;
    }
  }

  /**
   * The owner approved a proposal: make the move now, under the same lock and the same safety checks as any move (an input
   * card open on the ferret, background jobs, the move's own preflight), and only if it is still on the login it was
   * proposed from and the target is still ready. Every refusal is the sentence the owner reads; the approval then stays open.
   */
  async approve(
    proposal: MoveProposal,
    config: WardenConfig,
    nowMs: number,
    askId: string,
  ): Promise<'moved' | { readonly refused: string }> {
    let failure: LeadCause | undefined;
    const result = await this.exclusive<'moved' | { readonly refused: string }>(async () => {
      try {
        if (!askId) return { refused: 'the answering approval identity is missing, so it was not moved' };
        const current = await this.ports.agentOf(proposal.sessionId);
        if (current === undefined) return { refused: 'that ferret is gone, so it was not moved' };
        if (current !== proposal.from) return { refused: `it is no longer on ${proposal.from}, so it was not moved` };
        const blocked = await this.holdNow(proposal.sessionId);
        if (blocked !== undefined) return { refused: `not moved: ${blocked}` };
        const facts = await this.ports.facts();
        const own = facts.runtimes.find(runtime => runtimeNamed(runtime, proposal.from));
        if (own === undefined) return { refused: `${proposal.from} is not a login on this machine any more` };
        const trigger = proposal.trigger === 'verdict' ? undefined : proposal.trigger;
        const launch = await this.ports.launchOf(proposal.sessionId);
        // The owner named this login by approving it: the same readiness rules hold, the owner's target list does not.
        const ranked = rankMoveTargets({
          source: { agent: proposal.from, harness: own.harness, ...launch },
          facts,
          targets: [proposal.to],
          minHeadroomPercent: config.autoMove.minHeadroomPercent,
          ...(trigger === undefined ? {} : { trigger }),
        });
        const target = ranked.ready.find(runtime => runtime.wrapper === proposal.to);
        if (target === undefined) return { refused: `${proposal.to} cannot take it now. ${triedLine(ranked.tried)}` };
        const subject: AutoMoveSubject = {
          id: proposal.sessionId,
          agent: proposal.from,
          harness: own.harness,
          ...launch,
          mode: 'auto',
          trigger: trigger ?? 'rate_limited',
        };
        const memory = this.observeStay(await this.load(), proposal.sessionId, current, nowMs);
        const result = await this.carryOut(
          subject,
          config,
          memory,
          nowMs,
          target,
          await this.proposalBecause(proposal),
          askId,
          true,
        );
        failure = result.failure;
        if (!sameMemory(result.memory, memory))
          await this.ports.ledger.write(result.memory, result.action === undefined ? [] : [result.action]);
        return result.moved ? 'moved' : { refused: result.refused ?? result.action?.detail ?? 'it was not moved' };
      } catch (error) {
        return { refused: `not moved: ${failureMessage(error)}` };
      }
    });
    // The owner reads the refusal where they approved it; the lead is told it too, so it knows the move did not happen.
    if (result !== 'moved')
      await this.toLead(
        proposal.sessionId,
        `${proposal.from}->${proposal.to}:${proposal.episode}:approve`,
        failure ?? {
          kind: 'move_rejected',
          from: proposal.from,
          to: proposal.to,
          because: await this.proposalBecause(proposal),
          why: { code: 'refused', reason: result.refused },
        },
      );
    return result;
  }

  /** The owner said No to this proposal: the lead hears it, so it does not wait for a move that will not come. */
  async declined(proposal: MoveProposal): Promise<boolean> {
    const recorded = await this.toLead(
      proposal.sessionId,
      `${proposal.from}->${proposal.to}:${proposal.episode}:declined`,
      {
        kind: 'move_rejected',
        from: proposal.from,
        to: proposal.to,
        because: await this.proposalBecause(proposal),
        why: { code: 'owner_declined' },
      },
      false,
      undefined,
      proposalKey(proposal),
    );
    return recorded !== 'unsent';
  }

  /**
   * Why the move was proposed, in the words it was raised with. A verdict-trigger proposal remembers its own words (a revive's
   * "it died 3 times in a row on X"), so an approval or a decline says the same thing and not "investigation".
   */
  private async proposalBecause(proposal: MoveProposal): Promise<string> {
    if (proposal.trigger !== 'verdict') return TRIGGER_WORDS[proposal.trigger](proposal.from);
    const memory = await this.load().catch(() => EMPTY_AUTO_MOVE_MEMORY);
    const kept = sessionMemory(memory, proposal.sessionId).proposed;
    return kept?.raiseKey === proposalKey(proposal) && kept?.because !== undefined
      ? kept.because
      : verdictWords(proposal.from);
  }

  /** Tell the ferret's lead (`lead-teller.ts`). A telling that fails never stops a move. `ownerFallback`: no lead, the owner's list. */
  private async toLead(
    sessionId: string,
    causeKey: string,
    cause: LeadCause,
    ownerFallback = false,
    ownerItem?: string,
    supersedesOwnerItem?: string,
  ): Promise<import('./lead-teller.ts').LeadOutcome | undefined> {
    return await this.ports.lead?.({
      sessionId,
      causeKey:
        causeKey +
        ':' +
        JSON.stringify(cause.kind === 'died' ? cause.outcome : cause.kind === 'unanswered' ? cause.stopped : cause.why),
      cause,
      ...(ownerItem === undefined ? {} : { ownerItem }),
      ...(supersedesOwnerItem === undefined ? {} : { supersedesOwnerItem }),
      ...(ownerFallback ? {} : { ownerFallback: false }),
    });
  }

  /** The one live authorization gate, inside the mover lock, immediately before every move. */
  private async finalGate(
    subject: AutoMoveSubject,
    to: string,
    config: WardenConfig,
    memory: AutoMoveMemory,
    askId?: string,
  ): Promise<
    | { readonly kind: 'hold'; readonly why: string }
    | { readonly kind: 'propose'; readonly target: FleetRuntimeView; readonly reading?: string }
    | {
        readonly kind: 'move';
        readonly target: FleetRuntimeView;
        readonly keep: MoveKeep;
        readonly allowed?: AllowedMove;
      }
  > {
    const facts = await this.ports.facts();
    const seen = await this.ports.approvals(subject.id, subject.agent, 0);
    const cached = sessionMemory(memory, subject.id).proposed;
    if (cached?.from === subject.agent && cached.rejected && !seen.rejected)
      return { kind: 'hold', why: 'the recorded owner No could not be checked, so this approval cannot move it.' };
    if ((seen.open > 0 || seen.rejected) && seen.approval === undefined)
      return { kind: 'hold', why: 'the move approval identity could not be checked.' };
    if (askId === undefined) {
      if (seen.open > 0 || seen.rejected)
        return {
          kind: 'hold',
          why: seen.rejected
            ? 'your No prevents an automatic move off this login.'
            : 'the move approval is still unanswered.',
        };
    } else {
      const exact = await this.ports.approvals(subject.id, subject.agent, 0, askId);
      const approval = exact.approval;
      const since = instantMs(sessionMemory(memory, subject.id).stay?.since) ?? 0;
      if (
        approval?.askId !== askId ||
        exact.open !== 1 ||
        approval.from !== subject.agent ||
        (instantMs(approval.at) ?? -1) < since
      )
        return {
          kind: 'hold',
          why: 'that approval does not belong to the current stay on this login; it remains open.',
        };
      if (
        seen.rejected &&
        (instantMs(seen.approval?.rejectedAt ?? seen.approval?.at) ?? Infinity) >= (instantMs(approval.at) ?? 0)
      )
        return { kind: 'hold', why: 'a later owner No prevents this move; the approval remains open.' };
    }
    // The live model and effort, read inside this gate: unknown, or not the one this move was weighed for, is no move.
    const keep = await this.ports.launchOf(subject.id);
    if (keep === undefined)
      return {
        kind: 'hold',
        why: 'the model it runs on could not be established, so no login can be shown to offer it.',
      };
    if (
      (subject.model !== undefined && subject.model !== keep.model) ||
      (subject.effort !== undefined && subject.effort !== keep.effort)
    )
      return {
        kind: 'hold',
        why: 'its model or effort changed since this move was weighed; the Warden will check again.',
      };
    const ranked = rankMoveTargets({
      source: { ...subject, ...keep },
      facts,
      targets: [to],
      minHeadroomPercent: config.autoMove.minHeadroomPercent,
      trigger: subject.trigger,
    });
    const target = ranked.ready.find(candidate => candidate.wrapper === to);
    if (target === undefined) return { kind: 'hold', why: to + ' cannot take it now. ' + triedLine(ranked.tried) };
    const blocked = await this.holdNow(subject.id);
    if (blocked !== undefined) return { kind: 'hold', why: blocked };
    // The move port also compares this source under Ferrets' serial lock: a manual move after this read must fail.
    if ((await this.ports.agentOf(subject.id)) !== subject.agent)
      return { kind: 'hold', why: 'it is no longer on the validated source login.' };
    const allowed = allowedMove(facts, subject.agent, target);
    const reading = noFreshReading(target, facts);
    if (askId === undefined && (allowed === undefined || reading !== undefined))
      return { kind: 'propose', target, ...(reading === undefined ? {} : { reading }) };
    return { kind: 'move', target, keep, ...(askId !== undefined || allowed === undefined ? {} : { allowed }) };
  }

  /**
   * The part of an APPROVED move (or one between two logins the owner marked allowed) that touches the ferret: its background jobs, the last look at the owner's hold, the move,
   * the ledger. A job the Warden may not stop is the reason the move is refused: the owner reads it in the answer.
   */
  private async carryOut(
    subject: AutoMoveSubject,
    config: WardenConfig,
    memory: AutoMoveMemory,
    nowMs: number,
    target: FleetRuntimeView,
    because: string,
    askId?: string,
    approved = false,
  ): Promise<Considered> {
    if (retryPending(memory, subject, nowMs))
      return { memory, moved: false, refused: 'The move will be checked again after the normal sweep pause.' };
    // The approval path owns its one report. Carry structured refusals back instead of sending a second one here.
    const heldCause = async (reason: string, detail: string, cause: LeadCause, owner: boolean): Promise<Considered> => {
      if (!approved)
        return owner
          ? await this.holdAndTell(subject, memory, nowMs, reason, detail, cause)
          : await this.holdAndLead(subject, memory, nowMs, reason, detail, cause);
      const held = this.hold(subject, memory, nowMs, reason, detail);
      if (owner && held.action !== undefined && subject.trigger !== 'login_ended')
        await this.tell(subject, subject.id + ' could not be moved', detail);
      return { ...held, failure: cause };
    };
    const jobs = await this.ports.blockingJobs(subject.id);
    let stopped: readonly AgentJob[] = [];
    if (jobs.length > 0) {
      if (!config.autoMove.forceStopBackground)
        return await heldCause(
          'jobs',
          `Not moved although ${because}: its background jobs are still running (${jobList(jobs)}), and the Warden may not stop them.`,
          {
            kind: 'move_rejected',
            from: subject.agent,
            to: target.wrapper,
            because,
            why: { code: 'jobs', jobs: jobList(jobs) },
            ...resetFacts(subject, config, nowMs),
          },
          false,
        );
      // The facts and jobs reads awaited: nothing is stopped under a card opened since the hold was read.
      const late = await this.holdNow(subject.id);
      if (late !== undefined)
        return this.hold(subject, memory, nowMs, 'owner', `Not moved although ${because}: ${late}.`);
      const result = await this.ports.stopJobs(subject.id);
      stopped = result.stopped;
      await this.ports.emit(subject.id, 'warden.auto_move_stopped_jobs', {
        stopped: jobFacts(result.stopped),
        survivors: jobFacts(result.survivors),
      });
      this.ports.journal.record('fleet.warden_auto_move_stopped_jobs', {
        sessionId: subject.id,
        stopped: result.stopped.map(job => job.pid),
        survivors: result.survivors.map(job => job.pid),
      });
      if (result.survivors.length > 0)
        return await heldCause(
          'survivors',
          `Not moved although ${because}: these background jobs were still running after the Warden stopped them: ${jobList(result.survivors)}.`,
          {
            kind: 'move_rejected',
            from: subject.agent,
            to: target.wrapper,
            because,
            why: { code: 'survivors', jobs: jobList(result.survivors) },
            ...resetFacts(subject, config, nowMs),
          },
          true,
        );
    }

    // Everything above awaited (facts, jobs, stopping them): read the hold once more, immediately before the move.
    const late = await this.holdNow(subject.id);
    if (late !== undefined)
      return this.hold(subject, memory, nowMs, 'owner', `Not moved although ${because}: ${late}.`);
    const gate = await this.finalGate(subject, target.wrapper, config, memory, askId).catch(error => ({
      kind: 'hold' as const,
      why: `the live move checks could not be read (${failureMessage(error)}). The Warden will check again.`,
    }));
    if (gate.kind === 'hold') {
      const detail = `Not moved: ${gate.why}`;
      // The approval path owns its one report (it carries `refused` back); a scheduled move tells the lead here.
      if (approved) return this.hold(subject, memory, nowMs, 'move_gate', detail);
      return await this.holdAndLead(subject, memory, nowMs, 'move_gate', detail, {
        kind: 'move_rejected',
        from: subject.agent,
        to: target.wrapper,
        because,
        why: { code: 'refused', reason: gate.why },
        ...resetFacts(subject, config, nowMs),
      });
    }
    target = gate.target;
    if (gate.kind === 'propose')
      return await this.propose(subject, config, target, memory, nowMs, because, undefined, gate.reading);
    const allowed = gate.allowed;

    const note = moveNote(subject.agent, target.wrapper, because, stopped);
    const base = {
      at: isoFromMs(nowMs),
      sessionId: subject.id,
      action: 'failover' as const,
      by: 'warden' as const,
      actor: 'auto' as const,
      agent: target.wrapper,
      fromAgent: subject.agent,
    };
    try {
      // NEVER FORCED, force-stop or not. Stopping its jobs is all the owner allowed; the move's own safety
      // check then reads the pane afresh, and anything else in the way — work it cannot see, a blocker that is not
      // one of the ferret's jobs, a job that came back — still keeps the ferret where it is.
      await this.ports.move(subject.id, { agent: target.wrapper, from: subject.agent, note, keep: gate.keep });
    } catch (error) {
      const retry = retryableMoveRefusal(error);
      const next = retry
        ? retryLater(memory, subject, nowMs, config)
        : withSession(memory, subject.id, entry => ({ ...entry, held: autoMoveHoldKey(subject, 'failed') }));
      const detail = `Tried to move it from ${subject.agent} to ${target.wrapper} because ${because}, and the move did not take: ${failureMessage(error)}.`;
      await this.tell(subject, `Moving ${subject.id} failed`, detail);
      await this.listFailed(subject.id, detail);
      const failure: LeadCause = {
        kind: 'cannot_move',
        from: subject.agent,
        because,
        why: { code: 'move_refused', to: target.wrapper, reason: failureMessage(error) },
        ...resetFacts(subject, config, nowMs),
      };
      if (!approved)
        await this.toLead(
          subject.id,
          `${autoMoveHoldKey(subject, 'failed')}>${target.wrapper}:${episodeOf(subject, nowMs)}`,
          failure,
        );
      return { memory: next, action: { ...base, outcome: 'failed', detail }, moved: false, failure };
    }
    const detail =
      `Moved it from ${subject.agent} to ${target.wrapper} because ${because}.` +
      (stopped.length === 0 ? '' : ` Stopped its background jobs first: ${jobList(stopped)}.`) +
      (allowed === undefined ? '' : ` Logins ${allowed.from} and ${allowed.to} are both allowed for automatic moves.`);
    const logins = allowed === undefined ? {} : { fromLogin: allowed.from, toLogin: allowed.to, bothAllowed: true };
    await this.ports.emit(subject.id, 'warden.auto_moved', {
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
      ...logins,
      ...(stopped.length === 0 ? {} : { stopped: jobFacts(stopped) }),
    });
    this.ports.journal.record('fleet.warden_auto_moved', {
      sessionId: subject.id,
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
      ...logins,
    });
    const counted = withSession(recordMove(memory, subject.id, nowMs), subject.id, entry => ({
      ...entry,
      stay: sessionMemory(memory, subject.id).stay,
    }));
    const moved = this.observeStay(counted, subject.id, target.wrapper, nowMs);
    return { memory: moved, action: { ...base, outcome: 'done', detail }, moved: true };
  }

  /**
   * The login a ferret on an ENDED login goes to: every login of its harness and provider that is ready and not
   * about to end (and the refusals every move has), the one a crashed `intent` named when it still
   * qualifies, else the one the spread gives it. None: the ferret is PARKED where it is — no login to
   * take it — and the action is recorded once (the owner's one item per login is Logins').
   */
  private async chooseEnded(
    subject: AutoMoveSubject,
    config: WardenConfig,
    memory: AutoMoveMemory,
    nowMs: number,
    wave: Wave,
    key: string,
    because: string,
  ): Promise<Considered | { readonly target: FleetRuntimeView }> {
    const settings = config.autoMove;
    const choice = rankMoveTargets({
      source: subject,
      facts: wave.facts,
      targets: settings.targets,
      minHeadroomPercent: settings.minHeadroomPercent,
      trigger: 'login_ended',
    });
    const recorded = memory.ends?.[key];
    const redo =
      recorded?.phase === 'intent' ? choice.ready.find(runtime => runtime.wrapper === recorded.to) : undefined;
    const target = redo ?? pickSpread(choice.ready, wave.facts, wave.placed);
    if (target !== undefined) return { target };
    // Nowhere to go: left where it is, and found again when its login is signed in again (`restoreParked`).
    // Parked once: its first instant stands, so a standing wait never rewrites the ledger every sweep.
    const parked =
      recorded?.phase === 'parked' ? memory : withEnd(memory, key, endRecord(subject, 'parked', undefined, nowMs));
    const ownOnly = choice.tried.length === 1 && choice.tried[0]?.runtime === subject.agent;
    const words = ownOnly ? `${choice.tried[0]?.why}.` : `no login could take it. ${triedLine(choice.tried)}`;
    // Recorded once under Recent actions, and NOT told to the owner here: one login ending is one item for the whole login
    // ("claude-4 needs signing in again — 5 moved, 2 waiting"), which Logins' notices raise, never one notice per ferret.
    return await this.holdAndLead(
      subject,
      parked,
      nowMs,
      ownOnly ? 'not_moved' : 'no_target',
      `Not moved although ${because}: ${words} It stays where it is and carries on by itself once ${subject.agent} is signed in again.`,
      {
        kind: 'cannot_move',
        from: subject.agent,
        because,
        why: {
          code: 'parked',
          words,
          ...(subject.loginId === undefined ? {} : { login: subject.loginId }),
          ...(subject.mode === 'auto' && config.mayActAlone.resume ? { resumesItself: true } : {}),
        },
      },
    );
  }

  /**
   * Logins or Runtimes cannot answer, so no login can be chosen: no move on unknown facts. Unlike an error this is a
   * RETRYABLE hold (not in {@link STICKY_REASONS}): the ferret is listed once, the key is remembered in the ledger (so
   * a restart does not list it again), and the sweep after the provider is back moves it.
   */
  private async holdUnavailable(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    error: FactsUnavailableError,
  ): Promise<Considered> {
    const because = TRIGGER_WORDS[subject.trigger](subject.agent);
    const detail = `Not moved although ${because}: ${error.message}. It stays where it is, and the Warden tries again on the next sweep.`;
    const held = this.hold(subject, memory, nowMs, 'unavailable', detail);
    if (held.action !== undefined) {
      this.ports.journal.record('fleet.warden_auto_move_unavailable', {
        sessionId: subject.id,
        message: error.message,
      });
      await this.listFailed(subject.id, detail);
    }
    return held;
  }

  /** Record a reason the ferret was not moved, once per episode. */
  private hold(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    reason: string,
    detail: string,
    outcome: 'held' | 'failed' = 'held',
  ): Considered {
    const key = autoMoveHoldKey(subject, reason);
    const session = sessionMemory(memory, subject.id);
    if (session.held === key) return { memory, moved: false, refused: detail };
    return {
      memory: withSession(memory, subject.id, entry => ({ ...entry, held: key })),
      refused: detail,
      action: {
        at: isoFromMs(nowMs),
        sessionId: subject.id,
        action: 'failover',
        outcome,
        by: 'warden',
        actor: 'auto',
        fromAgent: subject.agent,
        detail,
      },
      moved: false,
    };
  }

  /** Record it once, and tell the owner the first time: this is a reason only they can clear. The lead hears it too. */
  private async holdAndTell(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    reason: string,
    detail: string,
    cause: LeadCause,
  ): Promise<Considered> {
    const held = await this.holdAndLead(subject, memory, nowMs, reason, detail, cause);
    // A login's end is ONE item for the whole login (Logins' notices), never one notice per ferret.
    if (held.action !== undefined && subject.trigger !== 'login_ended')
      await this.tell(subject, `${subject.id} could not be moved`, detail);
    return held;
  }

  /**
   * Record it once ({@link hold}), and tell the lead the first time (same key, so once per episode). The owner is told by the
   * caller where it has an item of their own for it; the lead's telling reaches the owner's list only when nobody leads the ferret
   * and the owner has no such item.
   */
  private async holdAndLead(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    reason: string,
    detail: string,
    cause: LeadCause,
    outcome: 'held' | 'failed' = 'held',
  ): Promise<Considered> {
    const held = this.hold(subject, memory, nowMs, reason, detail, outcome);
    // Derive the outbox independently of action dedupe: a failed first report write cannot lose a sticky hold.
    await this.toLead(subject.id, autoMoveHoldKey(subject, reason) + ':' + episodeOf(subject, nowMs), cause);
    return held;
  }

  private async tell(subject: AutoMoveSubject, title: string, detail: string): Promise<void> {
    const safeDetail = this.ports.mask === undefined ? detail : await this.ports.mask(detail).catch(() => undefined);
    if (safeDetail === undefined) return;
    await this.ports.notifyOwner({
      sessionId: subject.id,
      trigger: subject.trigger,
      title,
      ...fitOwnerNotice({
        subject: safeDetail,
        // Only a quota trigger is told per ferret: a `login_ended` ferret is parked and listed (P5), never told here.
        why:
          'The Warden moves a ferret whose login hit a limit to another login, as warden.yaml (autoMove) allows. ' +
          `Move it yourself with: fy move ${subject.id} -a <runtime>.`,
      }),
    });
  }
}

function endRecord(
  subject: AutoMoveSubject,
  phase: LoginEndRecord['phase'],
  to: string | undefined,
  nowMs: number,
): LoginEndRecord {
  return {
    ferret: subject.id,
    login: subject.loginId ?? '',
    signIn: subject.signIn ?? 0,
    agent: subject.agent,
    phase,
    ...(to === undefined ? {} : { to }),
    at: isoFromMs(nowMs),
  };
}

/** The opening of the turn a moved ferret is handed: where it is now, why, and what was stopped. */
export function moveNote(from: string, to: string, because: string, stopped: readonly AgentJob[]): string {
  const jobs =
    stopped.length === 0
      ? ''
      : ` To move you, it stopped these background jobs you had started: ${commandList(stopped)}. Start again any you still need.`;
  return `Ferretry's Warden moved you from ${from} to ${to} because ${because}.${jobs}`;
}

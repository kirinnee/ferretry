/**
 * Moving a ferret that hit a limit — the loop that turns `auto-move.ts`'s rules into moves.
 *
 * WHY THIS IS NOT A VERDICT. Like auto-revive, a move here carries out no judgement of an LLM or of Jev: it is a
 * rule about a recorded fact — the ferret's login is out of quota, or past its hard budget — and the owner's
 * explicit `autoMove` setting. So it spends nothing, and it is listed under Recent actions as `auto`.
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
 * WHERE NOTHING QUALIFIES the ferret waits where it is and is resumed by rule once its limit has reset
 * ({@link WardenAutoMoveService.run}; once per reset, only where `mayActAlone.resume` allows, never under something of the
 * owner's), with Jev and triage off. The owner is told once, with the reset time in Pacific.
 *
 * Each reason a ferret is not moved is recorded ONCE per episode (the same trigger, login and reason), and the
 * owner is told once, so a standing refusal never refills Recent actions every sweep.
 */

import type { WardenAction, WardenAutoMoveTrigger, WardenConfig } from './protocol.ts';
import type { AgentJob } from './foreign.ts';
import type { PackFleetFacts } from './foreign.ts';
import {
  type AutoMoveMemory,
  type AutoMoveSubject,
  askExpired,
  autoMoveHoldKey,
  chooseFailoverTarget,
  chooseMoveTarget,
  EMPTY_AUTO_MOVE_MEMORY,
  movesInLastHour,
  moveTriggers,
  parseAutoMoveMemory,
  pruneAutoMoveMemory,
  rankMoveTargets,
  rateLimitedSubjects,
  recordMove,
  sessionMemory,
  triedLine,
  withSession,
} from './auto-move.ts';
import type { WardenMoveCandidates } from './prompt.ts';
import { FactsUnavailableError } from './facts-unavailable.ts';
import { fitOwnerNotice } from './owner-notice.ts';
import { isoFromMs, pacificOf } from './time.ts';
import type { WardenSessionView } from './types.ts';

/** What stopping a ferret's own jobs did: what was stopped, and what is somehow still running. */
export interface StoppedAgentJobs {
  readonly stopped: readonly AgentJob[];
  readonly survivors: readonly AgentJob[];
}

interface WardenAutoMoveNotice {
  readonly sessionId: string;
  readonly title: string;
  readonly subject: string;
  readonly why: string;
}

export interface WardenAutoMovePorts {
  /** The fleet's facts as `fy recommend` reads them. Throws when they cannot be read: no login is chosen blind. */
  facts(): Promise<PackFleetFacts>;
  /**
   * Why the ferret must not be moved right now — an input card open, a secret it holds, a surface it handed to
   * the owner, a prompt waiting on them — or `undefined`. Total: a check that cannot be made is a reason.
   */
  ownerHold(sessionId: string): Promise<string | undefined>;
  /** The ferret's own background jobs that keep the move's safety check from passing. Throws when it cannot look. */
  blockingJobs(sessionId: string): Promise<readonly AgentJob[]>;
  /** Ask the ferret to stop them, with `fy move`'s own message. */
  askToStopJobs(sessionId: string): Promise<void>;
  /** Stop the ferret's own jobs under its own pane, and nothing else. */
  stopJobs(sessionId: string): Promise<StoppedAgentJobs>;
  /** Move the ferret — same session — to `agent`. `note` opens the turn it is handed. Throws when it did not move. */
  move(sessionId: string, request: { readonly agent: string; readonly note: string }): Promise<void>;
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
   * Who has been moved, when, and what each was asked or held for (`auto-move.ts`). The mover owns it: every
   * read and write happens inside its one lock, so two paths can never both pass the hourly cap.
   */
  readonly ledger: { read(): Promise<unknown>; write(memory: AutoMoveMemory): Promise<void> };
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

interface Considered {
  readonly memory: AutoMoveMemory;
  readonly action?: WardenAction;
  readonly moved: boolean;
}

/** Reasons that end an episode: nothing is tried again until the ferret is on another login or off its limit. */
const STICKY_REASONS = ['failed', 'survivors', 'error'] as const;

/** Whether the run may wait for the ferret: a sweep can come back; a budget stop cannot. */
type Pace = 'sweep' | 'now';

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

  constructor(private readonly ports: WardenAutoMovePorts) {}

  /** One sweep's moves: every ferret sitting on a usage limit, when that is a trigger. */
  async run(input: WardenAutoMoveInput): Promise<WardenAutoMoveResult> {
    const { fleet, config, nowMs } = input;
    const subjects = rateLimitedSubjects(fleet, config);
    const live = new Set(fleet.map(view => view.config.id));
    const result = await this.exclusive(async () => {
      const read = await this.load();
      let memory = pruneAutoMoveMemory(this.settle(read, subjects), live, nowMs);
      if (!sameMemory(memory, read)) await this.ports.ledger.write(memory);
      const actions: WardenAction[] = [];
      const moved = new Set<string>();
      const resumed = new Set<string>();
      for (const subject of subjects) {
        const result = await this.guarded(subject, config, memory, nowMs, 'sweep');
        // Written after each ferret, not at the end: a daemon that dies mid-run has already counted the moves made.
        if (!sameMemory(result.memory, memory)) await this.ports.ledger.write(result.memory);
        memory = result.memory;
        if (result.action !== undefined) actions.push(result.action);
        if (result.moved) {
          moved.add(subject.id);
          continue;
        }
        // Nowhere to go (or held): the ferret waits where it is, and carries on by itself once its limit has reset.
        const wake = await this.resumeAtReset(subject, config, memory, nowMs);
        if (!sameMemory(wake.memory, memory)) await this.ports.ledger.write(wake.memory);
        memory = wake.memory;
        if (wake.action !== undefined) actions.push(wake.action);
        if (wake.resumed) resumed.add(subject.id);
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
    return await this.exclusive(async () => {
      if ((await this.ports.agentOf(subject.id)) !== subject.agent) return { away: true };
      const memory = await this.load();
      const result = await this.guarded(subject, config, memory, nowMs, 'now');
      if (!sameMemory(result.memory, memory)) await this.ports.ledger.write(result.memory);
      return { ...(result.action === undefined ? {} : { action: result.action }), away: result.moved };
    });
  }

  /**
   * The login an LLM verdict's `MOVE (agent)` really moves a ferret to: the one it named when the rules allow
   * it, else the best login they do allow. Throws, with every reason, when there is none — a verdict is never
   * carried out onto a login nobody checked.
   */
  async failoverTarget(
    source: { readonly agent: string; readonly harness: AutoMoveSubject['harness'] },
    named: string,
    config: WardenConfig,
  ): Promise<{ readonly agent: string; readonly note?: string }> {
    const choice = chooseFailoverTarget({
      source,
      named,
      facts: await this.ports.facts(),
      targets: config.autoMove.targets,
      minHeadroomPercent: config.autoMove.minHeadroomPercent,
    });
    if (choice.kind === 'none') throw new Error(`no login could take it. ${triedLine(choice.tried)}`);
    const refused = 'refusedNamed' in choice ? choice.refusedNamed : undefined;
    return {
      agent: choice.runtime.wrapper,
      ...(refused === undefined
        ? {}
        : { note: `${named} was turned down (${refused.why}), so it went to ${choice.runtime.name} instead.` }),
    };
  }

  /**
   * An investigation's `MOVE (agent)`, carried out under the SAME guard as a scheduled move: the one lock, a
   * fail-closed owner-hold read, the hourly cap and the ledger. `execute` is the act itself (the sweep's failover
   * remedy); it runs only after the target is chosen and the hold is read AGAIN, so a card opened while the facts
   * were read still stops it. Throws, with the reason, when the ferret is not moved — the verdict is then a failed
   * act. Whether a verdict may act alone at all (`mayActAlone.failover`) is the caller's, and unchanged.
   */
  async failover(
    request: {
      readonly sessionId: string;
      readonly source: { readonly agent: string; readonly harness: AutoMoveSubject['harness'] };
      readonly named: string;
    },
    config: WardenConfig,
    nowMs: number,
    execute: (target: { readonly agent: string; readonly note?: string }) => Promise<void>,
  ): Promise<{ readonly agent: string; readonly note?: string }> {
    const { sessionId, source, named } = request;
    return await this.exclusive(async () => {
      // Moved since the verdict was read — by a sweep, a budget stop or a person: there is nothing left to move.
      if ((await this.ports.agentOf(sessionId)) !== source.agent)
        throw new Error('it is no longer on the login the verdict was about, so it was not moved');
      const blocked = await this.holdNow(sessionId);
      if (blocked !== undefined) throw new Error(`not moved: ${blocked}`);
      const memory = await this.load();
      const moves = movesInLastHour(memory, sessionId, nowMs);
      if (moves >= config.autoMove.maxMovesPerHour)
        throw new Error(
          `not moved: it was already moved ${moves === 1 ? 'once' : `${moves} times`} in the last hour, the most the Warden settings allow`,
        );
      const target = await this.failoverTarget(source, named, config);
      // The facts read above awaited: read the hold once more, immediately before the move.
      const late = await this.holdNow(sessionId);
      if (late !== undefined) throw new Error(`not moved: ${late}`);
      await execute(target);
      await this.ports.ledger.write(recordMove(memory, sessionId, nowMs));
      this.ports.journal.record('fleet.warden_auto_moved', {
        sessionId,
        from: source.agent,
        to: target.agent,
        trigger: 'verdict',
      });
      return target;
    });
  }

  /** Lists a ferret that could not be moved on the machine item. Total: the list is a courtesy to the owner, never a reason to throw. */
  private async listFailed(sessionId: string, detail: string): Promise<void> {
    try {
      await this.ports.failed?.(sessionId, detail, false);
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
    return sessions.flatMap(({ config: session }) => {
      if (session.agent === undefined || session.harness === undefined) return [];
      const ready =
        facts === undefined
          ? []
          : rankMoveTargets({
              source: { agent: session.agent, harness: session.harness },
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
  private settle(memory: AutoMoveMemory, subjects: readonly AutoMoveSubject[]): AutoMoveMemory {
    const current = new Map(subjects.map(subject => [subject.id, subject]));
    let next = memory;
    for (const [id, session] of Object.entries(memory.sessions)) {
      const subject = current.get(id);
      const askedStill = session.asked !== undefined && subject !== undefined && session.asked.from === subject.agent;
      const heldStill =
        session.held !== undefined &&
        subject !== undefined &&
        session.held.startsWith(`${subject.trigger}|${subject.agent}|`);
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
        resumedStill === (session.resumed !== undefined) &&
        waitingStill === (session.waiting !== undefined)
      )
        continue;
      next = withSession(next, id, entry => ({
        moves: entry.moves,
        ...(askedStill && entry.asked !== undefined ? { asked: entry.asked } : {}),
        ...(heldStill && entry.held !== undefined ? { held: entry.held } : {}),
        ...(resumedStill && entry.resumed !== undefined ? { resumed: entry.resumed } : {}),
        ...(waitingStill && entry.waiting !== undefined ? { waiting: entry.waiting } : {}),
      }));
    }
    return next;
  }

  private async guarded(
    subject: AutoMoveSubject,
    config: WardenConfig,
    memory: AutoMoveMemory,
    nowMs: number,
    pace: Pace,
  ): Promise<Considered> {
    try {
      // Moved since the fleet was read — by the other path, or by a person: this episode is over.
      if ((await this.ports.agentOf(subject.id)) !== subject.agent) return { memory, moved: false };
      return await this.consider(subject, config, memory, nowMs, pace);
    } catch (error) {
      // A provider outage is not this ferret's failure: it waits where it is, listed once, and the next sweep tries again.
      if (error instanceof FactsUnavailableError) return await this.holdUnavailable(subject, memory, nowMs, error);
      // Nothing here may throw at the sweep or the budget tick: an unexpected failure is one failed action.
      this.ports.journal.record('fleet.warden_auto_move_failed', {
        sessionId: subject.id,
        message: failureMessage(error),
      });
      await this.listFailed(subject.id, `Not moved: ${failureMessage(error)}.`);
      return this.hold(subject, memory, nowMs, 'error', `Not moved: ${failureMessage(error)}.`, 'failed');
    }
  }

  private async consider(
    subject: AutoMoveSubject,
    config: WardenConfig,
    memory: AutoMoveMemory,
    nowMs: number,
    pace: Pace,
  ): Promise<Considered> {
    const settings = config.autoMove;
    const because = TRIGGER_WORDS[subject.trigger](subject.agent);
    // A move that failed, or jobs that outlived being stopped, will not go better on the next sweep: the owner was
    // told, and this episode is theirs now.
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
      );

    const choice = chooseMoveTarget({
      source: { agent: subject.agent, harness: subject.harness },
      facts: await this.ports.facts(),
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
      );
    const target = choice.runtime;

    const jobs = await this.ports.blockingJobs(subject.id);
    let stopped: readonly AgentJob[] = [];
    let next = memory;
    if (jobs.length > 0) {
      if (settings.forceStopBackground) {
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
          return await this.holdAndTell(
            subject,
            memory,
            nowMs,
            'survivors',
            `Not moved although ${because}: these background jobs were still running after the Warden stopped them: ${jobList(result.survivors)}.`,
          );
      } else if (pace === 'now') {
        return this.hold(
          subject,
          memory,
          nowMs,
          'jobs',
          `Not moved although ${because}: its background jobs are still running (${jobList(jobs)}), and the Warden may not stop them.`,
        );
      } else {
        const asked = sessionMemory(memory, subject.id).asked;
        if (asked === undefined || asked.from !== subject.agent) {
          await this.ports.askToStopJobs(subject.id);
          await this.ports.emit(subject.id, 'warden.auto_move_asked', {
            to: target.wrapper,
            jobs: jobs.map(job => job.pid),
            waitMinutes: settings.waitMinutes,
          });
          this.ports.journal.record('fleet.warden_auto_move_asked', {
            sessionId: subject.id,
            jobs: jobs.map(job => job.pid),
          });
          return {
            memory: withSession(memory, subject.id, entry => ({
              ...entry,
              asked: { at: isoFromMs(nowMs), trigger: subject.trigger, from: subject.agent },
            })),
            moved: false,
          };
        }
        if (!askExpired(asked, settings.waitMinutes, nowMs)) return { memory, moved: false };
        return await this.holdAndTell(
          subject,
          memory,
          nowMs,
          'jobs',
          `Not moved although ${because}: it was asked to stop its background jobs ${settings.waitMinutes} min ago and these still run: ${jobList(jobs)}.`,
        );
      }
    }

    // Everything above awaited (facts, jobs, stopping them): read the hold once more, immediately before the move.
    const late = await this.holdNow(subject.id);
    if (late !== undefined)
      return this.hold(subject, memory, nowMs, 'owner', `Not moved although ${because}: ${late}.`);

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
      await this.ports.move(subject.id, { agent: target.wrapper, note });
    } catch (error) {
      next = withSession(memory, subject.id, entry => ({ ...entry, held: autoMoveHoldKey(subject, 'failed') }));
      const detail = `Tried to move it from ${subject.agent} to ${target.wrapper} because ${because}, and the move did not take: ${failureMessage(error)}.`;
      await this.tell(subject, `Moving ${subject.id} failed`, detail);
      await this.listFailed(subject.id, detail);
      return { memory: next, action: { ...base, outcome: 'failed', detail }, moved: false };
    }
    next = recordMove(memory, subject.id, nowMs);
    const detail =
      `Moved it from ${subject.agent} to ${target.wrapper} because ${because}.` +
      (stopped.length === 0 ? '' : ` Stopped its background jobs first: ${jobList(stopped)}.`);
    await this.ports.emit(subject.id, 'warden.auto_moved', {
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
      ...(stopped.length === 0 ? {} : { stopped: jobFacts(stopped) }),
    });
    this.ports.journal.record('fleet.warden_auto_moved', {
      sessionId: subject.id,
      from: subject.agent,
      to: target.wrapper,
      trigger: subject.trigger,
    });
    return { memory: next, action: { ...base, outcome: 'done', detail }, moved: true };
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
    if (session.held === key) return { memory, moved: false };
    return {
      memory: withSession(memory, subject.id, entry => ({ ...entry, held: key })),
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

  /** Record it once, and tell the owner the first time: this is a reason only they can clear. */
  private async holdAndTell(
    subject: AutoMoveSubject,
    memory: AutoMoveMemory,
    nowMs: number,
    reason: string,
    detail: string,
  ): Promise<Considered> {
    const held = this.hold(subject, memory, nowMs, reason, detail);
    if (held.action !== undefined) await this.tell(subject, `${subject.id} could not be moved`, detail);
    return held;
  }

  private async tell(subject: AutoMoveSubject, title: string, detail: string): Promise<void> {
    await this.ports.notifyOwner({
      sessionId: subject.id,
      title,
      ...fitOwnerNotice({
        subject: detail,
        why:
          'The Warden moves a ferret whose login hit a limit to another login, as warden.yaml (autoMove) allows. ' +
          `Move it yourself with: fy move ${subject.id} -a <runtime>.`,
      }),
    });
  }
}

/** The opening of the turn a moved ferret is handed: where it is now, why, and what was stopped. */
export function moveNote(from: string, to: string, because: string, stopped: readonly AgentJob[]): string {
  const jobs =
    stopped.length === 0
      ? ''
      : ` To move you, it stopped these background jobs you had started: ${commandList(stopped)}. Start again any you still need.`;
  return `Ferretry's Warden moved you from ${from} to ${to} because ${because}.${jobs}`;
}

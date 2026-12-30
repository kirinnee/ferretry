import type { ClockPort, SerialExecutor } from '../../ports.ts';
import type { SessionId } from '../../session-id.ts';
import { clearingMark } from './wait-clearing.ts';
import { composeWait, composeWork, creditedSeconds, parseDeadline, parseWorkingFor, waitDetail } from './policy.ts';
import {
  PROTECTED_SIGNAL_STATUSES,
  SignalRefused,
  UnknownPeerRefused,
  type DeclaredWait,
  type SessionSignalKind,
  type SignalArtifacts,
  type SignalRepository,
  type SignalTarget,
  type SignalTerminal,
} from './types.ts';

export interface SessionSignalPorts {
  readonly repository: SignalRepository;
  readonly artifacts: SignalArtifacts;
  readonly terminal: SignalTerminal;
  /** Serializes every mutation of one session, so a completion and a park cannot interleave. */
  readonly serial: SerialExecutor;
  readonly clock: ClockPort;
  /**
   * Told once per launch, under the same lock, when a `done` newly retired the session: never for a replay of a done the
   * record already holds. It never fails the signal, which is already recorded.
   */
  readonly completed?: (id: SessionId, message: string | undefined) => void;
}

/** A done carried out after the command that said it: why, and whether it still counts at the last moment. */
interface KeptDone {
  readonly reason: string;
  readonly stands: () => Promise<boolean>;
}

/** What the session said about itself. `until`, `condition` and `peer` only mean anything on a wait. */
export interface SessionSignalRequest {
  readonly id: SessionId;
  readonly kind: SessionSignalKind;
  readonly message?: string | undefined;
  /** `working` only: how long honest long work is expected to take (45m, 2h), capped; the session is not parked. */
  readonly for?: string | undefined;
  /** `working` only: the session's own short reason for the long work. */
  readonly why?: string | undefined;
  readonly until?: string | undefined;
  readonly condition?: string | undefined;
  /** A session id or a teammate callsign. Resolved before anything is written. */
  readonly peer?: string | undefined;
}

/**
 * The four things a session may say about itself, and what the daemon does about each.
 *
 * `done` RETIRES THE SESSION. The summary and the turn-certified marker are written BEFORE the pane
 * is touched, because they are the only account of the work that survives the kill — a completion
 * that died between stopping the pane and writing its evidence would leave a finished session
 * indistinguishable from one that crashed at the finish line.
 *
 * `help` IS A PROTOCOL VIOLATION IN AUTOMODE, and that asymmetry is the whole point. An interactive
 * session has a person at the keyboard, so asking a question is an ordinary pause. An automode
 * teammate has nobody, so a question is an agent that has stopped and will never be answered: it is
 * recorded, the pane is closed, and the session fails loudly rather than sitting open forever
 * waiting for a human who was never watching. `waiting` exists precisely so an automode teammate can
 * park on an EXTERNAL condition without asking anyone for anything.
 *
 * `waiting` REFUSES BEFORE IT WRITES. A park suspends the supervision that would otherwise nudge or
 * reap the session, so every reason to decline — a protected status, an unreadable deadline, a peer
 * that resolves to nobody — is evaluated while the teammate can still be told what is wrong. A park
 * declared on a mistyped callsign would suspend the reflex layer awaiting a reply that can never
 * arrive; the backstop would eventually wake it, but hours late and with no explanation.
 *
 * `working` ENDS A PARK AND CREDITS IT BACK. The turn ceiling must never charge a session for time
 * it spent deliberately parked, so the credit is banked on the document and outlives the wait.
 */
export class SessionSignalService {
  constructor(private readonly ports: SessionSignalPorts) {}

  async signal(request: SessionSignalRequest): Promise<SignalTarget> {
    return await this.ports.serial.run(request.id, async () => await this.locked(request));
  }

  /**
   * Retires a session whose `done` was kept until its turn was over. `stands` is asked at the last moment, under the
   * session's own queue; its no writes and stops nothing. Whether the session is finished now.
   */
  async finish(
    id: SessionId,
    message: string | undefined,
    reason: string,
    stands: () => Promise<boolean>,
  ): Promise<boolean> {
    return await this.ports.serial.run(id, async () => {
      const done = await this.complete(await this.require(id), message, { reason, stands });
      return done.finishedAt !== undefined || PROTECTED_SIGNAL_STATUSES.has(done.status);
    });
  }

  /**
   * Ends a declared wait because the session it named has just replied.
   *
   * THIS IS THE HALF THAT WAS MISSING. `park` already resolved the peer whose reply would end the
   * wait and wrote it onto the document — and nothing could ever fire this, because the reply is a
   * SEND and the daemon had no send. Every `--peer` park therefore ran to its deadline, however
   * promptly the peer answered.
   *
   * It lives here rather than in the send domain because clearing a wait means crediting the parked
   * time back against the turn ceiling and re-anchoring the activity ledger, and that is this slice's
   * own arithmetic. The send merely reports that a reply arrived.
   *
   * A REPLY FROM ANYONE ELSE CHANGES NOTHING, and the check is made under the lock rather than by the
   * caller: the session may have been re-parked on a different peer between the send landing and this
   * call, and waking it then would resume a teammate that is still waiting for somebody.
   */
  async endPeerWait(recipient: SessionId, sender: SessionId): Promise<void> {
    await this.ports.serial.run(recipient, async () => {
      const target = await this.ports.repository.read(recipient);
      const waiting = target?.waiting;
      if (target === undefined || waiting === undefined || waiting.peer !== sender) return;
      await this.clearWait(target, waiting, `${waiting.peerName ?? sender} replied`);
    });
  }

  /**
   * Ends a declared wait because its deadline has passed.
   *
   * THE THIRD WAY A PARK ENDS, and the one that was missing entirely: the session says `working`, the
   * peer replies, or the clock runs out. All three land here, on the same `clearWait` — the credit
   * against the turn ceiling and the activity re-anchor are this slice's arithmetic, and a monitor
   * that did its own would drift from the other two the first time either changed.
   *
   * THE DEADLINE IS RE-EVALUATED UNDER THE LOCK, from the wait on the document rather than the one
   * the caller planned against. A monitor reads the fleet and then acts on it session by session, so
   * between the two the session may have been woken and re-parked on something longer; waking it then
   * would abandon a teammate that is genuinely still waiting. `deadlineMs` returning `undefined` means
   * the wait's own timestamps will not parse, and that is treated as elapsed — see `WaitExpiryBasis`.
   *
   * Returns the wait it cleared, so the caller can address the teammate about the park that actually
   * ended, or `undefined` when it cleared nothing.
   */
  async expireWait(
    id: SessionId,
    nowMs: number,
    deadlineMs: (wait: DeclaredWait) => number | undefined,
    reason: string,
  ): Promise<DeclaredWait | undefined> {
    return await this.ports.serial.run(id, async () => {
      const target = await this.ports.repository.read(id);
      const waiting = target?.waiting;
      if (target === undefined || waiting === undefined) return undefined;
      const deadline = deadlineMs(waiting);
      if (deadline !== undefined && nowMs < deadline) return undefined;
      await this.clearWait(target, waiting, reason, true);
      return waiting;
    });
  }

  /**
   * Puts a parked session's status back to `waiting`, and reports whether it had to.
   *
   * `waiting` ON THE DOCUMENT IS THE AUTHORITY FOR A PARK, not the status. Other paths recompute the
   * status from what they observe, so without this the park survives on the record while every
   * surface that reads a status — the listing, the UI, `fy wait` — shows a running session. kteam
   * learned this from the tool result of `signal waiting` itself erasing the park it had just made.
   *
   * A PROTECTED STATUS IS NEVER WRITTEN OVER, for the reason a park may not be declared from one: it
   * is a verdict another path reached, and a wait that outlived its session must not resurrect a
   * stopped record. Such a park is left for the deadline to clear.
   */
  async holdWait(id: SessionId): Promise<boolean> {
    return await this.ports.serial.run(id, async () => {
      const target = await this.ports.repository.read(id);
      if (target?.waiting === undefined) return false;
      if (target.status === 'waiting' || PROTECTED_SIGNAL_STATUSES.has(target.status)) return false;
      await this.ports.repository.transition(id, {
        event: 'session.waiting_held',
        status: 'waiting',
        health: 'waiting',
        reason: `held: the declared wait is still in force but the status had moved to ${target.status}`,
        data: { from: target.status },
      });
      return true;
    });
  }

  private async locked(request: SessionSignalRequest): Promise<SignalTarget> {
    const target = await this.require(request.id);
    if (request.kind === 'done') return await this.complete(target, request.message);
    if (request.kind === 'help') return await this.help(target, request.message);
    if (request.kind === 'working') return await this.resumeWork(target, request);
    return await this.park(target, request);
  }

  /**
   * Retires a finished session: evidence first, then the pane, then the verdict.
   *
   * A durable completion is a replay. A stopped launch may finish an interrupted write only when its durable end cause
   * is `completed`: an owner's stop or another verdict must never be certified by a late done.
   */
  private async complete(target: SignalTarget, message: string | undefined, kept?: KeptDone): Promise<SignalTarget> {
    if (target.finishedAt !== undefined) return target;
    if (PROTECTED_SIGNAL_STATUSES.has(target.status) && target.endCause !== 'completed') return target;
    const evidence = async (): Promise<void> => {
      await this.ports.artifacts.writeSummary(target.id, message);
      await this.ports.artifacts.markDone(target.id, target.turn);
      await this.ports.terminal.snapshot(target.id);
    };
    if (kept === undefined) {
      await evidence();
      await this.ports.terminal.stop(target.id, 'completion', 'completed');
    } else {
      const stopped = await this.ports.terminal.stop(target.id, kept.reason, 'completed', async () => {
        if (!(await kept.stands())) return false;
        await evidence();
        return true;
      });
      if (!stopped) return target;
    }
    // The owner may have stopped it after the first read. Ferrets preserves that independent end cause.
    const stopped = await this.require(target.id);
    if (PROTECTED_SIGNAL_STATUSES.has(stopped.status) && stopped.endCause !== 'completed') return stopped;
    const done = await this.ports.repository.transition(target.id, {
      event: 'session.completed',
      status: 'completed',
      health: 'idle',
      reason: 'done marker written',
      finishedAt: this.ports.clock.now(),
      promptReady: false,
    });
    this.ports.completed?.(target.id, message);
    return done;
  }

  /** Records a question, and in automode fails the session for having had to ask one. */
  private async help(target: SignalTarget, message: string | undefined): Promise<SignalTarget> {
    if (message === undefined || message.trim() === '') throw new SignalRefused('help requires a question');
    await this.ports.artifacts.raiseQuestion(target.id, message);
    if (target.mode !== 'auto')
      return await this.ports.repository.transition(target.id, {
        event: 'interaction.help',
        status: 'waiting',
        health: 'waiting',
        reason: message,
        promptReady: true,
      });
    await this.ports.terminal.snapshot(target.id);
    await this.ports.terminal.stop(target.id, 'automode help protocol violation', 'stopped');
    return await this.ports.repository.transition(target.id, {
      event: 'session.protocol_violation',
      status: 'failed',
      health: 'crashed',
      reason: 'automode teammate requested user input',
      finishedAt: this.ports.clock.now(),
      promptReady: false,
    });
  }

  /** Enters a declared wait, having first established that the wait can end. */
  private async park(target: SignalTarget, request: SessionSignalRequest): Promise<SignalTarget> {
    if (PROTECTED_SIGNAL_STATUSES.has(target.status))
      throw new SignalRefused(`session ${target.id} is ${target.status}; resume it before declaring a wait`);
    const nowIso = this.ports.clock.now();
    const until = request.until === undefined ? undefined : parseDeadline(request.until, Date.parse(nowIso));
    const peer = await this.peer(target, request.peer);
    const waiting = composeWait(nowIso, until, request.condition, peer);
    return await this.ports.repository.transition(target.id, {
      event: 'session.waiting',
      status: 'waiting',
      health: 'waiting',
      reason: `waiting: ${waitDetail(waiting, request.message)}`,
      ...(target.working === undefined ? {} : { working: 'clear' as const }),
      waiting,
      data: {
        until: waiting.until ?? null,
        condition: waiting.condition ?? null,
        ...(peer === undefined ? {} : { peer: peer.id, peerName: peer.teammate ?? null }),
      },
    });
  }

  /**
   * The session a park will wait on, resolved now so a typo cannot become an immortal session.
   *
   * Waiting on itself is refused for the same reason: nothing would ever arrive, and the reply that
   * would end the park is one the parked session is the only possible sender of.
   */
  private async peer(target: SignalTarget, reference: string | undefined): Promise<SignalTarget | undefined> {
    if (reference === undefined) return undefined;
    const peer = await this.ports.repository.resolvePeer(reference);
    if (peer === undefined) throw new UnknownPeerRefused(reference);
    if (peer.id === target.id) throw new SignalRefused('a session cannot wait on a reply from itself');
    return peer;
  }

  /**
   * Leaves a declared wait, and says how long honest long work will take when `--for` is given.
   *
   * A SESSION THAT IS NOT PARKED IS ALREADY WORKING, so a plain `working` writes nothing — except that it ends any
   * long work declared earlier, which is how a ferret says it finished sooner than it thought.
   *
   * `--for` DOES NOT PARK. A park suspends the turn ceiling and every nudge; this only tells the Warden not to take
   * the silence for a stall until `until`. It refuses before it writes, for the reasons a park does: an unreadable or
   * over-cap duration, and a status that is a verdict another path already reached.
   */
  private async resumeWork(target: SignalTarget, request: SessionSignalRequest): Promise<SignalTarget> {
    const nowIso = this.ports.clock.now();
    const until = request.for === undefined ? undefined : parseWorkingFor(request.for, Date.parse(nowIso));
    if (until !== undefined && PROTECTED_SIGNAL_STATUSES.has(target.status))
      throw new SignalRefused(`session ${target.id} is ${target.status}; resume it before declaring long work`);
    const awake =
      target.waiting === undefined ? target : await this.clearWait(target, target.waiting, 'signalled working');
    if (until === undefined) return awake.working === undefined ? awake : await this.endWork(awake);
    const work = composeWork(nowIso, until, request.why);
    return await this.ports.repository.transition(target.id, {
      event: 'session.working_declared',
      reason: `long work until ${until}${work.why === undefined ? '' : ` — ${work.why}`}`,
      working: work,
      data: { until, why: work.why ?? null },
    });
  }

  /** Drops declared long work: the ferret said it is back on the ordinary clock. */
  private async endWork(target: SignalTarget): Promise<SignalTarget> {
    return await this.ports.repository.transition(target.id, {
      event: 'session.working_cleared',
      reason: 'signalled working',
      working: 'clear',
    });
  }

  /**
   * Drops the park, credits the time back, and re-anchors the activity ledger.
   *
   * The status is only restored to `running` when the session is not in a protected one: a park that
   * outlived its session must not resurrect a stopped or failed record just because the wait ended.
   */
  private async clearWait(
    target: SignalTarget,
    waiting: DeclaredWait,
    reason: string,
    byClock = false,
  ): Promise<SignalTarget> {
    const nowIso = this.ports.clock.now();
    const credited = creditedSeconds(target, waiting, Date.parse(nowIso));
    return await this.ports.repository.transition(target.id, {
      event: 'session.waiting_cleared',
      ...(PROTECTED_SIGNAL_STATUSES.has(target.status) ? {} : { status: 'running', health: 'healthy' }),
      reason,
      waiting: 'clear',
      waitingCreditSeconds: credited,
      reanchorActivity: true,
      data: {
        reason,
        parkedSeconds: credited - (target.waitingCreditSeconds ?? 0),
        waitingCreditSeconds: credited,
        ...clearingMark(byClock),
      },
    });
  }

  private async require(id: SessionId): Promise<SignalTarget> {
    const target = await this.ports.repository.read(id);
    if (target === undefined) throw new SignalRefused(`session not found: ${id}`);
    return target;
  }
}

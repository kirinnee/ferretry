import { AGENT_ORIGIN } from '@ferretry/core-ferrets/contract';
/**
 * Durable fix ladder: nudge (2 attempts), resume (1), restart (3 per ferret in 30 minutes), then stop and tell its lead once.
 * A resume needs confirmed Escape and delivered words; only valid observation after them can advance the ladder.
 * Every side effect goes through the same live gate. Intents precede actions, so a daemon crash cannot repeat an ambiguous
 * key or restart. Nudges replay with Conversation’s stable send id. The production stop is conditional inside Ferrets’ queue.
 * Restart stamps outlive episodes and daemon restarts; only retry delays reset after ten quiet minutes. The lead’s existing
 * durable outbox owns its one final word. A write that cannot be confirmed propagates before any further action.
 */

import { recordTry, waitLeftMs, RESUME_BUDGET, restartAllowed, withRestart } from './fix-ladder.ts';
import { runLadderNudge, settleNudges } from './fix-ladder-nudge.ts';
import type { WardenConfig } from '../../contract/wire.ts';
import { INTERRUPT_MESSAGE } from './liveness.ts';
import type { LadderEvent } from './liveness-monitor.ts';
import type { LeadOutcome, TellLead } from './lead-teller.ts';
import type { WardenAction } from './protocol.ts';
import type { InterruptEpisode, WardenRuntimeState } from './state.ts';
import { isoFromMs } from './time.ts';
import type { WardenRemedyPort } from './remedy.ts';

/** The reason a ladder stop is recorded with: what the ferret did not do. */
export const LADDER_STOP_REASON = 'no answer after a nudge and an interrupt';

/** At most two failed stop calls; resume has its own one-attempt budget. */
const MAX_ATTEMPTS = 2;

/** The three side effects the gate guards. */
export type LadderAct = 'nudge' | 'interrupt' | 'message' | 'restart' | 'stop';

export interface StuckLadderPorts {
  readonly remedies: Pick<WardenRemedyPort, 'interrupt' | 'nudgeReceipt' | 'stop'> &
    Partial<Pick<WardenRemedyPort, 'restart'>>;
  /**
   * The final live check before one side effect, given the episode it belongs to when it has one. Answers why the act must NOT
   * happen, or `undefined`. A check that cannot be made answers a reason (fails closed); a throw is read the same way.
   */
  gate(sessionId: string, act: LadderAct, episode?: InterruptEpisode): Promise<string | undefined>;
  /** The launch the ferret is on now (`L<n>`), or `undefined` when that cannot be told. */
  launch(sessionId: string): Promise<string | undefined>;
  /** Whether the ferret has ended (stopped or gone), is still live, or could not be read. */
  ended(sessionId: string): Promise<'ended' | 'live' | 'unknown'>;
  readonly lead: TellLead;
  /** Production uses Ferrets’ conditional stop inside its queue, with the same gate checked again. */
  readonly stop?: (id: string, reason: string, episode: InterruptEpisode) => Promise<void>;
  readonly journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  nowMs(): number;
}

/** What one pass over the events left: the state to keep, and the acts to list under Recent actions. */
export interface LadderPass {
  readonly state: WardenRuntimeState;
  readonly acts: readonly WardenAction[];
}

type Write = (state: WardenRuntimeState) => Promise<void>;

export class WardenStuckLadder {
  constructor(private readonly ports: StuckLadderPorts) {}

  async run(
    events: readonly LadderEvent[],
    config: WardenConfig,
    start: WardenRuntimeState,
    write: Write,
  ): Promise<LadderPass> {
    const acts: WardenAction[] = [];
    let state = await this.reconcile(start, write, config.enabled);
    if (config.enabled) state = await settleNudges(this.ports, state, write);
    if (config.enabled) state = await this.settle(state, acts, write);
    for (const event of events) {
      const id = event.sessionId;
      const record = state.interrupted?.[id];
      if (event.kind === 'answered') {
        // A ferret that was stopped (or is being) is no answer: its episode stays until the lead has been told.
        if (record !== undefined && record.phase !== 'stop-requested' && record.phase !== 'stopped')
          state = await this.forget(state, id, write);
        if (state.ladderNudges?.[id] !== undefined || state.ladderRetries?.[id] !== undefined) {
          const { [id]: _nudge, ...nudges } = state.ladderNudges ?? {};
          const { [id]: _tries, ...retries } = state.ladderRetries ?? {};
          state = { ...state, ladderNudges: nudges, ladderRetries: retries };
          await write(state);
        }
        continue;
      }
      if (!config.enabled || this.paused(id, state)) continue;
      if (event.kind === 'interrupt') {
        if (!config.mayActAlone.nudge) continue;
        const done = await this.interrupt(state, id, write, event.cause);
        state = done.state;
        if (done.act !== undefined) acts.push(done.act);
        continue;
      }
      if (record?.phase !== 'pressed' || record.told === true) continue;
      const done = await this.unanswered(state, id, record, config, write);
      state = done.state;
      if (done.act !== undefined) acts.push(done.act);
    }
    return { state, acts };
  }

  private paused(id: string, state: WardenRuntimeState): boolean {
    return waitLeftMs(state.ladderRetries?.[id], this.ports.nowMs()) > 0;
  }

  nudge(id: string, state: WardenRuntimeState, write: Write, message?: string, cause?: 'loop') {
    return runLadderNudge(this.ports, id, state, write, message, cause);
  }

  private act(
    id: string,
    action: 'interrupt' | 'restart' | 'stop',
    outcome: 'done' | 'held' | 'failed',
    detail: string,
  ): WardenAction {
    return { at: isoFromMs(this.ports.nowMs()), sessionId: id, action, outcome, by: 'warden', actor: 'auto', detail };
  }

  private async put(state: WardenRuntimeState, id: string, record: InterruptEpisode, write: Write) {
    const next = { ...state, interrupted: { ...state.interrupted, [id]: record } };
    await write(next);
    return next;
  }

  private async forget(state: WardenRuntimeState, id: string, write: Write): Promise<WardenRuntimeState> {
    const { [id]: _gone, ...rest } = state.interrupted ?? {};
    const next = { ...state, interrupted: rest };
    await write(next);
    return next;
  }

  /** An episode belongs to ONE launch: a ferret launched since (or a record that names none) is another ferret's, and is dropped. */
  private async reconcile(start: WardenRuntimeState, write: Write, enabled: boolean): Promise<WardenRuntimeState> {
    let state = start;
    for (const [id, record] of Object.entries(start.interrupted ?? {})) {
      if (record.phase === 'stop-requested') continue;
      if (record.phase === 'restart-requested') {
        if (!enabled || record.told) continue;
        const launch = await this.ports.launch(id).catch(() => undefined);
        if (launch === undefined) continue;
        if (launch === record.launch) {
          // A crash may have preceded the launch. Never repeat an ambiguous restart.
          state = await this.tell(state, id, record, 'kept', write);
        } else {
          const at = isoFromMs(this.ports.nowMs());
          state = await this.put(
            state,
            id,
            { ...record, launch, at, pressedAt: at, phase: 'pressed', messaged: 'delivered' },
            write,
          );
        }
        continue;
      }
      // A stopped episode stays until the lead has been told; after that a ferret launched again (revived) is a new ferret's, and may be laddered again.
      if (record.phase === 'stopped' && record.told !== true) continue;
      const launch = await this.ports.launch(id).catch(() => undefined);
      if (record.launch === undefined || (launch !== undefined && launch !== record.launch))
        state = await this.forget(state, id, write);
    }
    return state;
  }

  /** What a stop left owing, after a crash or a lead that could not be reached: read the ferret, then tell. */
  private async settle(state: WardenRuntimeState, acts: WardenAction[], write: Write): Promise<WardenRuntimeState> {
    let next = state;
    for (const [id, record] of Object.entries(state.interrupted ?? {})) {
      let current = record;
      if (current.cause === 'loop' && current.phase === 'intended' && current.told !== true) {
        next = await this.tell(next, id, current, 'unconfirmed', write);
        continue;
      }
      if (current.phase === 'stop-requested') {
        const ended = await this.ports.ended(id).catch((): 'unknown' => 'unknown');
        if (ended === 'unknown') continue;
        // The crash came after the stop was asked for: the ferret says whether it landed. One that is still live was not stopped.
        current =
          ended === 'ended'
            ? { ...current, phase: 'stopped', stopResult: `Stopped: ${LADDER_STOP_REASON}.` }
            : { ...current, phase: 'pressed', stopAttempts: (current.stopAttempts ?? 0) + 1 };
        next = await this.put(next, id, current, write);
        if (ended === 'ended') acts.push(this.act(id, 'stop', 'done', current.stopResult ?? 'Stopped.'));
      }
      if (current.phase === 'stopped' && current.told !== true)
        next = await this.tell(next, id, current, 'stopped', write);
      // Escape was pressed but the words were never confirmed delivered (a crash, a refusal, a queue): the lead is owed a word, never a stop.
      else if (current.phase === 'pressed' && current.messaged !== 'delivered' && current.told !== true)
        next = await this.tell(next, id, current, 'words', write);
    }
    return next;
  }

  /** Step 3: intent first, then the key through the gate, then — only for a CONFIRMED key — the words. */
  private async interrupt(
    state: WardenRuntimeState,
    id: string,
    write: Write,
    cause?: 'loop',
  ): Promise<{ state: WardenRuntimeState; act?: WardenAction }> {
    const before = state.interrupted?.[id];
    if (before !== undefined && before.phase !== 'intended') return { state };
    if (before?.told === true) return { state };
    // An existing intent already spent the one resume budget, even if the daemon never confirmed its result.
    if (before !== undefined) return { state: await this.tell(state, id, before, 'unconfirmed', write) };
    const proof: InterruptEpisode | undefined =
      cause === 'loop'
        ? {
            at: isoFromMs(this.ports.nowMs()),
            launch: state.ladderNudges?.[id]?.launch,
            phase: 'intended' as const,
            cause,
          }
        : undefined;
    const early = await this.guard(id, 'interrupt', proof);
    if (early !== undefined) return this.refused(state, id, 'interrupt', `Not interrupted: ${early}.`, write);
    const launch = await this.ports.launch(id).catch(() => undefined);
    if (launch === undefined)
      return this.refused(state, id, 'interrupt', 'Not interrupted: its launch could not be told.', write);
    const intent: InterruptEpisode = {
      at: isoFromMs(this.ports.nowMs()),
      launch,
      phase: 'intended',
      attempts: RESUME_BUDGET,
      ...(cause === undefined ? {} : { cause, episode: state.looping?.[id]?.at ?? isoFromMs(this.ports.nowMs()) }),
    };
    const recorded = await this.put(state, id, intent, write);
    // The write took time: the ferret is read again, live, right before the key.
    const late = await this.guard(id, 'interrupt', intent);
    if (late !== undefined) {
      const refused = await this.forget(recorded, id, write);
      return this.refused(refused, id, 'interrupt', `Not interrupted: ${late}.`, write);
    }
    let pressed: boolean;
    try {
      pressed = (await this.ports.remedies.interrupt(id)).pressed;
    } catch (error) {
      // Whether anything was pressed is unknown: the intent stands, and it can never lead to a stop.
      return this.failed(recorded, id, 'interrupt', `The interrupt did not take: ${reasonOf(error)}.`, write);
    }
    if (!pressed)
      return this.failed(
        recorded,
        id,
        'interrupt',
        'Escape was not pressed: the harness withheld it at its screen.',
        write,
      );
    const confirmed: InterruptEpisode = { ...intent, phase: 'pressed', pressedAt: isoFromMs(this.ports.nowMs()) };
    const state2 = await this.put(recorded, id, confirmed, write);
    const gated = await this.guard(id, 'message', confirmed);
    const receipt =
      gated !== undefined
        ? { why: gated }
        : await this.words(id, cause === 'loop' ? state.looping?.[id]?.message : undefined);
    const typed = receipt.why;
    // The receipt (or its absence) is durable: only delivered words start the quiet minutes, and the others are told, never stopped for.
    const messaged: InterruptEpisode = {
      ...confirmed,
      messaged: typed === undefined ? 'delivered' : 'undelivered',
      ...(cause === 'loop' && receipt.sendId !== undefined ? { messageSendId: receipt.sendId } : {}),
    };
    const state3 = await this.put(state2, id, messaged, write);
    this.ports.journal.record('fleet.warden_interrupted', { sessionId: id });
    return {
      state: typed === undefined ? state3 : await this.tell(state3, id, messaged, 'words', write),
      act: this.act(
        id,
        'interrupt',
        'done',
        `Interrupted: ${cause === 'loop' ? 'the same command kept returning the same error after the nudge' : 'no answer to the nudge'}${typed === undefined ? '' : `; its message was not typed (${typed})`}.`,
      ),
    };
  }

  /** Types the resume words; answers why they were not DELIVERED (a failure, or Mailbox only queued them), or nothing. */
  private async words(id: string, message = INTERRUPT_MESSAGE): Promise<{ why?: string; sendId?: string }> {
    const send = this.ports.remedies.nudgeReceipt;
    if (send === undefined) return { why: 'delivery of the words cannot be confirmed' };
    try {
      const receipt = await send.call(this.ports.remedies, id, message);
      return {
        ...(receipt.delivered ? {} : { why: 'Mailbox has not confirmed they were delivered' }),
        ...(receipt.sendId === undefined ? {} : { sendId: receipt.sendId }),
      };
    } catch (error) {
      return { why: reasonOf(error) };
    }
  }

  /** Step 4: five valid quiet minutes after a CONFIRMED Escape. The lead is told once whatever happens; the stop needs `mayActAlone.kill`. */
  private async unanswered(
    state: WardenRuntimeState,
    id: string,
    record: InterruptEpisode,
    config: WardenConfig,
    write: Write,
  ): Promise<{ state: WardenRuntimeState; act?: WardenAction }> {
    // Never stop a ferret that was not given the words: it had no chance to answer.
    if (record.messaged !== 'delivered') return { state: await this.tell(state, id, record, 'words', write) };
    if (
      config.mayActAlone.restart &&
      this.ports.remedies.restart !== undefined &&
      restartAllowed(state.ladderRestarts?.[id], this.ports.nowMs())
    )
      return await this.restart(state, id, record, write);
    if (!config.mayActAlone.kill) return { state: await this.tell(state, id, record, 'kept', write) };
    if ((record.stopAttempts ?? 0) >= MAX_ATTEMPTS) return { state: await this.tell(state, id, record, 'kept', write) };
    const early = await this.guard(id, 'stop', record);
    if (early !== undefined) return this.refused(state, id, 'stop', `Not stopped: ${early}.`, write);
    const requested = await this.put(state, id, { ...record, phase: 'stop-requested' }, write);
    const late = await this.guard(id, 'stop', record);
    if (late !== undefined) {
      const reverted = await this.put(requested, id, record, write);
      return this.refused(reverted, id, 'stop', `Not stopped: ${late}.`, write);
    }
    try {
      if (this.ports.stop !== undefined) await this.ports.stop(id, LADDER_STOP_REASON, record);
      else await this.ports.remedies.stop(id, LADDER_STOP_REASON);
    } catch (error) {
      const again = { ...record, stopAttempts: (record.stopAttempts ?? 0) + 1 };
      return this.failed(
        await this.put(requested, id, again, write),
        id,
        'stop',
        `The stop did not take: ${reasonOf(error)}.`,
        write,
      );
    }
    this.ports.journal.record('fleet.warden_ladder_stopped', { sessionId: id });
    const stopped: InterruptEpisode = { ...record, phase: 'stopped', stopResult: `Stopped: ${LADDER_STOP_REASON}.` };
    const done = await this.put(requested, id, stopped, write);
    return {
      state: await this.tell(done, id, stopped, 'stopped', write),
      act: this.act(id, 'stop', 'done', stopped.stopResult ?? 'Stopped.'),
    };
  }

  /** Intent and rolling count precede a restart; a crash can never repeat that intent. */
  private async restart(
    state: WardenRuntimeState,
    id: string,
    record: InterruptEpisode,
    write: Write,
  ): Promise<{ state: WardenRuntimeState; act?: WardenAction }> {
    const early = await this.guard(id, 'restart', record);
    if (early !== undefined) return this.refused(state, id, 'restart', `Not restarted: ${early}.`, write);
    const intent: InterruptEpisode = {
      ...record,
      phase: 'restart-requested',
      episode: record.episode ?? record.at,
      restartAt: isoFromMs(this.ports.nowMs()),
    };
    let next: WardenRuntimeState = {
      ...state,
      ladderRestarts: { ...state.ladderRestarts, [id]: withRestart(state.ladderRestarts?.[id], this.ports.nowMs()) },
    };
    next = await this.put(next, id, intent, write);
    const late = await this.guard(id, 'restart', record);
    if (late !== undefined)
      return this.refused(await this.put(next, id, record, write), id, 'restart', `Not restarted: ${late}.`, write);
    try {
      await this.ports.remedies.restart!(
        id,
        'You stayed silent after a nudge and resume. Continue the task; check the last step before repeating it.',
        AGENT_ORIGIN,
      );
    } catch (error) {
      return this.failed(
        await this.put(next, id, record, write),
        id,
        'restart',
        `The restart did not take: ${reasonOf(error)}.`,
        write,
      );
    }
    return { state: next, act: this.act(id, 'restart', 'done', 'Restarted within the per-ferret rolling budget.') };
  }

  private async guard(id: string, act: LadderAct, episode?: InterruptEpisode): Promise<string | undefined> {
    return await this.ports.gate(id, act, episode).catch(() => 'the final check could not be made');
  }

  /**
   * One message to the lead (or the owner's quiet notice when it has none). The teller records it durably before it sends and
   * retries until it is delivered; the episode is marked `told` once it has it, so no restart and no receipt expiry tells it again.
   * An episode that cannot be recorded this time is left owing and tried on the next pass.
   */
  private async tell(
    state: WardenRuntimeState,
    id: string,
    record: InterruptEpisode,
    why: 'stopped' | 'kept' | 'unconfirmed' | 'words',
    write: Write,
  ): Promise<WardenRuntimeState> {
    if (record.told === true) return state;
    const outcome = await this.ports
      .lead({
        sessionId: id,
        causeKey: `unanswered:${record.episode ?? record.at}`,
        cause: {
          kind: 'unanswered',
          ...(record.cause === 'loop' ? { loop: true as const } : {}),
          stopped: why === 'stopped',
          ...(why === 'unconfirmed' ? { unconfirmed: true as const } : {}),
          ...(why === 'words' ? { wordsUndelivered: true as const } : {}),
        },
      })
      .catch((): LeadOutcome => 'unsent');
    if (outcome === 'unsent') return state;
    return await this.put(state, id, { ...record, told: true }, write);
  }

  private async refused(
    state: WardenRuntimeState,
    id: string,
    action: 'interrupt' | 'restart' | 'stop',
    detail: string,
    write: Write,
  ) {
    state = {
      ...state,
      ladderRetries: { ...state.ladderRetries, [id]: recordTry(state.ladderRetries?.[id], this.ports.nowMs()) },
    };
    await write(state);
    this.ports.journal.record('fleet.warden_ladder_held', { sessionId: id, action, detail });
    return { state, act: this.act(id, action, 'held', detail) };
  }

  private async failed(
    state: WardenRuntimeState,
    id: string,
    action: 'interrupt' | 'restart' | 'stop',
    detail: string,
    write: Write,
  ) {
    state = {
      ...state,
      ladderRetries: { ...state.ladderRetries, [id]: recordTry(state.ladderRetries?.[id], this.ports.nowMs()) },
    };
    await write(state);
    return { state, act: this.act(id, action, 'failed', detail) };
  }
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

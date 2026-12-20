/**
 * THE STUCK LADDER, STEPS 3 AND 4 (Surfaces S3): interrupt a ferret that did not answer a nudge, then stop it when it
 * does not answer that either.
 *
 *   1 watch → 2 nudge → 3 interrupt → 4 stop
 *
 * Steps 1 and 2 are the liveness reflex (`liveness.ts`). This is what the monitor's events lead to once a nudge was DELIVERED
 * and the ferret still shows no strong life sign:
 *
 *   `interrupt`   confirmed frozen after a delivered nudge → press Escape, then type "You looked stuck. Resume, or retry the last
 *                 step."
 *   `unanswered`  five minutes of VALID observation, counted from the moment the resume words were DELIVERED after a CONFIRMED
 *                 Escape, with nothing from the ferret → stop it as the Warden and tell its lead, once. `mayActAlone.kill` off:
 *                 only the telling, never the stop. An attempted send without delivery proof (failed, only queued) → the lead is told
 *                 once and the ferret is NEVER stopped for that episode. A gate refusal before any send keeps the words owed.
 *   `answered`    the ferret did something after the press, was stopped or finished, declared a wait or was handed to the owner →
 *                 the episode is forgotten, so a later one starts at step 1 again.
 *
 * ═══ CONSERVATIVE, AND ONE LIVE GATE BEFORE EACH SIDE EFFECT ═══
 *
 * Escape, the words after it and the stop each go through `ports.gate` IMMEDIATELY before they happen: it reads the ferret
 * live (launch, state, mode, waits, long work, questions, anything of the owner's, fresh progress) and anything it cannot read
 * is a refusal. A refusal does nothing, lists a `held` act and is retried after a pause. When in doubt the ladder does nothing.
 *
 * ═══ A DURABLE EPISODE PER FERRET AND LAUNCH (`state.interrupted`) ═══
 *
 *   intended → pressed → stop-requested → stopped
 *
 * `intended` is written BEFORE the key; `pressed` only when the runner said the key WAS pressed for this launch, and `messaged`
 * (`delivered` / `undelivered`) only once the words after it have a receipt or a refusal. A crash between
 * the two, a Mailbox answer that pressed nothing or any other ambiguity is `intended`, which can never lead to a stop: it is
 * retried once on a later tick through the gate, then told to the lead. `stop-requested` is written before the stop and
 * `stopped` (with the result) after it, so a crash in between is settled by reading the ferret, and the lead is told exactly once
 * — `told` lives in the episode, not in the teller's day-long receipts, and the teller's outbox is durable and retried.
 *
 * A storage failure propagates before another side effect; uncertain delivery is never replayed.
 */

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

/** How long an act that failed or was refused is left alone before the ladder tries it again. */
const RETRY_MS = 5 * 60_000;

/** The most times Escape is attempted for one episode, and stops asked for. A further one is told to the lead, never made. */
const MAX_ATTEMPTS = 2;

/** The three side effects the gate guards. */
export type LadderAct = 'interrupt' | 'message' | 'stop';

export interface StuckLadderPorts {
  readonly remedies: Pick<WardenRemedyPort, 'interrupt' | 'nudgeReceipt' | 'stop'>;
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
  /** When each ferret's act was last refused or failed: not tried again for {@link RETRY_MS}. In memory — it only spares noise. */
  private readonly pausedAt = new Map<string, number>();

  constructor(private readonly ports: StuckLadderPorts) {}

  async run(
    events: readonly LadderEvent[],
    config: WardenConfig,
    start: WardenRuntimeState,
    write: Write,
  ): Promise<LadderPass> {
    const acts: WardenAction[] = [];
    let state = await this.reconcile(start, write);
    if (config.enabled)
      state = await this.settle(
        state,
        acts,
        write,
        config.mayActAlone.nudge,
        new Set(events.flatMap(event => (event.kind === 'answered' ? [event.sessionId] : []))),
      );
    for (const event of events) {
      const id = event.sessionId;
      const record = state.interrupted?.[id];
      if (event.kind === 'answered') {
        // A ferret that was stopped (or is being) is no answer: its episode stays until the lead has been told.
        if (record !== undefined && record.phase !== 'stop-requested' && record.phase !== 'stopped')
          state = await this.forget(state, id, write);
        this.pausedAt.delete(id);
        continue;
      }
      if (!config.enabled || this.paused(id)) continue;
      if (event.kind === 'interrupt') {
        if (!config.mayActAlone.nudge) continue;
        const done = await this.interrupt(state, id, write);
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

  private paused(id: string): boolean {
    const at = this.pausedAt.get(id);
    return at !== undefined && this.ports.nowMs() - at < RETRY_MS;
  }

  private act(
    id: string,
    action: 'interrupt' | 'stop',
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
  private async reconcile(start: WardenRuntimeState, write: Write): Promise<WardenRuntimeState> {
    let state = start;
    for (const [id, record] of Object.entries(start.interrupted ?? {})) {
      if (record.phase === 'stop-requested') continue;
      // A stopped episode stays until the lead has been told; after that a ferret launched again (revived) is a new ferret's, and may be laddered again.
      if (record.phase === 'stopped' && record.told !== true) continue;
      const launch = await this.ports.launch(id).catch(() => undefined);
      if (record.launch === undefined || (launch !== undefined && launch !== record.launch))
        state = await this.forget(state, id, write);
    }
    return state;
  }

  /** What a stop left owing, after a crash or a lead that could not be reached: read the ferret, then tell. */
  private async settle(
    state: WardenRuntimeState,
    acts: WardenAction[],
    write: Write,
    nudgeAllowed: boolean,
    answered: ReadonlySet<string>,
  ): Promise<WardenRuntimeState> {
    let next = state;
    for (const [id, record] of Object.entries(state.interrupted ?? {})) {
      let current = record;
      if (current.phase === 'pressed' && current.messaged === 'owed' && current.told !== true) {
        if (nudgeAllowed && !answered.has(id) && !this.paused(id))
          next = (await this.resumeWords(next, id, current, write)).state;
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
  ): Promise<{ state: WardenRuntimeState; act?: WardenAction }> {
    const before = state.interrupted?.[id];
    if (before !== undefined && before.phase !== 'intended') return { state };
    if (before?.told === true) return { state };
    const attempts = before?.attempts ?? 0;
    if (before !== undefined) {
      if (attempts >= MAX_ATTEMPTS) return { state: await this.tell(state, id, before, 'unconfirmed', write) };
      if (this.ports.nowMs() - Date.parse(before.at) < RETRY_MS) return { state };
    }
    const early = await this.guard(id, 'interrupt');
    if (early !== undefined) return this.refused(state, id, 'interrupt', `Not interrupted: ${early}.`);
    const launch = await this.ports.launch(id).catch(() => undefined);
    if (launch === undefined)
      return this.refused(state, id, 'interrupt', 'Not interrupted: its launch could not be told.');
    const intent: InterruptEpisode = {
      at: isoFromMs(this.ports.nowMs()),
      launch,
      phase: 'intended',
      attempts: attempts + 1,
    };
    const recorded = await this.put(state, id, intent, write);
    // The write took time: the ferret is read again, live, right before the key.
    const late = await this.guard(id, 'interrupt', intent);
    if (late !== undefined) {
      const refused = await this.forget(recorded, id, write);
      return this.refused(refused, id, 'interrupt', `Not interrupted: ${late}.`);
    }
    let pressed: boolean;
    try {
      pressed = (await this.ports.remedies.interrupt(id)).pressed;
    } catch (error) {
      // Whether anything was pressed is unknown: the intent stands, and it can never lead to a stop.
      return this.failed(recorded, id, 'interrupt', `The interrupt did not take: ${reasonOf(error)}.`);
    }
    if (!pressed)
      return this.failed(recorded, id, 'interrupt', 'Escape was not pressed: the harness withheld it at its screen.');
    const confirmed: InterruptEpisode = {
      ...intent,
      phase: 'pressed',
      pressedAt: isoFromMs(this.ports.nowMs()),
      messaged: 'owed',
    };
    const state2 = await this.put(recorded, id, confirmed, write);
    const resumed = await this.resumeWords(state2, id, confirmed, write);
    const typed = resumed.why;
    this.ports.journal.record('fleet.warden_interrupted', { sessionId: id });
    return {
      state: resumed.state,
      act: this.act(
        id,
        'interrupt',
        'done',
        `Interrupted: no answer to the nudge${typed === undefined ? '' : `; its message was not typed (${typed})`}.`,
      ),
    };
  }

  /** Owed means NO send was attempted. Persist an uncertain send before IO so a crash cannot type it twice. */
  private async resumeWords(
    state: WardenRuntimeState,
    id: string,
    record: InterruptEpisode,
    write: Write,
  ): Promise<{ state: WardenRuntimeState; why?: string }> {
    const gated = await this.guard(id, 'message', record);
    if (gated !== undefined) {
      this.pausedAt.set(id, this.ports.nowMs());
      return { state, why: gated };
    }
    const intent: InterruptEpisode = { ...record, messaged: 'undelivered' };
    const sending = await this.put(state, id, intent, write);
    const typed = await this.words(id);
    const messaged: InterruptEpisode = { ...record, messaged: typed === undefined ? 'delivered' : 'undelivered' };
    const stored = await this.put(sending, id, messaged, write);
    return {
      state: typed === undefined ? stored : await this.tell(stored, id, messaged, 'words', write),
      ...(typed === undefined ? {} : { why: typed }),
    };
  }

  /** Types the resume words; answers why they were not DELIVERED (a failure, or Mailbox only queued them), or nothing. */
  private async words(id: string): Promise<string | undefined> {
    const send = this.ports.remedies.nudgeReceipt;
    if (send === undefined) return 'delivery of the words cannot be confirmed';
    try {
      const receipt = await send.call(this.ports.remedies, id, INTERRUPT_MESSAGE);
      return receipt.delivered ? undefined : 'Mailbox has not confirmed they were delivered';
    } catch (error) {
      return reasonOf(error);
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
    if (record.messaged === 'owed') return { state };
    if (record.messaged !== 'delivered') return { state: await this.tell(state, id, record, 'words', write) };
    if (!config.mayActAlone.kill) return { state: await this.tell(state, id, record, 'kept', write) };
    if ((record.stopAttempts ?? 0) >= MAX_ATTEMPTS) return { state: await this.tell(state, id, record, 'kept', write) };
    const early = await this.guard(id, 'stop', record);
    if (early !== undefined) return this.refused(state, id, 'stop', `Not stopped: ${early}.`);
    const requested = await this.put(state, id, { ...record, phase: 'stop-requested' }, write);
    const late = await this.guard(id, 'stop', record);
    if (late !== undefined) {
      const reverted = await this.put(requested, id, record, write);
      return this.refused(reverted, id, 'stop', `Not stopped: ${late}.`);
    }
    try {
      await this.ports.remedies.stop(id, LADDER_STOP_REASON);
    } catch (error) {
      const again = { ...record, stopAttempts: (record.stopAttempts ?? 0) + 1 };
      return this.failed(
        await this.put(requested, id, again, write),
        id,
        'stop',
        `The stop did not take: ${reasonOf(error)}.`,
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
        causeKey: `unanswered:${record.launch ?? ''}:${record.at}:${why === 'stopped'}`,
        cause: {
          kind: 'unanswered',
          stopped: why === 'stopped',
          ...(why === 'unconfirmed' ? { unconfirmed: true as const } : {}),
          ...(why === 'words' ? { wordsUndelivered: true as const } : {}),
        },
      })
      .catch((): LeadOutcome => 'unsent');
    if (outcome === 'unsent') return state;
    return await this.put(state, id, { ...record, told: true }, write);
  }

  private refused(state: WardenRuntimeState, id: string, action: 'interrupt' | 'stop', detail: string) {
    this.pausedAt.set(id, this.ports.nowMs());
    this.ports.journal.record('fleet.warden_ladder_held', { sessionId: id, action, detail });
    return { state, act: this.act(id, action, 'held', detail) };
  }

  private failed(state: WardenRuntimeState, id: string, action: 'interrupt' | 'stop', detail: string) {
    this.pausedAt.set(id, this.ports.nowMs());
    return { state, act: this.act(id, action, 'failed', detail) };
  }
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

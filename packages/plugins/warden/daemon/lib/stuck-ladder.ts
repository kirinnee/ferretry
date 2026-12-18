/**
 * THE STUCK LADDER, STEPS 3 AND 4 (Surfaces S3): interrupt a ferret that did not answer a nudge, then stop it when it
 * does not answer that either.
 *
 *   1 watch → 2 nudge → 3 interrupt → 4 stop
 *
 * Steps 1 and 2 are the liveness reflex (`liveness.ts`). This is what the monitor's events lead to once a ferret has been
 * nudged and still shows no strong life sign for its frozen time:
 *
 *   `interrupt`   the ferret is confirmed frozen after a nudge → press Escape, say "You looked stuck. Resume, or retry
 *                 the last step.", and WRITE `interruptedAt` before pressing anything (a daemon that dies between the
 *                 write and the key never interrupts the same ferret twice).
 *   `unanswered`  five minutes after the interrupt, still no strong life sign → stop it as the Warden and tell its lead,
 *                 once. `mayActAlone.kill` off: only the telling, never the stop.
 *   `answered`    a strong life sign came back, the ferret was stopped or finished, it declared a wait, or the owner took
 *                 it → the ladder is forgotten, so a later episode starts at step 1 again.
 *
 * NEVER ENTERS: a ferret the owner stopped or that is not working (the monitor only reports working ones), one in a
 * declared wait or waiting on its owner, an interactive one, one with something of the owner's open on it — an input, a
 * prompt, a dialog, a screen handed to them (`ownerHold`: Escape is typing, so it is refused there and fails closed) —
 * and, for the stop, one the owner stopped between the two steps.
 *
 * The record is durable (`state.interrupted`) and the monitor's tracks are not, so a restart between 3 and 4 neither
 * presses Escape again nor stops twice; the five minutes are counted from what the restarted monitor has itself seen.
 *
 * Total: nothing here throws at the caller. A refused or failed act is listed under Recent actions and retried after a
 * pause, and a refused interrupt never leads to a stop.
 */

import type { WardenConfig } from '../../contract/wire.ts';
import { INTERRUPT_MESSAGE } from './liveness.ts';
import type { LadderEvent } from './liveness-monitor.ts';
import type { LeadOutcome, TellLead } from './lead-teller.ts';
import type { WardenAction } from './protocol.ts';
import type { WardenRuntimeState } from './state.ts';
import { isoFromMs } from './time.ts';
import type { WardenRemedyPort } from './remedy.ts';

/** The reason a ladder stop is recorded with: what the ferret did not do. */
export const LADDER_STOP_REASON = 'no answer after a nudge and an interrupt';

/** How long an act that failed or was refused is left alone before the ladder tries it again. */
const RETRY_MS = 5 * 60_000;

export interface StuckLadderPorts {
  readonly remedies: Pick<WardenRemedyPort, 'interrupt' | 'nudge' | 'stop'>;
  /** Why the owner's hands are on this ferret, or `undefined`. A check that cannot be made answers a reason (fails closed). */
  ownerHold(sessionId: string): Promise<string | undefined>;
  /** Whether the ferret is still working: absent or answering `false` means the owner or the work has ended it. */
  working(sessionId: string): Promise<boolean>;
  readonly lead: TellLead;
  readonly journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  nowMs(): number;
}

/** What one pass over the events left: the state to keep, and the acts to list under Recent actions. */
export interface LadderPass {
  readonly state: WardenRuntimeState;
  readonly acts: readonly WardenAction[];
}

export class WardenStuckLadder {
  /** When each ferret's act was last refused or failed: not tried again for {@link RETRY_MS}. In memory — it only spares noise. */
  private readonly pausedAt = new Map<string, number>();
  /** The reports already handed to the teller this run (it dedupes durably too): a ferret that stays silent is told once, not every tick. */
  private readonly told = new Set<string>();
  /** The ferrets this run stopped (id and interrupt instant): a stop is never asked twice while the ferret is still on its way out. */
  private readonly stopped = new Set<string>();

  constructor(private readonly ports: StuckLadderPorts) {}

  async run(
    events: readonly LadderEvent[],
    config: WardenConfig,
    start: WardenRuntimeState,
    write: (state: WardenRuntimeState) => Promise<void>,
  ): Promise<LadderPass> {
    let state = start;
    const acts: WardenAction[] = [];
    for (const event of events) {
      const id = event.sessionId;
      const record = state.interrupted?.[id];
      if (event.kind === 'answered') {
        if (record !== undefined) state = await this.forget(state, id, write);
        this.pausedAt.delete(id);
        continue;
      }
      if (!config.enabled || this.paused(id)) continue;
      if (event.kind === 'interrupt') {
        if (record !== undefined || !config.mayActAlone.nudge) continue;
        const done = await this.interrupt(state, id, write);
        state = done.state;
        if (done.act !== undefined) acts.push(done.act);
        continue;
      }
      if (record === undefined) continue;
      const done = await this.unanswered(state, id, record.at, config);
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

  private async forget(
    state: WardenRuntimeState,
    id: string,
    write: (state: WardenRuntimeState) => Promise<void>,
  ): Promise<WardenRuntimeState> {
    const { [id]: _gone, ...rest } = state.interrupted ?? {};
    const next = { ...state, interrupted: rest };
    await write(next);
    return next;
  }

  /** Step 3. The record is written FIRST; an interrupt that is refused or fails takes it back, so no stop can follow it. */
  private async interrupt(
    state: WardenRuntimeState,
    id: string,
    write: (state: WardenRuntimeState) => Promise<void>,
  ): Promise<{ state: WardenRuntimeState; act?: WardenAction }> {
    const held = await this.ports.ownerHold(id).catch(() => 'whether the owner holds it could not be read');
    if (held !== undefined) return this.refused(state, id, 'interrupt', `Not interrupted: ${held}.`);
    if (!(await this.ports.working(id).catch(() => false))) return { state };
    const at = isoFromMs(this.ports.nowMs());
    const recorded = { ...state, interrupted: { ...state.interrupted, [id]: { at } } };
    await write(recorded);
    try {
      await this.ports.remedies.interrupt(id);
    } catch (error) {
      await this.forget(recorded, id, write);
      return this.failed(state, id, 'interrupt', `The interrupt did not take: ${reasonOf(error)}.`);
    }
    // The key was pressed: the ladder stands whether or not the words could be typed after it.
    const typed = await this.ports.remedies.nudge(id, INTERRUPT_MESSAGE).then(
      () => undefined,
      (error: unknown) => reasonOf(error),
    );
    this.ports.journal.record('fleet.warden_interrupted', { sessionId: id });
    return {
      state: recorded,
      act: this.act(
        id,
        'interrupt',
        'done',
        `Interrupted: no answer to the nudge${typed === undefined ? '' : `; its message was not typed (${typed})`}.`,
      ),
    };
  }

  /** Step 4: five quiet minutes after the interrupt. The lead is told once whatever happens; the stop needs `mayActAlone.kill`. */
  private async unanswered(
    state: WardenRuntimeState,
    id: string,
    interruptedAt: string,
    config: WardenConfig,
  ): Promise<{ state: WardenRuntimeState; act?: WardenAction }> {
    if (!config.mayActAlone.kill) {
      await this.tell(id, interruptedAt, false);
      return { state };
    }
    const stopKey = `${id}:${interruptedAt}`;
    if (this.stopped.has(stopKey)) return { state };
    const held = await this.ports.ownerHold(id).catch(() => 'whether the owner holds it could not be read');
    if (held !== undefined) return this.refused(state, id, 'stop', `Not stopped: ${held}.`);
    if (!(await this.ports.working(id).catch(() => false))) return { state };
    try {
      await this.ports.remedies.stop(id, LADDER_STOP_REASON);
    } catch (error) {
      return this.failed(state, id, 'stop', `The stop did not take: ${reasonOf(error)}.`);
    }
    this.stopped.add(stopKey);
    this.ports.journal.record('fleet.warden_ladder_stopped', { sessionId: id });
    await this.tell(id, interruptedAt, true);
    // The ferret is stopped: the next look finds it gone and the monitor reports it answered, which forgets the record.
    return { state, act: this.act(id, 'stop', 'done', `Stopped: ${LADDER_STOP_REASON}.`) };
  }

  /** One message to the lead (or the owner's quiet notice when it has none), deduplicated by the teller per ferret and cause. */
  private async tell(id: string, interruptedAt: string, stopped: boolean): Promise<void> {
    const key = `${id}:${interruptedAt}:${stopped}`;
    if (this.told.has(key)) return;
    const outcome = await this.ports
      .lead({ sessionId: id, causeKey: `unanswered:${interruptedAt}`, cause: { kind: 'unanswered', stopped } })
      .catch((): LeadOutcome => 'unsent');
    if (outcome !== 'unsent') this.told.add(key);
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

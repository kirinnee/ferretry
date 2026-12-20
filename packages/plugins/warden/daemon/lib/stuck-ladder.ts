/** One durable recovery episode, one attempt per action, and a shared rolling restart budget. */
import type { WardenConfig } from '../../contract/wire.ts';
import { INTERRUPT_MESSAGE } from './liveness.ts';
import type { LadderEvent } from './liveness-monitor.ts';
import type { TellLead } from './lead-teller.ts';
import type { WardenAction } from './protocol.ts';
import type { InterruptEpisode, WardenRuntimeState } from './state.ts';
import { isoFromMs } from './time.ts';
import { WARDEN_SWEEP_ORIGIN, type WardenRemedyPort, type WardenRestartResult } from './remedy.ts';
import { clampRetry, clampRestarts, recordTry, restartAllowed, withRestart, waitLeftMs } from './fix-ladder.ts';
import { runLadderNudge, settleNudges } from './fix-ladder-nudge.ts';
export const LADDER_STOP_REASON = 'no answer after a nudge and an interrupt';
export type LadderAct = 'nudge' | 'interrupt' | 'message' | 'restart' | 'stop';
export interface StuckLadderPorts {
  readonly remedies: Pick<WardenRemedyPort, 'interrupt' | 'nudgeReceipt' | 'nudgeStatus' | 'restartIf' | 'stop'>;
  gate(id: string, act: LadderAct, episode?: InterruptEpisode): Promise<string | undefined>;
  /** Actual Ferrets runner handle, also used by conditional stop/restart. */
  launch(id: string): Promise<string | undefined>;
  ended(id: string): Promise<'ended' | 'live' | 'unknown'>;
  present?(id: string): Promise<boolean>;
  readonly stop?: (id: string, reason: string, episode: InterruptEpisode) => Promise<void>;
  readonly lead: TellLead;
  readonly journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  nowMs(): number;
}
export interface LadderPass {
  readonly state: WardenRuntimeState;
  readonly acts: readonly WardenAction[];
}
type Write = (state: WardenRuntimeState) => Promise<void>;
type Why = NonNullable<InterruptEpisode['leadOwed']>;
type Pass = { state: WardenRuntimeState; act?: WardenAction };
export class WardenStuckLadder {
  constructor(private readonly ports: StuckLadderPorts) {}
  async run(
    events: readonly LadderEvent[],
    config: WardenConfig,
    start: WardenRuntimeState,
    write: Write,
  ): Promise<LadderPass> {
    const acts: WardenAction[] = [];
    const answered = new Set(events.filter(e => e.kind === 'answered').map(e => e.sessionId));
    let state = await this.clock(start, write);
    state = await this.reconcile(state, write);
    if (config.enabled) {
      // Debts are settled before clearing recovered episodes. Acceptance by the existing durable outbox is enough.
      state = await settleNudges(this.ports, state, write, answered);
      state = await this.settle(state, acts, write, config.mayActAlone.nudge, answered);
    }
    for (const event of events) {
      const id = event.sessionId;
      if (event.kind === 'answered') {
        state = await this.close(state, id, write);
        continue;
      }
      if (!config.enabled || this.paused(id, state)) continue;
      const record = state.interrupted?.[id];
      if (record?.closed || record?.told || record?.leadOwed) continue;
      let done: Pass | undefined;
      if (event.kind === 'interrupt' && config.mayActAlone.nudge) done = await this.interrupt(state, id, write);
      else if (event.kind === 'unanswered' && record?.phase === 'pressed')
        done = await this.unanswered(state, id, record, config, write);
      if (done !== undefined) {
        state = done.state;
        if (done.act !== undefined) acts.push(done.act);
      }
    }
    state = await this.prune(state, write);
    return { state, acts };
  }
  async nudge(id: string, state: WardenRuntimeState, write: Write, message?: string, cause?: 'loop') {
    return await runLadderNudge(this.ports, id, await this.clock(state, write), write, message, cause);
  }
  private paused(id: string, state: WardenRuntimeState) {
    return waitLeftMs(state.ladderRetries?.[id], this.ports.nowMs()) > 0;
  }
  private async clock(state: WardenRuntimeState, write: Write): Promise<WardenRuntimeState> {
    const now = this.ports.nowMs();
    const next = {
      ...state,
      ladderRetries: Object.fromEntries(
        Object.entries(state.ladderRetries ?? {}).map(([id, row]) => [id, clampRetry(row, now)]),
      ),
      ladderRestarts: Object.fromEntries(
        Object.entries(state.ladderRestarts ?? {}).map(([id, rows]) => [id, clampRestarts(rows, now)]),
      ),
    };
    if (
      JSON.stringify(next.ladderRetries) !== JSON.stringify(state.ladderRetries ?? {}) ||
      JSON.stringify(next.ladderRestarts) !== JSON.stringify(state.ladderRestarts ?? {})
    )
      await write(next);
    return next;
  }
  private act(
    id: string,
    action: 'interrupt' | 'restart' | 'stop',
    outcome: 'done' | 'held' | 'failed',
    detail: string,
  ): WardenAction {
    return { at: isoFromMs(this.ports.nowMs()), sessionId: id, action, outcome, by: 'warden', actor: 'auto', detail };
  }
  private async put(
    state: WardenRuntimeState,
    id: string,
    row: InterruptEpisode,
    write: Write,
  ): Promise<WardenRuntimeState> {
    const next = { ...state, interrupted: { ...state.interrupted, [id]: row } };
    await write(next);
    return next;
  }
  private async close(state: WardenRuntimeState, id: string, write: Write, moved = false) {
    let row = state.interrupted?.[id];
    if (row?.phase === 'stopped' && row.told === true && !moved) return state;
    // An interrupted effect can have happened, even if a later launch or real progress ended the silence.
    if (row?.phase === 'intended' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'unconfirmed' };
    if (row?.phase === 'restart-requested' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'restart-unknown' };
    if (row?.phase === 'stop-requested' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'kept' };
    if (row?.phase === 'stopped' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'stopped' };
    if (row?.phase === 'pressed' && row.messaged === 'undelivered' && !row.told)
      row = { ...row, leadOwed: row.leadOwed ?? 'words' };
    const { [id]: _row, ...rows } = state.interrupted ?? {};
    const { [id]: nudge, ...nudges } = state.ladderNudges ?? {};
    const { [id]: _retry, ...retries } = state.ladderRetries ?? {};
    const next = {
      ...state,
      interrupted: { ...rows, ...(row?.leadOwed !== undefined && !row.told ? { [id]: { ...row, closed: true } } : {}) },
      ladderNudges: { ...nudges, ...(nudge?.leadOwed && !nudge.told ? { [id]: { ...nudge, closed: true } } : {}) },
      ladderRetries: retries,
    };
    await write(next);
    return next;
  }
  private async reconcile(start: WardenRuntimeState, write: Write) {
    let state = start;
    for (const [id, row] of Object.entries(start.interrupted ?? {})) {
      if (row.closed) continue;
      const launch = await this.ports.launch(id).catch(() => undefined);
      if (row.launch === undefined || (launch !== undefined && launch !== row.launch))
        state = await this.close(state, id, write, true);
    }
    for (const [id, row] of Object.entries(start.ladderNudges ?? {})) {
      if (row.closed || state.interrupted?.[id] !== undefined) continue;
      const launch = await this.ports.launch(id).catch(() => undefined);
      if (launch !== undefined && launch !== row.launch) state = await this.close(state, id, write);
    }
    return state;
  }
  private async settle(
    state: WardenRuntimeState,
    acts: WardenAction[],
    write: Write,
    nudgeAllowed: boolean,
    answered: ReadonlySet<string>,
  ) {
    let next = state;
    for (const [id, initial] of Object.entries(state.interrupted ?? {})) {
      let row = initial;
      if (row.told) continue;
      if (row.leadOwed !== undefined) {
        next = await this.tell(next, id, row, row.leadOwed, write);
        continue;
      }
      if (row.closed) continue;
      if (row.phase === 'intended') {
        next = await this.tell(next, id, row, 'unconfirmed', write);
        continue;
      }
      if (row.phase === 'restart-requested') {
        next = await this.tell(next, id, row, 'restart-unknown', write);
        continue;
      }
      if (row.phase === 'stop-requested') {
        const ended = await this.ports.ended(id).catch(() => 'unknown' as const);
        if (ended === 'unknown') continue;
        row =
          ended === 'ended'
            ? { ...row, phase: 'stopped', stopResult: `Stopped: ${LADDER_STOP_REASON}.` }
            : { ...row, phase: 'pressed', stopAttempts: (row.stopAttempts ?? 0) + 1 };
        next = await this.put(next, id, row, write);
        if (ended === 'ended') acts.push(this.act(id, 'stop', 'done', row.stopResult ?? 'Stopped.'));
      }
      if (row.phase === 'stopped') next = await this.tell(next, id, row, 'stopped', write);
      else if (row.phase === 'pressed' && row.messaged === 'owed') {
        if (nudgeAllowed && !answered.has(id) && !this.paused(id, next))
          next = (await this.resumeWords(next, id, row, write)).state;
      } else if (row.phase === 'pressed' && row.messaged !== 'delivered')
        next = await this.tell(next, id, row, 'words', write);
    }
    return next;
  }
  private async interrupt(state: WardenRuntimeState, id: string, write: Write): Promise<Pass> {
    if (state.interrupted?.[id] !== undefined) return { state };
    const early = await this.guard(id, 'interrupt');
    if (early !== undefined) return await this.refused(state, id, 'interrupt', `Not interrupted: ${early}.`, write);
    const launch = await this.ports.launch(id).catch(() => undefined);
    if (launch === undefined)
      return await this.refused(state, id, 'interrupt', 'Not interrupted: its launch could not be told.', write);
    const nudge = state.ladderNudges?.[id],
      at = isoFromMs(this.ports.nowMs());
    const intent: InterruptEpisode = {
      at,
      episode: nudge?.at ?? at,
      launch,
      phase: 'intended',
      attempts: 1,
      ...(nudge?.cause === undefined ? {} : { cause: nudge.cause }),
      ...(nudge?.cause === 'loop' && nudge.message !== undefined ? { message: nudge.message } : {}),
    };
    const recorded = await this.put(state, id, intent, write);
    const late = await this.guard(id, 'interrupt', intent);
    if (late !== undefined) {
      const { [id]: _intent, ...rest } = recorded.interrupted ?? {};
      return await this.refused(
        { ...recorded, interrupted: rest },
        id,
        'interrupt',
        `Not interrupted: ${late}.`,
        write,
      );
    }
    try {
      if (!(await this.ports.remedies.interrupt(id)).pressed)
        return await this.failed(recorded, id, 'interrupt', 'Escape was not confirmed pressed.', write);
    } catch (error) {
      return await this.failed(recorded, id, 'interrupt', `The interrupt is unconfirmed: ${reasonOf(error)}.`, write);
    }
    const row: InterruptEpisode = {
      ...intent,
      phase: 'pressed',
      pressedAt: isoFromMs(this.ports.nowMs()),
      lastActAt: isoFromMs(this.ports.nowMs()),
      messaged: 'owed',
    };
    const next = await this.put(recorded, id, row, write);
    const resumed = await this.resumeWords(next, id, row, write);
    this.ports.journal.record('fleet.warden_interrupted', { sessionId: id });
    return {
      state: resumed.state,
      act: this.act(id, 'interrupt', 'done', 'Interrupted after the nudge; resume words are recorded separately.'),
    };
  }
  private async resumeWords(
    state: WardenRuntimeState,
    id: string,
    row: InterruptEpisode,
    write: Write,
  ): Promise<{ state: WardenRuntimeState; why?: string }> {
    const early = await this.guard(id, 'message', row);
    if (early !== undefined) {
      const held = await this.refused(state, id, 'interrupt', early, write);
      return { state: held.state, why: early };
    }
    const sendId = row.messageSendId ?? `warden-resume:${id}:${row.episode ?? row.at}:try-1`;
    const intent = { ...row, messageSendId: sendId, messaged: 'undelivered' as const };
    const sending = await this.put(state, id, intent, write);
    // This last gate is after the durable write; no unrelated await separates it from the send.
    const late = await this.guard(id, 'message', row);
    if (late !== undefined) {
      const reverted = await this.put(sending, id, row, write);
      return { state: (await this.refused(reverted, id, 'interrupt', late, write)).state, why: late };
    }
    let why: string | undefined;
    try {
      const receipt = await this.ports.remedies.nudgeReceipt?.(id, row.message ?? INTERRUPT_MESSAGE, sendId);
      if (receipt?.delivered !== true) why = 'Mailbox has not confirmed the resume words were delivered';
    } catch (error) {
      why = reasonOf(error);
    }
    const record: InterruptEpisode = {
      ...intent,
      messaged: why === undefined ? 'delivered' : 'undelivered',
      ...(why === undefined
        ? { lastActAt: isoFromMs(this.ports.nowMs()), pressedAt: isoFromMs(this.ports.nowMs()) }
        : {}),
    };
    const stored = await this.put(sending, id, record, write);
    return {
      state: why === undefined ? stored : await this.tell(stored, id, record, 'words', write),
      ...(why === undefined ? {} : { why }),
    };
  }
  private async unanswered(
    state: WardenRuntimeState,
    id: string,
    row: InterruptEpisode,
    config: WardenConfig,
    write: Write,
  ): Promise<Pass> {
    if (row.messaged === 'owed') return { state };
    if (row.messaged !== 'delivered') return { state: await this.tell(state, id, row, 'words', write) };
    if (
      config.mayActAlone.restart &&
      this.ports.remedies.restartIf !== undefined &&
      restartAllowed(state.ladderRestarts?.[id], this.ports.nowMs())
    )
      return await this.restart(state, id, row, write);
    if (!config.mayActAlone.kill || (row.stopAttempts ?? 0) >= 2)
      return { state: await this.tell(state, id, row, 'kept', write) };
    const early = await this.guard(id, 'stop', row);
    if (early !== undefined) return await this.refused(state, id, 'stop', `Not stopped: ${early}.`, write);
    const requested = await this.put(state, id, { ...row, phase: 'stop-requested' }, write);
    const late = await this.guard(id, 'stop', row);
    if (late !== undefined)
      return await this.refused(await this.put(requested, id, row, write), id, 'stop', `Not stopped: ${late}.`, write);
    try {
      if (this.ports.stop !== undefined) await this.ports.stop(id, LADDER_STOP_REASON, row);
      else await this.ports.remedies.stop(id, LADDER_STOP_REASON);
    } catch (error) {
      return await this.failed(
        await this.put(requested, id, { ...row, stopAttempts: (row.stopAttempts ?? 0) + 1 }, write),
        id,
        'stop',
        `The stop did not take: ${reasonOf(error)}.`,
        write,
      );
    }
    const stopped = { ...row, phase: 'stopped' as const, stopResult: `Stopped: ${LADDER_STOP_REASON}.` };
    const done = await this.put(requested, id, stopped, write);
    this.ports.journal.record('fleet.warden_ladder_stopped', { sessionId: id });
    return {
      state: await this.tell(done, id, stopped, 'stopped', write),
      act: this.act(id, 'stop', 'done', stopped.stopResult),
    };
  }
  /** Investigation verdicts use the same expected launch, live gate and budget, never the bare restart remedy. */
  async restartReviewed(
    id: string,
    launch: string | undefined,
    message: string | undefined,
    start: WardenRuntimeState,
    write: Write,
  ): Promise<Pass> {
    const state = await this.clock(start, write);
    if (
      launch === undefined ||
      state.interrupted?.[id] !== undefined ||
      this.paused(id, state) ||
      !restartAllowed(state.ladderRestarts?.[id], this.ports.nowMs())
    )
      return { state };
    const at = isoFromMs(this.ports.nowMs());
    return await this.restart(
      state,
      id,
      {
        at,
        episode: at,
        launch,
        phase: 'pressed',
        messaged: 'delivered',
        source: 'report',
        ...(message === undefined ? {} : { message }),
      },
      write,
    );
  }
  private async restart(state: WardenRuntimeState, id: string, row: InterruptEpisode, write: Write): Promise<Pass> {
    const door = this.ports.remedies.restartIf;
    if (door === undefined || row.launch === undefined) return { state };
    const early = await this.guard(id, 'restart', row);
    if (early !== undefined) return await this.refused(state, id, 'restart', `Not restarted: ${early}.`, write);
    const at = isoFromMs(this.ports.nowMs()),
      oldCounts = state.ladderRestarts;
    const intent: InterruptEpisode = { ...row, phase: 'restart-requested', restartAt: at, lastActAt: at };
    let recorded = await this.put(
      { ...state, ladderRestarts: { ...oldCounts, [id]: withRestart(oldCounts?.[id], this.ports.nowMs()) } },
      id,
      intent,
      write,
    );
    const rollback = async () => {
      recorded = { ...recorded, ladderRestarts: oldCounts };
      if (row.source !== 'report') return await this.put(recorded, id, row, write);
      const { [id]: _intent, ...rest } = recorded.interrupted ?? {};
      const next = { ...recorded, interrupted: rest };
      await write(next);
      return next;
    };
    const late = await this.guard(id, 'restart', row);
    if (late !== undefined)
      return await this.refused(await rollback(), id, 'restart', `Not restarted: ${late}.`, write);
    let result: WardenRestartResult;
    try {
      result = await door.call(
        this.ports.remedies,
        id,
        row.source === 'report' ? row.message : (row.message ?? INTERRUPT_MESSAGE),
        WARDEN_SWEEP_ORIGIN,
        row.launch,
        async () => (await this.guard(id, 'restart', row)) === undefined,
      );
    } catch (error) {
      result = { kind: 'unknown' as const, reason: reasonOf(error) };
    }
    if (result.kind === 'refused')
      return await this.refused(await rollback(), id, 'restart', `Not restarted: ${result.reason}.`, write);
    if (result.kind !== 'restarted' || !result.launch || result.launch === row.launch) {
      return {
        state: await this.tell(
          recorded,
          id,
          intent,
          result.kind === 'stopped' ? 'restart-stopped' : 'restart-unknown',
          write,
        ),
        act: this.act(
          id,
          'restart',
          'failed',
          result.kind === 'restarted' ? 'The restart returned no new launch of its own.' : result.reason,
        ),
      };
    }
    if (row.source === 'report') {
      const { [id]: _intent, ...rest } = recorded.interrupted ?? {};
      recorded = { ...recorded, interrupted: rest };
      await write(recorded);
    } else {
      const doneAt = isoFromMs(this.ports.nowMs());
      const restarted: InterruptEpisode = {
        ...row,
        at: doneAt,
        launch: result.launch,
        phase: 'pressed',
        lastActAt: doneAt,
        pressedAt: doneAt,
        messaged: result.carried ? 'delivered' : 'undelivered',
      };
      recorded = await this.put(recorded, id, restarted, write);
      if (!result.carried) recorded = await this.tell(recorded, id, restarted, 'words', write);
    }
    return {
      state: recorded,
      act: this.act(id, 'restart', 'done', 'Restarted through the guarded door under the rolling budget.'),
    };
  }
  private async guard(id: string, act: LadderAct, row?: InterruptEpisode) {
    return await this.ports.gate(id, act, row).catch(() => 'the final check could not be made');
  }
  private async tell(state: WardenRuntimeState, id: string, row: InterruptEpisode, why: Why, write: Write) {
    if (row.told) return state;
    const owed = { ...row, leadOwed: row.leadOwed ?? why };
    let next = await this.put(state, id, owed, write);
    const cause = owed.leadOwed;
    const outcome = await this.ports
      .lead({
        sessionId: id,
        causeKey: `unanswered:${row.episode ?? row.at}:${cause}`,
        cause: {
          kind: 'unanswered',
          stopped: cause === 'stopped',
          ...(cause === 'unconfirmed' ? { unconfirmed: true as const } : {}),
          ...(cause === 'words' ? { wordsUndelivered: true as const } : {}),
          ...(cause === 'restart-unknown' || cause === 'restart-stopped'
            ? { restart: cause === 'restart-stopped' ? ('stopped' as const) : ('unknown' as const) }
            : {}),
          ...(row.cause === 'loop' ? { loop: true as const } : {}),
        },
      })
      .catch(() => 'unsent' as const);
    if (outcome !== 'unsent') next = await this.put(next, id, { ...owed, told: true }, write);
    return next;
  }
  private async refused(
    state: WardenRuntimeState,
    id: string,
    action: 'interrupt' | 'restart' | 'stop',
    detail: string,
    write: Write,
  ): Promise<Pass> {
    this.ports.journal.record('fleet.warden_ladder_held', { sessionId: id, action, detail });
    return await this.delayed(state, id, action, 'held', detail, write);
  }
  private async failed(
    state: WardenRuntimeState,
    id: string,
    action: 'interrupt' | 'restart' | 'stop',
    detail: string,
    write: Write,
  ): Promise<Pass> {
    return await this.delayed(state, id, action, 'failed', detail, write);
  }
  private async delayed(
    state: WardenRuntimeState,
    id: string,
    action: 'interrupt' | 'restart' | 'stop',
    outcome: 'held' | 'failed',
    detail: string,
    write: Write,
  ): Promise<Pass> {
    const next = {
      ...state,
      ladderRetries: { ...state.ladderRetries, [id]: recordTry(state.ladderRetries?.[id], this.ports.nowMs()) },
    };
    await write(next);
    return { state: next, act: this.act(id, action, outcome, detail) };
  }
  private async prune(state: WardenRuntimeState, write: Write) {
    if (this.ports.present === undefined) return state;
    let next = state;
    const ids = new Set([
      ...Object.keys(state.ladderRetries ?? {}),
      ...Object.keys(state.ladderRestarts ?? {}),
      ...Object.keys(state.interrupted ?? {}),
      ...Object.keys(state.ladderNudges ?? {}),
    ]);
    for (const id of ids) {
      if (await this.ports.present(id).catch(() => true)) continue;
      next = await this.close(next, id, write, true);
      const row = next.interrupted?.[id],
        nudge = next.ladderNudges?.[id];
      if ((row?.leadOwed !== undefined && !row.told) || (nudge?.leadOwed && !nudge.told)) continue;
      const { [id]: _count, ...counts } = next.ladderRestarts ?? {};
      next = { ...next, ladderRestarts: counts };
      await write(next);
    }
    return next;
  }
}
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One durable recovery episode, one attempt per action, and a shared rolling restart budget. */
import type { WardenConfig } from '../../contract/wire.ts';
import { INTERRUPT_MESSAGE } from './liveness.ts';
import type { LadderEvent } from './liveness-monitor.ts';
import type { TellLead } from './lead-teller.ts';
import type { WardenAction } from './protocol.ts';
import type { InterruptEpisode, WardenRuntimeState } from './state.ts';
import { isoFromMs } from './time.ts';
import { type WardenRemedyPort } from './remedy.ts';
import { clampRetry, clampRestarts, recordTry, restartAllowed, withRestart, waitLeftMs } from './fix-ladder.ts';
import { runLadderNudge, settleNudges } from './fix-ladder-nudge.ts';
export const LADDER_STOP_REASON = 'no answer after a nudge and an interrupt';
export type LadderAct = 'nudge' | 'interrupt' | 'message' | 'restart' | 'stop';
/** A gate also accepts a not-yet-persisted nudge proof. Recovery rows themselves are strict. */
export type LadderProof = Pick<InterruptEpisode, 'at' | 'launch'> & Partial<Omit<InterruptEpisode, 'at' | 'launch'>>;
export interface StuckLadderPorts {
  readonly remedies: Pick<WardenRemedyPort, 'interrupt' | 'nudgeReceipt' | 'nudgeStatus' | 'stop'>;
  gate(id: string, act: LadderAct, episode?: LadderProof): Promise<string | undefined>;
  /** Actual Ferrets runner handle, also used by conditional stop/restart. */
  launch(id: string): Promise<string | undefined>;
  ended(id: string): Promise<'ended' | 'live' | 'unknown'>;
  present(id: string): Promise<boolean>;
  readonly stop: (id: string, reason: string, episode: InterruptEpisode, act: 'restart' | 'stop') => Promise<boolean>;
  /** Cheap current start prerequisites, before stopping and immediately before starting. */
  startCheck(id: string): Promise<string | undefined>;
  /** Current state plus the latest structured cause, only on a fully readable cause ledger. */
  stopped(id: string, since: string): Promise<{ state: 'live' | 'stopped' | 'unknown'; cause?: string }>;
  /** One ordinary resume. Never sends a second message to an already-running ferret. */
  start(id: string, message: string | undefined): Promise<{ kind: 'started' | 'running' | 'failed'; reason?: string }>;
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
type StopReading = Awaited<ReturnType<StuckLadderPorts['stopped']>>;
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
      state = await this.settle(state, acts, write, answered);
    }
    for (const event of events) {
      const id = event.sessionId;
      if (event.kind === 'answered') {
        state = await this.close(state, id, write);
        continue;
      }
      if (!config.enabled || this.paused(id, state)) continue;
      const record = state.recoveryEpisodes?.[id];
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
    return waitLeftMs(state.recoveryDelays?.[id], this.ports.nowMs()) > 0;
  }
  private async clock(state: WardenRuntimeState, write: Write): Promise<WardenRuntimeState> {
    const now = this.ports.nowMs();
    const next = {
      ...state,
      ...(state.recoveryEpisodes === undefined
        ? {}
        : {
            recoveryEpisodes: Object.fromEntries(
              Object.entries(state.recoveryEpisodes).map(([id, row]) => [
                id,
                {
                  ...row,
                  ...(row.restartAt !== undefined && Date.parse(row.restartAt) > now
                    ? { restartAt: isoFromMs(now) }
                    : {}),
                },
              ]),
            ),
          }),
      recoveryDelays: Object.fromEntries(
        Object.entries(state.recoveryDelays ?? {}).map(([id, row]) => [id, clampRetry(row, now)]),
      ),
      recoveryRestarts: Object.fromEntries(
        Object.entries(state.recoveryRestarts ?? {}).map(([id, rows]) => [id, clampRestarts(rows, now)]),
      ),
    };
    if (
      JSON.stringify(next.recoveryEpisodes) !== JSON.stringify(state.recoveryEpisodes) ||
      JSON.stringify(next.recoveryDelays) !== JSON.stringify(state.recoveryDelays ?? {}) ||
      JSON.stringify(next.recoveryRestarts) !== JSON.stringify(state.recoveryRestarts ?? {})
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
    const next = { ...state, recoveryEpisodes: { ...state.recoveryEpisodes, [id]: row } };
    await write(next);
    return next;
  }
  private async close(state: WardenRuntimeState, id: string, write: Write, moved = false) {
    let row = state.recoveryEpisodes?.[id];
    if (row?.phase === 'stopped' && row.told === true && !moved) return state;
    // An interrupted effect can have happened, even if a later launch or real progress ended the silence.
    if (row?.phase === 'intended' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'unconfirmed' };
    if (
      row?.phase === 'restarting' &&
      !moved &&
      !row.told &&
      (await this.ports.ended(id).catch(() => 'unknown' as const)) !== 'live'
    )
      row = { ...row, leadOwed: row.leadOwed ?? 'restart-unknown' };
    if (row?.phase === 'resume-requested' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'restart-unknown' };
    if (row?.phase === 'stop-requested' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'kept' };
    if (row?.phase === 'stopped' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'stopped' };
    if (row?.phase === 'pressed' && row.messaged === 'undelivered' && !row.told)
      row = { ...row, leadOwed: row.leadOwed ?? 'words' };
    const { [id]: _row, ...rows } = state.recoveryEpisodes ?? {};
    const { [id]: nudge, ...nudges } = state.recoveryNotes ?? {};
    const { [id]: _retry, ...retries } = state.recoveryDelays ?? {};
    const next = {
      ...state,
      recoveryEpisodes: {
        ...rows,
        ...(row?.leadOwed !== undefined && !row.told ? { [id]: { ...row, closed: true } } : {}),
      },
      recoveryNotes: { ...nudges, ...(nudge?.leadOwed && !nudge.told ? { [id]: { ...nudge, closed: true } } : {}) },
      recoveryDelays: retries,
    };
    await write(next);
    return next;
  }
  private async reconcile(start: WardenRuntimeState, write: Write) {
    let state = start;
    for (const [id, row] of Object.entries(start.recoveryEpisodes ?? {})) {
      if (row.closed) continue;
      const launch = await this.ports.launch(id).catch(() => undefined);
      if (launch !== undefined && launch !== row.launch) state = await this.close(state, id, write, true);
    }
    for (const [id, row] of Object.entries(start.recoveryNotes ?? {})) {
      if (row.closed || state.recoveryEpisodes?.[id] !== undefined) continue;
      const launch = await this.ports.launch(id).catch(() => undefined);
      if (launch !== undefined && launch !== row.launch) state = await this.close(state, id, write);
    }
    return state;
  }
  private async settle(state: WardenRuntimeState, acts: WardenAction[], write: Write, closing: ReadonlySet<string>) {
    let next = state;
    for (const [id, initial] of Object.entries(state.recoveryEpisodes ?? {})) {
      let row = initial;
      if (row.told) continue;
      if (row.leadOwed !== undefined) {
        next = await this.tell(next, id, row, row.leadOwed, write);
        continue;
      }
      if (row.closed || closing.has(id)) continue;
      if (row.phase === 'intended') {
        next = await this.tell(next, id, row, 'unconfirmed', write);
        continue;
      }
      if (row.phase === 'restarting') {
        const pass = await this.startStopped(next, id, row, write);
        next = pass.state;
        if (pass.act !== undefined) acts.push(pass.act);
        continue;
      }
      if (row.phase === 'resume-requested') {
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
      else if (row.phase === 'pressed' && row.messaged !== 'delivered')
        next = await this.tell(next, id, row, 'words', write);
    }
    return next;
  }
  private async interrupt(state: WardenRuntimeState, id: string, write: Write): Promise<Pass> {
    if (state.recoveryEpisodes?.[id] !== undefined) return { state };
    const nudge = state.recoveryNotes?.[id];
    const early = await this.guard(
      id,
      'interrupt',
      nudge?.cause === 'loop' ? { at: nudge.at, launch: nudge.launch, cause: 'loop', phase: 'intended' } : undefined,
    );
    if (early !== undefined) return await this.refused(state, id, 'interrupt', `Not interrupted: ${early}.`, write);
    const launch = await this.ports.launch(id).catch(() => undefined);
    if (launch === undefined)
      return await this.refused(state, id, 'interrupt', 'Not interrupted: its launch could not be told.', write);
    const at = isoFromMs(this.ports.nowMs());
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
      const { [id]: _intent, ...rest } = recorded.recoveryEpisodes ?? {};
      return await this.refused(
        { ...recorded, recoveryEpisodes: rest },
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
    const confirmed: InterruptEpisode = {
      ...intent,
      phase: 'pressed',
      pressedAt: isoFromMs(this.ports.nowMs()),
      lastActAt: isoFromMs(this.ports.nowMs()),
    };
    const state2 = await this.put(recorded, id, confirmed, write);
    const gated = await this.guard(id, 'message', confirmed);
    const typed = gated !== undefined ? gated : await this.words(id);
    const messaged: InterruptEpisode = {
      ...confirmed,
      messaged: typed === undefined ? 'delivered' : 'undelivered',
      ...(typed === undefined ? { lastActAt: isoFromMs(this.ports.nowMs()) } : {}),
    };
    const state3 = await this.put(state2, id, messaged, write);
    this.ports.journal.record('fleet.warden_interrupted', { sessionId: id });
    return {
      state: typed === undefined ? state3 : await this.tell(state3, id, messaged, 'words', write),
      act: this.act(
        id,
        'interrupt',
        'done',
        `Interrupted: no answer to the nudge${typed === undefined ? '' : `; its message was not typed (${typed})`}.`,
      ),
    };
  }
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
  private async unanswered(
    state: WardenRuntimeState,
    id: string,
    row: InterruptEpisode,
    config: WardenConfig,
    write: Write,
  ): Promise<Pass> {
    if (row.messaged !== 'delivered') return { state: await this.tell(state, id, row, 'words', write) };
    if (config.mayActAlone.restart && restartAllowed(state.recoveryRestarts?.[id], this.ports.nowMs()))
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
      {
        if (!(await this.ports.stop(id, LADDER_STOP_REASON, row, 'stop')))
          throw Error('the conditional stop was refused');
      }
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
    if (launch === undefined || state.recoveryEpisodes?.[id] !== undefined || this.paused(id, state)) return { state };
    if ((await this.ports.launch(id).catch(() => undefined)) !== launch) return { state };
    const at = isoFromMs(this.ports.nowMs());
    if (!restartAllowed(state.recoveryRestarts?.[id], this.ports.nowMs()))
      return {
        state: await this.tell(
          state,
          id,
          {
            at,
            episode: at,
            launch,
            phase: 'pressed',
            messaged: 'delivered',
            source: 'report',
            restartWhy: 'the per-ferret budget of three restarts in thirty minutes is spent',
          },
          'restart-refused',
          write,
        ),
      };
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
    const preflight = await this.ports.startCheck(id).catch(() => 'start prerequisites could not be read');
    if (preflight !== undefined)
      return { state: await this.tell(state, id, { ...row, restartWhy: preflight }, 'restart-refused', write) };
    const early = await this.guard(id, 'restart', row);
    if (early !== undefined) return await this.refused(state, id, 'restart', `Not restarted: ${early}.`, write);
    const at = isoFromMs(this.ports.nowMs()),
      oldCounts = state.recoveryRestarts;
    const intent: InterruptEpisode = { ...row, phase: 'restarting', restartAt: at, lastActAt: at };
    const recorded = await this.put(
      { ...state, recoveryRestarts: { ...oldCounts, [id]: withRestart(oldCounts?.[id], this.ports.nowMs()) } },
      id,
      intent,
      write,
    );
    const late = await this.guard(id, 'restart', row);
    let stopped: boolean;
    try {
      stopped = late === undefined && (await this.ports.stop(id, LADDER_STOP_REASON, row, 'restart'));
    } catch (error) {
      return {
        state: await this.tell(recorded, id, { ...intent, restartWhy: reasonOf(error) }, 'restart-unknown', write),
        act: this.act(id, 'restart', 'failed', 'The conditional stop was unconfirmed; no start is attempted.'),
      };
    }
    if (!stopped) {
      const { [id]: _intent, ...rest } = recorded.recoveryEpisodes ?? {};
      const rollback = {
        ...recorded,
        recoveryRestarts: oldCounts,
        recoveryEpisodes: { ...rest, ...(row.source === 'report' ? {} : { [id]: row }) },
      };
      return await this.refused(
        rollback,
        id,
        'restart',
        `Not restarted: ${late ?? 'the conditional stop was refused'}.`,
        write,
      );
    }
    return await this.startStopped(recorded, id, intent, write);
  }
  /** A crash may resume only a confirmed own stop with no start attempt, within ten minutes. */
  private async startStopped(
    state: WardenRuntimeState,
    id: string,
    row: InterruptEpisode,
    write: Write,
  ): Promise<Pass> {
    const owned: StopReading = await this.ports
      .stopped(id, row.restartAt!)
      .catch(() => ({ state: 'unknown' as const }));
    if (owned.state === 'live') return { state: await this.close(state, id, write, true) };
    const elapsed = this.ports.nowMs() - Date.parse(row.restartAt!);
    let why =
      owned.state !== 'stopped' ||
      owned.cause === undefined ||
      (row.stopCause !== undefined && owned.cause !== row.stopCause)
        ? 'the ferret is no longer proved stopped by this restart'
        : !Number.isFinite(elapsed) || elapsed >= 600_000
          ? 'the stopped restart is ten minutes old'
          : await this.ports.startCheck(id).catch(() => 'start prerequisites could not be read');
    if (why !== undefined)
      return { state: await this.tell(state, id, { ...row, restartWhy: why }, 'restart-stopped', write) };
    // Persist the one start intent first. An uncertain result never earns another resume.
    const intent: InterruptEpisode = { ...row, stopCause: owned.cause, phase: 'resume-requested' };
    let next = await this.put(state, id, intent, write);
    const last: StopReading = await this.ports.stopped(id, row.restartAt!).catch(() => ({ state: 'unknown' as const }));
    if (last.state === 'live') return { state: await this.close(next, id, write, true) };
    why =
      last.state !== 'stopped' || last.cause !== intent.stopCause
        ? 'the stop changed before the start'
        : await this.ports.startCheck(id).catch(() => 'start prerequisites could not be read');
    if (why !== undefined)
      return { state: await this.tell(next, id, { ...intent, restartWhy: why }, 'restart-stopped', write) };
    let result: Awaited<ReturnType<StuckLadderPorts['start']>>;
    try {
      result = await this.ports.start(id, row.source === 'report' ? row.message : INTERRUPT_MESSAGE);
    } catch (error) {
      result = { kind: 'failed', reason: reasonOf(error) };
    }
    if (result.kind === 'failed') {
      const ended = await this.ports.ended(id).catch(() => 'unknown' as const);
      return {
        state: await this.tell(
          next,
          id,
          { ...intent, restartWhy: result.reason },
          ended === 'ended' ? 'restart-stopped' : 'restart-unknown',
          write,
        ),
        act: this.act(id, 'restart', 'failed', result.reason ?? 'The ordinary resume failed.'),
      };
    }
    // A new launch ends this episode; the per-ferret budget remains. A live-race resume types no extra words.
    const { [id]: _row, ...rows } = next.recoveryEpisodes ?? {};
    next = await this.close({ ...next, recoveryEpisodes: rows }, id, write, true);
    return {
      state: next,
      ...(result.kind === 'started'
        ? { act: this.act(id, 'restart', 'done', 'Conditionally stopped, then resumed once under the rolling budget.') }
        : {}),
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
        causeKey: `unanswered:${row.episode}:${cause}`,
        cause: {
          kind: 'unanswered',
          stopped: cause === 'stopped',
          ...(cause === 'unconfirmed' ? { unconfirmed: true as const } : {}),
          ...(cause === 'words' ? { wordsUndelivered: true as const } : {}),
          ...(cause === 'restart-unknown' || cause === 'restart-stopped' || cause === 'restart-refused'
            ? {
                restart:
                  cause === 'restart-stopped'
                    ? ('stopped' as const)
                    : cause === 'restart-refused'
                      ? ('refused' as const)
                      : ('unknown' as const),
                restartWhy: row.restartWhy,
              }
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
      recoveryDelays: { ...state.recoveryDelays, [id]: recordTry(state.recoveryDelays?.[id], this.ports.nowMs()) },
    };
    await write(next);
    return { state: next, act: this.act(id, action, outcome, detail) };
  }
  private async prune(state: WardenRuntimeState, write: Write) {
    let next = state;
    const ids = new Set([
      ...Object.keys(state.recoveryDelays ?? {}),
      ...Object.keys(state.recoveryRestarts ?? {}),
      ...Object.keys(state.recoveryEpisodes ?? {}),
      ...Object.keys(state.recoveryNotes ?? {}),
    ]);
    for (const id of ids) {
      const closed = next.recoveryEpisodes?.[id],
        note = next.recoveryNotes?.[id];
      if (
        (closed?.closed || note?.closed) &&
        !(closed?.leadOwed !== undefined && !closed.told) &&
        !(note?.leadOwed && !note.told)
      )
        next = await this.close(next, id, write, true);
      if (await this.ports.present(id).catch(() => true)) continue;
      next = await this.close(next, id, write, true);
      const row = next.recoveryEpisodes?.[id],
        nudge = next.recoveryNotes?.[id];
      if ((row?.leadOwed !== undefined && !row.told) || (nudge?.leadOwed && !nudge.told)) continue;
      const { [id]: _count, ...counts } = next.recoveryRestarts ?? {};
      next = { ...next, recoveryRestarts: counts };
      await write(next);
    }
    return next;
  }
}
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

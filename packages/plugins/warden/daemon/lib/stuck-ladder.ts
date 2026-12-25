/** One durable recovery episode, one attempt per action, and a shared rolling restart budget. */
import type { WardenConfig } from '../../contract/wire.ts';
import { INTERRUPT_MESSAGE } from './liveness.ts';
import type { LadderEvent } from './liveness-monitor.ts';
import type { TellLead } from './lead-teller.ts';
import type { WardenAction } from './protocol.ts';
import type { InterruptEpisode, WardenRuntimeState } from './state.ts';
import { isoFromMs } from './time.ts';
import { type WardenRemedyPort } from './remedy.ts';
import {
  clampRetry,
  clampRestarts,
  heldByMachine,
  recordTry,
  restartAllowed,
  withRestart,
  waitLeftMs,
} from './fix-ladder.ts';
import { type PickupNudge, runLadderNudge, settleNudges } from './fix-ladder-nudge.ts';
import { LadderClock } from './fix-ladder-clock.ts';
import { type ActGate, OfflineRefusedError } from './offline-guard.ts';
/** A hold by the machine is said again no sooner than this (the longest wait of a back-off). */
const HELD_SAY_AGAIN_MS = 5 * 60_000;
export const LADDER_STOP_REASON = 'no answer after a nudge and an interrupt';
export type LadderAct = 'nudge' | 'interrupt' | 'message' | 'restart' | 'stop';
/** A gate also accepts a not-yet-persisted nudge proof. Recovery rows themselves are strict. */
export type LadderProof = Pick<InterruptEpisode, 'at' | 'launch'> &
  Partial<Omit<InterruptEpisode, 'at' | 'launch'>> & {
    readonly pickup?: { readonly sendId: string; readonly endedAt: number };
  };
export interface StuckLadderPorts {
  readonly remedies: Pick<WardenRemedyPort, 'interrupt' | 'nudgeReceipt' | 'nudgeStatus' | 'stop'>;
  gate(id: string, act: LadderAct, episode?: LadderProof): Promise<string | undefined>;
  /** Opaque Warden launch judgment: daemon, announcement count, and runner pane. */
  launch(id: string): Promise<string | undefined>;
  present(id: string): Promise<boolean>;
  /** True requires our confirmed stop cause; false is refusal; a thrown result is unknown. */
  readonly stop: (
    id: string,
    reason: string,
    episode: InterruptEpisode,
    act: 'restart' | 'stop',
  ) => Promise<boolean | 'moved'>;
  /** Read before persisting the stop intent; an unreadable cause ledger cannot authorize a stop. */
  stopBaseline(id: string): Promise<InterruptEpisode['stopBefore']>;
  /** Cheap current start prerequisites, before stopping and immediately before starting. */
  startCheck(id: string): Promise<string | undefined>;
  /** Current state plus the latest structured cause, only on a fully readable cause ledger. */
  stopped(
    id: string,
    episode: InterruptEpisode,
  ): Promise<{ state: 'live' | 'stopped' | 'unknown' | 'moved'; cause?: string }>;
  /** One ordinary resume. Never sends a second message to an already-running ferret. */
  start(
    id: string,
    message: string | undefined,
  ): Promise<{ kind: 'started' | 'running' | 'refused' | 'failed' | 'unknown'; reason?: string }>;
  readonly lead: TellLead;
  /** The outage gate, read when an act is made (bound late). Absent: nothing is refused. */
  readonly outage?: () => ActGate | undefined;
  readonly journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  nowMs(): number;
  monotonicMs(): number;
}
export interface LadderPass {
  readonly state: WardenRuntimeState;
  readonly acts: readonly WardenAction[];
}
type Write = (state: WardenRuntimeState) => Promise<void>;
type Why = NonNullable<InterruptEpisode['leadOwed']>;
type Pass = {
  state: WardenRuntimeState;
  act?: WardenAction /** The internet was down BEFORE the stop: nothing was stopped, started or charged. */;
  offline?: true;
};
type StopReading = Awaited<ReturnType<StuckLadderPorts['stopped']>>;
export class WardenStuckLadder {
  private readonly timer: LadderClock;
  constructor(private readonly ports: StuckLadderPorts) {
    this.timer = new LadderClock(
      () => ports.nowMs(),
      () => ports.monotonicMs(),
    );
  }
  private timerPorts(): StuckLadderPorts {
    return { ...this.ports, nowMs: () => this.timer.now };
  }
  private writing(write: Write): Write {
    return async state => {
      this.timer.rememberNew(state);
      await write(state);
    };
  }
  async run(
    events: readonly LadderEvent[],
    config: WardenConfig,
    start: WardenRuntimeState,
    write: Write,
  ): Promise<LadderPass> {
    write = this.writing(write);
    const acts: WardenAction[] = [];
    const answered = new Set(events.filter(e => e.kind === 'answered').map(e => e.sessionId));
    let state = await this.clock(start, write);
    state = await this.reconcile(state, write);
    if (config.enabled) {
      // Debts are settled before clearing recovered episodes. Acceptance by the existing durable outbox is enough.
      state = await settleNudges(this.timerPorts(), state, write, answered);
      state = await this.settle(state, acts, write);
    }
    for (const event of events) {
      const id = event.sessionId;
      if (event.kind === 'answered') {
        state = await this.close(
          state,
          id,
          write,
          event.launch !== undefined && event.launch !== state.recoveryEpisodes?.[id]?.launch,
        );
        continue;
      }
      if (!config.enabled || this.paused(id, state)) continue;
      const record = state.recoveryEpisodes?.[id];
      if (record?.closed || record?.told || record?.leadOwed) continue;
      let done: Pass | undefined;
      if (event.launch !== undefined && record !== undefined && record.launch !== event.launch) continue;
      if (event.kind === 'interrupt' && config.mayActAlone.nudge)
        done = await this.interrupt(state, id, write, event.launch);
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
  async nudge(
    id: string,
    state: WardenRuntimeState,
    write: Write,
    message?: string,
    cause?: 'loop',
    judgedLaunch?: string,
    pickup?: PickupNudge,
  ) {
    write = this.writing(write);
    const timed = await this.clock(state, write);
    const ports = this.timerPorts();
    return await runLadderNudge(
      judgedLaunch === undefined
        ? ports
        : { ...ports, launch: async id => ((await this.ports.launch(id)) === judgedLaunch ? judgedLaunch : undefined) },
      id,
      timed,
      write,
      message,
      cause,
      pickup,
    );
  }
  private paused(id: string, state: WardenRuntimeState) {
    return waitLeftMs(state.recoveryDelays?.[id], this.timer.now) > 0;
  }
  private async clock(state: WardenRuntimeState, write: Write): Promise<WardenRuntimeState> {
    const original = state;
    state = this.timer.project(state);
    const now = this.timer.now;
    const next = {
      ...state,
      recoveryDelays: Object.fromEntries(
        Object.entries(state.recoveryDelays ?? {}).map(([id, row]) => [id, clampRetry(row, now)]),
      ),
      recoveryRestarts: Object.fromEntries(
        Object.entries(state.recoveryRestarts ?? {}).map(([id, rows]) => [id, clampRestarts(rows, now)]),
      ),
    };
    if (
      JSON.stringify(next.recoveryEpisodes) !== JSON.stringify(original.recoveryEpisodes) ||
      JSON.stringify(next.recoveryDelays) !== JSON.stringify(original.recoveryDelays ?? {}) ||
      JSON.stringify(next.recoveryRestarts) !== JSON.stringify(original.recoveryRestarts ?? {})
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
    if (action !== 'interrupt')
      this.ports.journal.record('fleet.warden_ladder_action', { sessionId: id, action, outcome, detail });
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
    if (row?.phase === 'restarting' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'restart-unknown' };
    if (row?.phase === 'resume-requested' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'restart-unknown' };
    if (row?.phase === 'stop-requested' && !row.told) row = { ...row, leadOwed: row.leadOwed ?? 'stop-unknown' };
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
  private async liveAgain(state: WardenRuntimeState, id: string, write: Write) {
    const { [id]: _intent, ...rows } = state.recoveryEpisodes ?? {};
    return await this.close({ ...state, recoveryEpisodes: rows }, id, write, true);
  }
  private async reconcile(start: WardenRuntimeState, write: Write) {
    let state = start;
    for (const [id, row] of Object.entries(start.recoveryEpisodes ?? {})) {
      if (row.closed || row.told) continue;
      if (['restarting', 'resume-requested', 'stop-requested'].includes(row.phase)) {
        const identity: StopReading = await this.ports.stopped(id, row).catch(() => ({ state: 'unknown' as const }));
        if (identity.state === 'moved') {
          state = await this.close(state, id, write, true);
          continue;
        }
      }
      const launch = await this.ports.launch(id).catch(() => undefined);
      if (launch !== undefined && launch !== row.launch) state = await this.close(state, id, write, true);
    }
    for (const [id, row] of Object.entries(start.recoveryNotes ?? {})) {
      if (row.closed || row.told || state.recoveryEpisodes?.[id] !== undefined) continue;
      const launch = await this.ports.launch(id).catch(() => undefined);
      if (launch !== undefined && launch !== row.launch) state = await this.close(state, id, write);
    }
    return state;
  }
  private async settle(state: WardenRuntimeState, acts: WardenAction[], write: Write) {
    let next = state;
    for (const [id, initial] of Object.entries(state.recoveryEpisodes ?? {})) {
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
        const reading: StopReading = await this.ports.stopped(id, row).catch(() => ({ state: 'unknown' as const }));
        if (reading.state !== 'stopped' || reading.cause === undefined) {
          next = await this.tell(next, id, row, 'stop-unknown', write);
          continue;
        }
        row = { ...row, phase: 'stopped', stopCause: reading.cause, stopResult: `Stopped: ${LADDER_STOP_REASON}.` };
        next = await this.put(next, id, row, write);
        acts.push(this.act(id, 'stop', 'done', row.stopResult ?? 'Stopped.'));
      }
      if (row.phase === 'stopped') next = await this.tell(next, id, row, 'stopped', write);
      else if (row.phase === 'pressed' && row.messaged !== 'delivered')
        next = await this.tell(next, id, row, 'words', write);
    }
    return next;
  }
  private async interrupt(state: WardenRuntimeState, id: string, write: Write, judgedLaunch?: string): Promise<Pass> {
    if (state.recoveryEpisodes?.[id] !== undefined) return { state };
    const early = await this.guard(
      id,
      'interrupt',
      judgedLaunch === undefined ? undefined : { at: isoFromMs(this.ports.nowMs()), launch: judgedLaunch },
    );
    if (early !== undefined)
      return await this.refusedBy(state, id, 'interrupt', early, `Not interrupted: ${early}.`, write);
    const launch = judgedLaunch ?? (await this.ports.launch(id).catch(() => undefined));
    if (launch === undefined)
      return await this.refused(state, id, 'interrupt', 'Not interrupted: its launch could not be told.', write);
    const nudge = state.recoveryNotes?.[id],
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
      if (
        !(
          await this.ports.remedies.interrupt(id, {
            launch: intent.launch,
            confirm: async () => (await this.guard(id, 'interrupt', intent)) === undefined,
          })
        ).pressed
      )
        return await this.failed(recorded, id, 'interrupt', 'Escape was not confirmed pressed.', write);
    } catch (error) {
      // Refused at the call because the internet went: no Escape was pressed, so the intent is taken back (no try, no delay, no lead).
      if (error instanceof OfflineRefusedError) {
        const { [id]: _intent, ...rest } = recorded.recoveryEpisodes ?? {};
        const restored = { ...recorded, recoveryEpisodes: rest };
        await write(restored);
        return { state: restored, offline: true };
      }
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
    if (config.mayActAlone.restart && restartAllowed(state.recoveryRestarts?.[id], this.timer.now))
      return await this.restart(state, id, row, write);
    if (!config.mayActAlone.kill || (row.stopAttempts ?? 0) >= 2)
      return { state: await this.tell(state, id, row, 'kept', write) };
    const early = await this.guard(id, 'stop', row);
    if (early !== undefined) return await this.refusedBy(state, id, 'stop', early, `Refused stop: ${early}.`, write);
    const stopBefore = await this.ports.stopBaseline(id).catch(() => undefined);
    if (stopBefore === undefined)
      return await this.refused(
        state,
        id,
        'stop',
        'Refused stop: its previous lifecycle cause could not be read.',
        write,
      );
    const intent: InterruptEpisode = { ...row, phase: 'stop-requested', stopBefore };
    const requested = await this.put(state, id, intent, write);
    const late = await this.guard(id, 'stop', row);
    if (late !== undefined)
      return await this.refused(await this.put(requested, id, row, write), id, 'stop', `Refused stop: ${late}.`, write);
    try {
      const result = await this.ports.stop(id, LADDER_STOP_REASON, intent, 'stop');
      if (result === 'moved') return { state: await this.close(requested, id, write, true) };
      if (!result)
        return await this.refused(
          await this.put(requested, id, { ...row, stopAttempts: (row.stopAttempts ?? 0) + 1 }, write),
          id,
          'stop',
          'Refused stop: the conditional stop was called off before termination.',
          write,
        );
    } catch (error) {
      // Refused at the call because the internet went: nothing was stopped, so the row from before the intent comes back (no attempt, no lead).
      if (error instanceof OfflineRefusedError)
        return { state: await this.put(requested, id, row, write), offline: true };
      const uncertain = { ...intent, phase: 'stop-requested' as const, stopResult: reasonOf(error) };
      const saved = await this.put(requested, id, uncertain, write);
      return {
        state: await this.tell(saved, id, uncertain, 'stop-unknown', write),
        act: this.act(id, 'stop', 'failed', `Unknown stop outcome: ${reasonOf(error)}.`),
      };
    }
    const stopped = { ...row, phase: 'stopped' as const, stopResult: `Stopped: ${LADDER_STOP_REASON}.` };
    const done = await this.put(requested, id, stopped, write);
    this.ports.journal.record('fleet.warden_ladder_stopped', { sessionId: id });
    return {
      state: await this.tell(done, id, stopped, 'stopped', write),
      act: this.act(id, 'stop', 'done', stopped.stopResult),
    };
  }
  /** Whether the internet is definitely down: a test at most 30 s old, then the shared verdict read once more. */
  private async offline(): Promise<boolean> {
    const gate = this.ports.outage?.();
    return gate !== undefined && ((await gate.offlineNow().catch(() => false)) || gate.offlineKnown());
  }
  /** Investigation verdicts use the same expected launch, live gate and budget, never the bare restart remedy. */
  async restartReviewed(
    id: string,
    launch: string | undefined,
    message: string | undefined,
    start: WardenRuntimeState,
    write: Write,
  ): Promise<Pass> {
    write = this.writing(write);
    const state = await this.clock(start, write);
    if (launch === undefined || state.recoveryEpisodes?.[id] !== undefined || this.paused(id, state)) return { state };
    if ((await this.ports.launch(id).catch(() => undefined)) !== launch) return { state };
    const at = isoFromMs(this.ports.nowMs());
    if (!restartAllowed(state.recoveryRestarts?.[id], this.timer.now))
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
    if (early !== undefined)
      return await this.refusedBy(state, id, 'restart', early, `Refused restart: ${early}.`, write);
    const stopBefore = await this.ports.stopBaseline(id).catch(() => undefined);
    if (stopBefore === undefined)
      return {
        state: await this.tell(
          state,
          id,
          { ...row, restartWhy: 'its previous lifecycle cause could not be read' },
          'restart-refused',
          write,
        ),
      };
    // BEFORE anything is recorded or stopped: the restart budget is not charged for a restart the internet refuses, and the stop is not sent.
    if (await this.offline()) return { state, offline: true };
    const at = isoFromMs(this.ports.nowMs()),
      oldCounts = state.recoveryRestarts;
    const intent: InterruptEpisode = { ...row, phase: 'restarting', restartAt: at, lastActAt: at, stopBefore };
    this.timer.rememberRestart(id, at);
    const stamps = [...withRestart(oldCounts?.[id], this.timer.now)];
    stamps[stamps.length - 1] = at;
    this.timer.rememberCount(id, stamps.length - 1, at);
    const recorded = await this.put({ ...state, recoveryRestarts: { ...oldCounts, [id]: stamps } }, id, intent, write);
    const late = await this.guard(id, 'restart', row);
    let stopped: boolean | 'moved';
    try {
      stopped = late === undefined && (await this.ports.stop(id, LADDER_STOP_REASON, intent, 'restart'));
    } catch (error) {
      // Refused at the stop itself (the link went after the check above): nothing was stopped, and no start is attempted.
      if (error instanceof OfflineRefusedError) {
        const { [id]: _intent, ...rest } = recorded.recoveryEpisodes ?? {};
        const rollback = {
          ...recorded,
          recoveryRestarts: oldCounts,
          recoveryEpisodes: { ...rest, ...(row.source === 'report' ? {} : { [id]: row }) },
        };
        await write(rollback);
        return { state: rollback, offline: true };
      }
      return {
        state: await this.tell(recorded, id, { ...intent, restartWhy: reasonOf(error) }, 'restart-unknown', write),
        act: this.act(
          id,
          'restart',
          'failed',
          'Unknown restart outcome: the conditional stop was unconfirmed; no start is attempted.',
        ),
      };
    }
    if (stopped === 'moved') return { state: await this.close(recorded, id, write, true) };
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
        `Refused restart: ${late ?? 'the conditional stop was refused'}.`,
        write,
      );
    }
    return await this.startStopped(recorded, id, intent, write);
  }
  /** Interrupted processing in this daemon may resume only our confirmed stop, within ten minutes. */
  private async startStopped(
    state: WardenRuntimeState,
    id: string,
    row: InterruptEpisode,
    write: Write,
  ): Promise<Pass> {
    const owned: StopReading = await this.ports.stopped(id, row).catch(() => ({ state: 'unknown' as const }));
    if (owned.state === 'live') return { state: await this.liveAgain(state, id, write) };
    if (owned.state === 'moved') return { state: await this.close(state, id, write, true) };
    const elapsed = this.timer.restartAge(id, row.restartAt!);
    let why =
      owned.state !== 'stopped' ||
      owned.cause === undefined ||
      (row.stopCause !== undefined && owned.cause !== row.stopCause)
        ? 'the ferret is no longer proved stopped by this restart'
        : !Number.isFinite(elapsed) || elapsed >= 600_000
          ? 'the stopped restart is ten minutes old'
          : await this.ports.startCheck(id).catch(() => 'start prerequisites could not be read');
    if (why !== undefined)
      return {
        state: await this.tell(
          state,
          id,
          { ...row, restartWhy: why },
          owned.state === 'stopped' && owned.cause !== undefined ? 'restart-stopped' : 'restart-unknown',
          write,
        ),
      };
    // Persist the one start intent first. An uncertain result never earns another resume.
    const intent: InterruptEpisode = { ...row, stopCause: owned.cause, phase: 'resume-requested' };
    let next = await this.put(state, id, intent, write);
    const startRefusal = await this.ports.startCheck(id).catch(() => 'start prerequisites could not be read');
    const last: StopReading = await this.ports.stopped(id, row).catch(() => ({ state: 'unknown' as const }));
    if (last.state === 'live') return { state: await this.liveAgain(next, id, write) };
    if (last.state === 'moved') return { state: await this.close(next, id, write, true) };
    why =
      last.state !== 'stopped' || last.cause !== intent.stopCause ? 'the stop changed before the start' : startRefusal;
    if (why !== undefined)
      return {
        state: await this.tell(
          next,
          id,
          { ...intent, restartWhy: why },
          last.state === 'stopped' && last.cause === intent.stopCause ? 'restart-stopped' : 'restart-unknown',
          write,
        ),
      };
    let result: Awaited<ReturnType<StuckLadderPorts['start']>>;
    try {
      result = await this.ports.start(id, row.source === 'report' ? row.message : INTERRUPT_MESSAGE);
    } catch (error) {
      result = { kind: 'unknown', reason: reasonOf(error) };
    }
    if (result.kind === 'failed' || result.kind === 'refused' || result.kind === 'unknown') {
      const reading: StopReading = await this.ports.stopped(id, intent).catch(() => ({ state: 'unknown' as const }));
      const ownStop = reading.state === 'stopped' && reading.cause === intent.stopCause;
      const known = ownStop && result.kind !== 'unknown';
      const reason = `Resume ${result.kind === 'unknown' ? 'result unknown' : result.kind}: ${result.reason ?? 'no reason was recorded'}`;
      return {
        state: await this.tell(
          next,
          id,
          { ...intent, restartWhy: reason },
          known ? 'restart-stopped' : 'restart-unknown',
          write,
        ),
        act: this.act(
          id,
          'restart',
          result.kind === 'refused' ? 'held' : 'failed',
          `${known ? (result.kind === 'refused' ? 'Refused resume' : 'Failed resume') : 'Unknown restart outcome'}: ${reason}.`,
        ),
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
  private async guard(id: string, act: LadderAct, row?: LadderProof) {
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
          ...(cause === 'stop-unknown' ? { stopUnknown: true as const, stopWhy: row.stopResult } : {}),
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
  /** When each act was last said to wait for the machine: a hold that lasts says so once in a while, not at every look. */
  private readonly toldHeld = new Map<string, number>();
  /**
   * A gate refusal. The machine's hold sent nothing and learnt nothing about the ferret: it is said (once per five minutes) and
   * costs no try and no delay, so the act is looked at again at the next look. Any other refusal is a try.
   */
  private async refusedBy(
    state: WardenRuntimeState,
    id: string,
    action: 'interrupt' | 'restart' | 'stop',
    reason: string,
    detail: string,
    write: Write,
  ): Promise<Pass> {
    if (!heldByMachine(reason)) return await this.refused(state, id, action, detail, write);
    const key = `${id}:${action}`;
    const now = this.timer.now;
    const last = this.toldHeld.get(key);
    if (last !== undefined && now - last < HELD_SAY_AGAIN_MS) return { state };
    this.toldHeld.set(key, now);
    this.ports.journal.record('fleet.warden_ladder_held', { sessionId: id, action, detail });
    return { state, act: this.act(id, action, 'held', detail) };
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
      recoveryDelays: { ...state.recoveryDelays, [id]: recordTry(state.recoveryDelays?.[id], this.timer.now) },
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

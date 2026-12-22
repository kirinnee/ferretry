/**
 * The sweep's liveness reflex and the stuck ladder's bookkeeping, kept out of `sweep.ts` (which is cold and oversize).
 *
 * `runReflex` acts on one liveness tick: a quiet ferret is nudged only while the Warden is on and the owner lets it nudge alone
 * (every nudge is listed under Recent actions), a frozen one is only journalled, and the ladder (steps 3 and 4,
 * `stuck-ladder.ts`) then gets the tick's ladder events. `ladderWatches` and `withLaunch` are the two small reads/writes of
 * the ladder's durable state the monitor needs between ticks. Pure apart from the ports handed in.
 */

import { parseStoredWardenConfig } from './config.ts';
import { OfflineRefusedError } from './offline-guard.ts';
import { REFLEX_NUDGE_MESSAGE } from './liveness.ts';
import { type InterruptWatch, isLadderEvent, type LadderEvent, type ReflexEvent } from './liveness-monitor.ts';
import type { WardenAction } from './protocol.ts';
import { parseWardenRuntimeState, type WardenRuntimeState } from './state.ts';
import type { WardenSweepPorts } from './sweep.ts';

/** What a reflex pass answers: whether anything froze, and each nudge typed with what Mailbox said of it. */
export interface ReflexResult {
  readonly frozen: boolean;
  readonly nudges: readonly { readonly sessionId: string; readonly delivered: boolean; readonly sendId?: string }[];
}

/** The ports a reflex pass uses. */
export type ReflexPorts = Pick<WardenSweepPorts, 'config' | 'state' | 'journal' | 'remedies' | 'ladder' | 'nowMs'>;

const failureMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Act on what one liveness tick found. A frozen ferret is NOT acted on here: it is journalled, and the next sweep raises it
 * as a flag that goes through the layers like any other. `record` lists an act under Recent actions and in the tally.
 */
export async function runReflex(
  ports: ReflexPorts,
  record: (state: WardenRuntimeState, action: WardenAction) => WardenRuntimeState,
  events: readonly (ReflexEvent | LadderEvent)[],
): Promise<ReflexResult> {
  const nudges: { sessionId: string; delivered: boolean; sendId?: string }[] = [];
  if (events.length === 0 && ports.ladder === undefined) return { frozen: false, nudges };
  const config = parseStoredWardenConfig(await ports.config.read()).config;
  let state = parseWardenRuntimeState(await ports.state.read());
  // A ladder episode with a step still owed (a stop's result, a lead not yet told) is settled whether or not a tick has news.
  if (
    events.length === 0 &&
    Object.keys(state.recoveryEpisodes ?? {}).length === 0 &&
    Object.keys(state.recoveryNotes ?? {}).length === 0
  )
    return { frozen: false, nudges };
  const at = new Date(ports.nowMs()).toISOString();
  const ladderEvents: LadderEvent[] = [];
  for (const event of events) {
    if (isLadderEvent(event)) {
      if (event.launch === undefined && event.kind !== 'answered') continue;
      ladderEvents.push(event);
      continue;
    }
    const quiet = Math.floor(event.assessment.quietSeconds / 60);
    if (event.kind === 'frozen') {
      ports.journal.record('fleet.warden_frozen', {
        sessionId: event.sessionId,
        quietSeconds: Math.floor(event.assessment.strongQuietSeconds),
      });
      continue;
    }
    if (!config.enabled || !config.mayActAlone.nudge) continue;
    if (ports.ladder !== undefined) {
      if (event.launch === undefined) continue;
      const pass = await ports.ladder.nudge(
        event.sessionId,
        state,
        async next => await ports.state.write(next),
        undefined,
        undefined,
        event.launch,
      );
      state = pass.act === undefined ? pass.state : record(pass.state, pass.act);
      if (pass.receipt !== undefined) nudges.push({ sessionId: event.sessionId, ...pass.receipt });
      continue;
    }
    const base = {
      at,
      sessionId: event.sessionId,
      action: 'nudge' as const,
      by: 'warden' as const,
      actor: 'auto' as const,
    };
    try {
      const receipt = await ports.remedies.nudgeReceipt?.(event.sessionId, REFLEX_NUDGE_MESSAGE);
      if (receipt === undefined) await ports.remedies.nudge(event.sessionId, REFLEX_NUDGE_MESSAGE);
      else nudges.push({ sessionId: event.sessionId, ...receipt });
      state = record(state, {
        ...base,
        outcome: 'done',
        detail: `Nudged: no output, screen change or subprocess for ${quiet} min.`,
      });
      ports.journal.record('fleet.warden_reflex_nudged', { sessionId: event.sessionId, quietMinutes: quiet });
    } catch (error) {
      // The link went between the check and the nudge: nothing was typed and nothing is recorded; the next online sweep nudges.
      if (error instanceof OfflineRefusedError) continue;
      state = record(state, {
        ...base,
        outcome: 'failed',
        detail: `The nudge did not take: ${failureMessage(error)}.`,
      });
    }
  }
  // Steps 3 and 4 of the stuck ladder: interrupt a ferret that did not answer the nudge, stop one that did not answer that.
  if (ports.ladder !== undefined) {
    const pass = await ports.ladder.run(ladderEvents, config, state, async next => await ports.state.write(next));
    state = pass.acts.reduce((current, act) => record(current, act), pass.state);
  }
  await ports.state.write(state);
  return { frozen: events.some(event => event.kind === 'frozen'), nudges };
}

/** The ladder's episodes (id → where each stands): the monitor's next tick watches the ones that wait for an answer. */
export const ladderWatches = (state: WardenRuntimeState): ReadonlyMap<string, InterruptWatch> =>
  new Map<string, InterruptWatch>([
    ...Object.entries(state.recoveryNotes ?? {})
      .filter(([, row]) => !row.closed)
      .map(
        ([id, row]) =>
          [
            id,
            {
              phase: 'intended' as const,
              at: row.at,
              lastActAt: row.lastAt,
              nudge: {
                at: row.lastAt,
                delivery: row.delivery,
                tries: row.tries,
              },
            },
          ] as const,
      ),
    ...Object.entries(state.recoveryEpisodes ?? {})
      .filter(([, row]) => !row.closed)
      .map(
        ([id, entry]) =>
          [
            id,
            {
              phase: entry.phase,
              at: entry.at,
              lastActAt: entry.lastActAt ?? entry.pressedAt ?? entry.at,
              ...(entry.pressedAt === undefined ? {} : { pressedAt: entry.pressedAt }),
              ...(entry.messaged === undefined ? {} : { messaged: entry.messaged }),
            },
          ] as const,
      ),
  ]);

/** One more launch of a ferret, as this Warden heard it: an episode that began before it is for a ferret that is gone. */
export const withLaunch = (state: WardenRuntimeState, sessionId: string): WardenRuntimeState => {
  const episodes = { ...state.recoveryEpisodes },
    notes = { ...state.recoveryNotes };
  if (episodes[sessionId]?.told) delete episodes[sessionId];
  if (notes[sessionId]?.told) delete notes[sessionId];
  return {
    ...state,
    ...(state.recoveryEpisodes === undefined ? {} : { recoveryEpisodes: episodes }),
    ...(state.recoveryNotes === undefined ? {} : { recoveryNotes: notes }),
    launches: { ...state.launches, [sessionId]: (state.launches?.[sessionId] ?? 0) + 1 },
  };
};

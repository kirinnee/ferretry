/** Durable nudge attempts. Replaying an ambiguous send uses the SAME Conversation id. */
import type { LadderNudge } from '../../contract/state.ts';
import { REFLEX_NUDGE_MESSAGE } from './liveness.ts';
import { NUDGE_BUDGET, recordTry, waitLeftMs } from './fix-ladder.ts';
import type { NudgeReceipt } from './remedy.ts';
import type { StuckLadderPorts } from './stuck-ladder.ts';
import type { WardenRuntimeState } from './state.ts';
import type { WardenAction } from './protocol.ts';

type Write = (state: WardenRuntimeState) => Promise<void>;
interface NudgePass {
  readonly state: WardenRuntimeState;
  readonly receipt?: NudgeReceipt;
  readonly act?: WardenAction;
}

async function put(state: WardenRuntimeState, id: string, row: LadderNudge, write: Write): Promise<WardenRuntimeState> {
  const next = { ...state, ladderNudges: { ...state.ladderNudges, [id]: row } };
  await write(next);
  return next;
}

export async function settleNudges(
  ports: StuckLadderPorts,
  state: WardenRuntimeState,
  write: Write,
): Promise<WardenRuntimeState> {
  let next = state;
  for (const [id, row] of Object.entries(state.ladderNudges ?? {})) {
    if (row.told || row.phase === 'sent' || row.tries < NUDGE_BUDGET) continue;
    const told = await ports
      .lead({
        sessionId: id,
        causeKey: `nudge:${row.launch}:${row.at}`,
        cause: {
          kind: 'unanswered',
          stopped: false,
          wordsUndelivered: true,
          ...(row.cause === 'loop' ? { loop: true as const } : {}),
        },
      })
      .catch(() => 'unsent' as const);
    if (told !== 'unsent') next = await put(next, id, { ...row, told: true }, write);
  }
  return next;
}

export async function runLadderNudge(
  ports: StuckLadderPorts,
  id: string,
  start: WardenRuntimeState,
  write: Write,
  message = REFLEX_NUDGE_MESSAGE,
  cause?: 'loop',
): Promise<NudgePass> {
  const now = ports.nowMs(),
    at = new Date(now).toISOString();
  const launch = await ports.launch(id).catch(() => undefined);
  if (launch === undefined) return { state: start, receipt: { delivered: false } };
  if (start.interrupted?.[id] !== undefined) return { state: start };
  const before = start.ladderNudges?.[id];
  const same = before?.launch === launch ? before : undefined;
  if (same?.phase === 'sent')
    return { state: start, receipt: { delivered: same.delivered === true, sendId: same.sendId } };
  if (same?.told || (same?.tries ?? 0) >= NUDGE_BUDGET) return { state: await settleNudges(ports, start, write) };
  if (waitLeftMs(start.ladderRetries?.[id], now) > 0) return { state: start, receipt: { delivered: false } };
  const early = await ports
    .gate(id, 'nudge', cause === undefined ? undefined : { at, launch, phase: 'intended', cause })
    .catch(() => 'the final check could not be made');
  if (early !== undefined) {
    const state = {
      ...start,
      ladderRetries: { ...start.ladderRetries, [id]: recordTry(start.ladderRetries?.[id], now) },
    };
    await write(state);
    return { state, receipt: { delivered: false } };
  }
  const row: LadderNudge = {
    at: same?.at ?? at,
    launch,
    tries: (same?.tries ?? 0) + 1,
    phase: 'intended',
    ...(cause === undefined ? {} : { cause }),
    sendId: same?.sendId ?? `warden-nudge:${id}:${launch}:${at}`,
  };
  const intended = {
    ...start,
    ladderRetries: { ...start.ladderRetries, [id]: recordTry(start.ladderRetries?.[id], now) },
  };
  let state = await put(intended, id, row, write);
  const late = await ports
    .gate(id, 'nudge', { at: row.at, launch, phase: 'intended', ...(cause === undefined ? {} : { cause }) })
    .catch(() => 'the final check could not be made');
  if (late !== undefined) return { state, receipt: { delivered: false } };
  const base = { at, sessionId: id, action: 'nudge' as const, by: 'warden' as const, actor: 'auto' as const };
  try {
    const send = ports.remedies.nudgeReceipt;
    if (send === undefined) throw new Error('delivery cannot be confirmed');
    const receipt = await send.call(ports.remedies, id, message, row.sendId);
    state = await put(state, id, { ...row, phase: 'sent', delivered: receipt.delivered }, write);
    return {
      state,
      receipt: { ...receipt, sendId: row.sendId },
      act: {
        ...base,
        outcome: 'done',
        detail:
          cause === 'loop'
            ? 'Nudged: five consecutive identical calls returned the same error.'
            : 'Nudged within the episode budget.',
      },
    };
  } catch (error) {
    // The call may have typed before it failed. Its next attempt keeps the id; Conversation owns deduplication.
    state = await put(state, id, { ...row, phase: 'failed' }, write);
    return {
      state,
      receipt: { delivered: false },
      act: {
        ...base,
        outcome: 'failed',
        detail: `The nudge did not take: ${error instanceof Error ? error.message : String(error)}.`,
      },
    };
  }
}

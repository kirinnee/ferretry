/** The one durable nudge record: each attempt has one mailbox id; an unknown send is never retyped. */
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { OfflineRefusedError } from './offline-guard.ts';
import type { LadderNudge } from '../../contract/state.ts';
import type { NudgeStatus, NudgeReceipt } from './remedy.ts';
import { REFLEX_NUDGE_MESSAGE } from './liveness.ts';
import { heldByMachine, NUDGE_BUDGET, recordTry, waitLeftMs } from './fix-ladder.ts';
import type { StuckLadderPorts } from './stuck-ladder.ts';
import type { WardenRuntimeState } from './state.ts';
import type { WardenAction } from './protocol.ts';
/** What the id of every "are you still there?" of the Warden begins with. */
export const OWN_CHECK_ID = 'warden-nudge:';
type Write = (state: WardenRuntimeState) => Promise<void>;
type SendRecord = NonNullable<Awaited<ReturnType<ConversationApi['sendRecord']>>>;
interface NudgePass {
  readonly state: WardenRuntimeState;
  readonly receipt?: NudgeReceipt;
  readonly act?: WardenAction;
}

/** Mailbox alone owns delivery facts. Cancelled native-queue/composer text is still unknown. */
export function nudgeStatusOf(record: SendRecord | undefined, now: number): NudgeStatus {
  if (record === undefined) return { state: 'unknown' };
  if (record.fate === 'delivered') {
    const observed = Date.parse(record.evidence?.observedAt ?? ''),
      accepted = Date.parse(record.acceptedAt);
    return {
      state: 'delivered',
      ...(Number.isFinite(observed) && Number.isFinite(accepted) && observed >= accepted && observed <= now
        ? { provenAt: record.evidence!.observedAt }
        : {}),
    };
  }
  if (record.fate === 'accepted' || record.fate === 'queued') return { state: 'pending' };
  if (record.fate === 'timed_out' && record.unaccountedReason === 'not_delivered' && record.retryable === true)
    return { state: 'not-delivered' };
  if (record.fate === 'cancelled' && record.cancelEffect === 'cleared') return { state: 'not-delivered' };
  return { state: 'unknown' };
}
async function put(state: WardenRuntimeState, id: string, row: LadderNudge, write: Write): Promise<WardenRuntimeState> {
  const next = { ...state, recoveryNotes: { ...state.recoveryNotes, [id]: row } };
  await write(next);
  return next;
}
async function finish(
  ports: StuckLadderPorts,
  state: WardenRuntimeState,
  id: string,
  row: LadderNudge,
  write: Write,
): Promise<WardenRuntimeState> {
  let next = state;
  if (!row.leadOwed) {
    row = { ...row, leadOwed: true };
    next = await put(next, id, row, write);
  }
  const outcome = await ports
    .lead({
      sessionId: id,
      causeKey: `nudge:${row.at}:${row.launch}`,
      cause: {
        kind: 'unanswered',
        stopped: false,
        nudgeUnproven: true,
        ...(row.cause === 'loop' ? { loop: true as const } : {}),
      },
    })
    .catch(() => 'unsent' as const);
  return outcome === 'unsent' ? next : await put(next, id, { ...row, told: true }, write);
}
export async function settleNudges(
  ports: StuckLadderPorts,
  start: WardenRuntimeState,
  write: Write,
  closing: ReadonlySet<string> = new Set(),
): Promise<WardenRuntimeState> {
  let state = start;
  for (const [id, initial] of Object.entries(start.recoveryNotes ?? {})) {
    let row = initial;
    if (row.told) continue;
    if (row.leadOwed) {
      state = await finish(ports, state, id, row, write);
      continue;
    }
    if (row.closed || closing.has(id)) continue;
    const status =
      row.tries === 0
        ? undefined
        : await ports.remedies.nudgeStatus?.(id, row.sendId).catch((): NudgeStatus => ({ state: 'unknown' }));
    if (status !== undefined) {
      const delivery =
        row.delivered === true || row.provenAt !== undefined
          ? 'delivered'
          : status.state === 'unknown' && row.delivery === 'not-delivered'
            ? 'not-delivered'
            : status.state;
      row = {
        ...row,
        delivery,
        delivered: delivery === 'delivered',
        phase: delivery === 'not-delivered' ? 'failed' : 'sent',
        ...(status.provenAt === undefined ? {} : { provenAt: status.provenAt }),
      };
      state = await put(state, id, row, write);
    }
    const delivery = row.delivery;
    if (waitLeftMs(state.recoveryDelays?.[id], ports.nowMs()) > 0) continue;
    if (delivery === 'not-delivered' && row.tries < NUDGE_BUDGET)
      state = (await runLadderNudge(ports, id, state, write, row.message, row.cause)).state;
    else if (row.cause === 'loop' && row.provenAt === undefined && row.tries > 0)
      state = await finish(ports, state, id, row, write);
  }
  return state;
}
export async function runLadderNudge(
  ports: StuckLadderPorts,
  id: string,
  start: WardenRuntimeState,
  write: Write,
  message = REFLEX_NUDGE_MESSAGE,
  cause?: 'loop',
  pickup?: PickupNudge,
): Promise<NudgePass> {
  if (pickup !== undefined) return await runPickupNudge(ports, id, start, write, message, pickup);
  const now = ports.nowMs(),
    at = new Date(now).toISOString();
  const launch = await ports.launch(id).catch(() => undefined);
  if (launch === undefined || start.recoveryEpisodes?.[id] !== undefined) return { state: start };
  const before = start.recoveryNotes?.[id];
  if (before !== undefined && (before.closed || before.leadOwed || before.told)) return { state: start };
  const same = before?.launch === launch ? before : undefined;
  if (same !== undefined && same.delivery !== 'not-delivered')
    return {
      state: start,
      receipt: { delivered: same.delivered === true, sendId: same.sendId, state: same.delivery },
    };
  if (waitLeftMs(start.recoveryDelays?.[id], now) > 0) return { state: start };
  if ((same?.tries ?? 0) >= NUDGE_BUDGET) return { state: start };
  const proof = { at: same?.at ?? at, launch, phase: 'intended' as const, ...(cause === undefined ? {} : { cause }) };
  const planned: LadderNudge = same ?? {
    at,
    lastAt: at,
    launch,
    tries: 0,
    phase: 'failed',
    delivery: 'not-delivered',
    sendId: `${OWN_CHECK_ID}${id}:${launch}:${at}:try-1`,
    message,
    ...(cause === undefined ? {} : { cause }),
  };
  const early = await ports.gate(id, 'nudge', proof).catch(() => 'the final check could not be made');
  // The machine holds the act: nothing was sent and nothing about the ferret was learnt, so no try is counted and no delay is
  // spent. The unsent nudge is kept as a record (once), so the next look of the sweep asks again, whatever the monitor says.
  if (heldByMachine(early)) return { state: same === undefined ? await put(start, id, planned, write) : start };
  const retry = {
    ...start,
    recoveryDelays: { ...start.recoveryDelays, [id]: recordTry(start.recoveryDelays?.[id], now) },
  };
  if (early !== undefined) return { state: await put(retry, id, planned, write) };
  const tries = (same?.tries ?? 0) + 1;
  const row: LadderNudge = {
    at: same?.at ?? at,
    lastAt: at,
    launch,
    tries,
    message,
    phase: 'intended',
    delivery: 'unknown',
    sendId: `${OWN_CHECK_ID}${id}:${launch}:${same?.at ?? at}:try-${tries}`,
    ...(cause === undefined ? {} : { cause }),
  };
  let state = await put(retry, id, row, write);
  const late = await ports.gate(id, 'nudge', proof).catch(() => 'the final check could not be made');
  if (late !== undefined) {
    // No call was made: restore the preceding proof, leaving only the durable retry delay (none when the machine held it).
    const { [id]: _intent, ...rest } = state.recoveryNotes ?? {};
    if (heldByMachine(late)) {
      const { recoveryDelays: _spent, ...undelayed } = state;
      state = {
        ...undelayed,
        recoveryNotes: { ...rest, [id]: planned },
        ...(start.recoveryDelays === undefined ? {} : { recoveryDelays: start.recoveryDelays }),
      };
    } else state = { ...state, recoveryNotes: { ...rest, [id]: planned } };
    await write(state);
    return { state };
  }
  const base = { at, sessionId: id, action: 'nudge' as const, by: 'warden' as const, actor: 'auto' as const };
  try {
    const send = ports.remedies.nudgeReceipt;
    if (send === undefined) throw Error('delivery cannot be read');
    const receipt = await send.call(ports.remedies, id, message, row.sendId);
    const delivery = receipt.state ?? (receipt.delivered ? 'delivered' : 'unknown');
    state = await put(
      state,
      id,
      { ...row, phase: delivery === 'not-delivered' ? 'failed' : 'sent', delivery, delivered: receipt.delivered },
      write,
    );
    return {
      state,
      receipt: { ...receipt, sendId: row.sendId, state: delivery },
      act: { ...base, outcome: 'done', detail: 'Nudged once under the episode budget.' },
    };
  } catch (error) {
    // Refused at the call because the internet went: nothing was sent, so no try and no delay are spent; restore the state from before the intent.
    if (error instanceof OfflineRefusedError) {
      const { [id]: _intent, ...rest } = state.recoveryNotes ?? {};
      const { recoveryDelays: _spent, ...undelayed } = state;
      state = {
        ...undelayed,
        recoveryNotes: { ...rest, [id]: planned },
        ...(start.recoveryDelays === undefined ? {} : { recoveryDelays: start.recoveryDelays }),
      };
      await write(state);
      return { state };
    }
    // Intent is unknown, not proof of non-delivery. Never spend another send id for this attempt.
    state = await put(state, id, { ...row, phase: 'sent', delivery: 'unknown', delivered: false }, write);
    return {
      state,
      receipt: { delivered: false, sendId: row.sendId, state: 'unknown' },
      act: { ...base, outcome: 'failed', detail: 'Nudge delivery is unknown; this attempt will not be sent again.' },
    };
  }
}

/** What a pick-up carries into the ladder: its identity, and the LAST check, run immediately before the Mailbox submit. */
export interface PickupNudge {
  readonly sendId: string;
  readonly endedAt: number;
  confirm(): Promise<boolean>;
}

/**
 * The pick-up's one nudge of an ENDED turn: the same gates, intent write, remedy and Mailbox delivery as the ordinary
 * path, plus the pick-up's own confirmation after the late gate. Whatever happens it leaves the ferret's ordinary
 * recovery rows exactly as it found them, so a later frozen turn on the same launch is nudged by the ordinary ladder.
 */
async function runPickupNudge(
  ports: StuckLadderPorts,
  id: string,
  start: WardenRuntimeState,
  write: Write,
  message: string,
  pickup: PickupNudge,
): Promise<NudgePass> {
  const at = new Date(ports.nowMs()).toISOString();
  const launch = await ports.launch(id).catch(() => undefined);
  if (launch === undefined || start.recoveryEpisodes?.[id] !== undefined) return { state: start };
  const proof = { at, launch, phase: 'intended' as const, pickup: { sendId: pickup.sendId, endedAt: pickup.endedAt } };
  if ((await ports.gate(id, 'nudge', proof).catch(() => 'the final check could not be made')) !== undefined)
    return { state: start };
  const row: LadderNudge = {
    at,
    lastAt: at,
    launch,
    tries: 1,
    message,
    phase: 'intended',
    delivery: 'unknown',
    sendId: pickup.sendId,
    closed: true,
  };
  const intent = await put(start, id, row, write);
  // Settled either way: the intent row is removed and any ordinary row of this ferret is put back as it was.
  const settled = async (state: WardenRuntimeState): Promise<WardenRuntimeState> => {
    const { [id]: _intent, ...notes } = state.recoveryNotes ?? {};
    const prior = start.recoveryNotes?.[id];
    const next = { ...state, recoveryNotes: { ...notes, ...(prior === undefined ? {} : { [id]: prior }) } };
    await write(next);
    return next;
  };
  const late = await ports.gate(id, 'nudge', proof).catch(() => 'the final check could not be made');
  // The pick-up's own confirmation is the LAST check: after the intent write and the ordinary gate, right before the submit.
  if (late !== undefined || !(await pickup.confirm().catch(() => false))) return { state: await settled(intent) };
  const base = { at, sessionId: id, action: 'nudge' as const, by: 'warden' as const, actor: 'auto' as const };
  try {
    const send = ports.remedies.nudgeReceipt;
    if (send === undefined) throw Error('delivery cannot be read');
    const receipt = await send.call(ports.remedies, id, message, pickup.sendId);
    const delivery = receipt.state ?? (receipt.delivered ? 'delivered' : 'unknown');
    return {
      state: await settled(intent).catch(() => intent),
      receipt: { ...receipt, sendId: pickup.sendId, state: delivery },
      act: { ...base, outcome: 'done', detail: 'Picked up once after the outage.' },
    };
  } catch (error) {
    // Refused at the call because the internet went: nothing was sent, so there is no act to report; the pick-up may try the same id again.
    if (error instanceof OfflineRefusedError) return { state: await settled(intent).catch(() => intent) };
    // Unknown, not proof of non-delivery: the pick-up reconciles this exact id and never sends under another.
    return {
      state: await settled(intent).catch(() => intent),
      receipt: { delivered: false, sendId: pickup.sendId, state: 'unknown' },
      act: { ...base, outcome: 'failed', detail: 'Pick-up delivery is unknown; this attempt will not be sent again.' },
    };
  }
}

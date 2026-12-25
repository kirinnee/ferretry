import { sameTypedText } from '@ferretry/std';
import {
  type ClockPort,
  lastTypedMs,
  RETRACTION_REPAIR_LIMIT,
  retractedText,
  type SendInterruptCauses,
  type SendLedger,
  type SendRetractionProof,
  type SessionId,
  typesPointer,
} from '../../../contract/index.ts';
import type { LedgerRecord as SendRecord } from '../../../contract/index.ts';

/**
 * &B153 — THE SEND PATH'S RULES FOR TEXT A HARNESS TOOK BACK: a delivered send whose words (or pointer) Claude Code rewound
 * into the composer, which the queue, the Warden and the next send may press Enter on again. `SessionSendService` asks these
 * rules; they read the ports it was built with and press nothing themselves.
 */

/** The proofs these rules read. */
export interface TakenBackPorts {
  readonly retraction?: SendRetractionProof | undefined;
  readonly interruptCauses?: SendInterruptCauses | undefined;
}

/**
 * Whether the box's text is provably a send of ours at all: any unsettled one, or a delivered send the transcript proves
 * was never answered (&B153). WHO STOPPED IT decides too (review of PR 3357): a delivered message typed AS ITSELF is ours
 * only when the newest stop since it was typed was voice mode's speech wins, and no delivered send is ours after a person's
 * stop — the rewind looks the same, and a person who stopped a message meant it to stay unsent. Ours is not the same as
 * pressable — see {@link provablyStranded}.
 */
export async function oursInTheBox(ports: TakenBackPorts, id: SessionId, record: SendRecord): Promise<boolean> {
  if (record.fate !== 'delivered') return true;
  // The rewound words LEFT the prompt once (`rewindMarks`): that repair is over for good, and the same text seen
  // again — retyped or recalled — is the person's (review of PR 3357, fix 2). Nothing else ties the box to the rewind.
  if (record.rewind === 'cleared') return false;
  const stop = ports.interruptCauses?.stoppedSince(id, lastTypedMs(record));
  if (typesPointer(record) ? stop === 'person' : stop !== 'speech-wins') return false;
  const proof = ports.retraction;
  return proof !== undefined && (await proof.unanswered(id, record).catch(() => false));
}

/**
 * Whether a send the box holds may be finished by the daemon: any unsettled send of ours, and a DELIVERED one only when it
 * is {@link oursInTheBox} and has repairs left. A delivered send that was answered and sits there again was put there by a
 * person (a history recall), and an unprovable one is treated the same: nothing is pressed.
 */
export async function provablyStranded(ports: TakenBackPorts, id: SessionId, record: SendRecord): Promise<boolean> {
  // A send-now cut this message off over an empty box: what the box holds is the message that was just stopped, which nothing
  // presses Enter on, not the queue, not the Warden (the new message is the one to go). A box that held it BEFORE the stop is
  // another case: that stop was not over an empty box, and today's Enter stays.
  // A message that went to Claude's OWN queue (`queued`, or typed into a busy pane) was never started, so nobody stopped it: it keeps today's rule.
  if (await cutOffBySendNow(ports, id, record)) return false;
  // A repaired retraction the tracker has not yet settled on its new user record is OPEN WITH EVIDENCE — no other
  // send ever is (`reopenedRetraction`). Nothing proves the box's text is still ours then, so no path presses it.
  if (record.evidence !== undefined && record.fate !== 'delivered') return false;
  if (record.fate !== 'delivered') return true;
  // A BOUNDED repair PER SEND (`RETRACTION_REPAIR_LIMIT`, counted in `retractionRepairs` and nowhere else — the Enters an
  // earlier attempt needed are not repairs): taken back that often, it is escalated and never pressed again.
  return (record.retractionRepairs ?? 0) < RETRACTION_REPAIR_LIMIT && (await oursInTheBox(ports, id, record));
}

/** Whether a send-now stopped the turn this send was answering (over an empty box) after it was typed, and it was not in Claude's own queue. */
export async function cutOffBySendNow(ports: TakenBackPorts, id: SessionId, record: SendRecord): Promise<boolean> {
  return (
    record.fate !== 'queued' &&
    record.busyTyped !== true &&
    // A message that was never typed (kept untyped, or held for a revive) was not cut off by anything: the daemon's retype is the
    // road that types it later, and it must stay open.
    record.untyped !== true &&
    record.held !== true &&
    ports.interruptCauses?.sendNowStoppedSince?.(id, lastTypedMs(record)) === true
  );
}

/** One change to a send's {@link SendRecord.rewind} mark that a look at the box makes. */
export interface RewindMark {
  readonly sendId: string;
  readonly rewind: 'seen' | 'cleared';
}

/** What one look at the box read: the composer's words, and whether it was positively read as an EMPTY, ready prompt. */
export interface BoxReading {
  readonly draft?: string | undefined;
  readonly promptReady: boolean;
}

/**
 * What one look at an IDLE, undialogued box (the caller checks) proves about every delivered send whose text could have
 * been taken back (`retractedText`): the box showing it exactly (`sameTypedText`) is a rewind SEEN; a box READ without it
 * after one was seen — other words, or a positively identified empty prompt (`promptReady`) — means the rewound text LEFT
 * the prompt, and that rewind is CLEARED. A cleared rewind is never repaired: the person took the words out, and anything
 * reading the same that appears after is theirs. A look that read NOTHING — no draft and no ready prompt, as a failed or
 * not-yet-drawn capture reads — is UNKNOWN and changes no mark (review of PR 3357, fix 3: one failed tmux capture read as
 * an empty box retired a real rewind for good and wedged the queue). Pure: the caller writes the marks.
 */
export function rewindMarks(box: BoxReading, records: readonly SendRecord[]): readonly RewindMark[] {
  const { draft } = box;
  // Only a successful read can show the words GONE: changed words, or an empty prompt positively identified as ready.
  const read = draft !== undefined || box.promptReady;
  return records.flatMap((record): RewindMark[] => {
    if (record.rewind === 'cleared') return [];
    const text = retractedText(record, records);
    if (text === undefined) return [];
    const shown = draft !== undefined && sameTypedText(draft, text);
    if (shown && record.rewind === undefined) return [{ sendId: record.sendId, rewind: 'seen' }];
    if (!shown && read && record.rewind === 'seen') return [{ sendId: record.sendId, rewind: 'cleared' }];
    return [];
  });
}

/** Taken-back text is pressed only when the box is EXACTLY it, re-wrapped at most: never clipped or edited, whitespace included. */
export const showsWholeTakenBack = (draft: string, text: string): boolean => sameTypedText(draft, text);

/** The count an Enter on stranded text spends, counted BEFORE the key: a repair of taken-back text, or a nudge. */
export function countedEnter(
  record: SendRecord,
): Pick<SendRecord, 'retractionRepairs'> | Pick<SendRecord, 'submitNudges'> {
  return record.fate === 'delivered'
    ? { retractionRepairs: (record.retractionRepairs ?? 0) + 1 }
    : { submitNudges: (record.submitNudges ?? 0) + 1 };
}

/**
 * &B153: delivered text the harness took back, Entered again, is OPEN again: its delivery was the user record the harness
 * rewound, and only the record this Enter writes can prove it now. Left `delivered` on the old record, it would read "never
 * answered" for good — the new turn answers the NEW record — and a person's later Up-arrow recall of it would qualify for
 * another press.
 *
 * The old evidence STAYS on the record while it is open, so the tracker never settles it on that record again. Its turn is
 * not started again (it already was), and the attempt clock restarts now, like any Enter that took.
 *
 * THE NEWEST RECORD ONLY (review of PR 3357). A claimed key is not enough after a SECOND repair: the ledger keeps one
 * evidence key per send, so the first rewound record is unclaimed again once the second replaced it, and the tracker —
 * taking the earliest unclaimed match from acceptance — settled the send on that ORIGINAL record. So the repair writes a
 * durable floor at its own press (`evidenceNotBefore`, `pressedAt` read BEFORE the key): only a user record written after
 * this Enter can prove it.
 */
export async function reopenedRetraction(
  ports: { readonly ledger: SendLedger; readonly clock: ClockPort },
  id: SessionId,
  record: SendRecord,
  pressedAt: string,
): Promise<SendRecord> {
  const settled = await ports.ledger.settle(id, record.sendId, {
    fate: 'accepted',
    fateAt: undefined,
    typedNotSent: undefined,
    deadlineAt: undefined,
    attemptAt: ports.clock.now(),
    evidenceNotBefore: pressedAt,
    // This rewind is answered by the Enter; only a NEW rewind of the record it writes can be seen (or cleared) next.
    rewind: undefined,
  });
  return settled ?? record;
}

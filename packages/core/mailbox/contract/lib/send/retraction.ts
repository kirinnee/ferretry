import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { SessionId } from '../../session-id.ts';
import type { SendRecord } from '../../stores.ts';
import type { InterruptCause } from '../../wire-send.ts';
import { byHarnessFamily } from '../../harness-family.ts';

/**
 * &B153 — PROVING A HARNESS TOOK DELIVERED TEXT BACK (a pointer or a message typed as itself), rather than a person recalling it.
 *
 * On 2026-11-06 a lead's turn-007 pointer was submitted and Claude Code wrote its user record — then, before
 * any reply, rewound it into the composer. The same pointer can sit in the box for a harmless reason too: a
 * person pressed Up and recalled the last prompt, which the agent had long answered. The screen cannot tell
 * the two apart; the transcript can. Every record Claude writes in answer to a prompt chains to it by
 * `parentUuid`, and a rewound prompt is skipped — the next record parents to the one before it. So a delivered
 * pointer is the harness's to finish ONLY when its own user record is in the transcript and NOTHING names it as
 * a parent. Anything less — another harness, a record outside what was read, an unreadable file — is
 * `unknown`, and an unknown is never pressed: the text stays for a person.
 *
 * A BOUNDED REPAIR PER SEND. The send path presses taken-back text at most `RETRACTION_REPAIR_LIMIT` times (each press
 * reopens the send, and only the NEW user record that press writes can settle it, so every proof is about the newest
 * record); past that it is flagged and escalated, never pressed again. Inline text counts as well as a pointer.
 *
 * DECLARED GAP: the proof says the RECORD was never answered, not who put the text in the box now. A person who
 * clears a taken-back pointer and types or recalls exactly the same pointer gets it pressed. That text is byte for
 * byte this session's own unanswered turn instruction, so the press does what both meant; any edit breaks the exact
 * match and nothing is pressed.
 */

/** What the transcript proves about the answer to one user record. */
export type ReplyProof = 'answered' | 'unanswered' | 'unknown';

/** How many bytes from a transcript's END the proof reads: the newest turn's records sit there. */
const RETRACTION_TAIL_BYTES = 8 * 1024 * 1024;

/** A Claude record id: a UUID. Anything else cannot be searched for safely and proves nothing. */
const RECORD_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Reads `tail` — the end of a Claude transcript, possibly starting mid-record — for the record `key` and for any
 * record answering it. `answered` once any record names it as `parentUuid`; `unanswered` when the record itself
 * is there and none does; `unknown` when the record is not in what was read or the key is not a record id.
 */
export function replyProofInTail(tail: string, key: string): ReplyProof {
  if (!RECORD_KEY.test(key)) return 'unknown';
  if (new RegExp(`"parentUuid"\\s*:\\s*"${key}"`, 'iu').test(tail)) return 'answered';
  return new RegExp(`"uuid"\\s*:\\s*"${key}"`, 'iu').test(tail) ? 'unanswered' : 'unknown';
}

/** Reads the end of a session's transcript. */
export interface SendTranscriptTail {
  /** Up to `bytes` from the end of the session's own transcript, or `undefined` when it cannot be read. */
  tail(id: SessionId, bytes: number): Promise<string | undefined>;
}

/** The send path's port: whether a delivered send's user record is proven never answered. */
export interface SendRetractionProof {
  unanswered(id: SessionId, record: SendRecord): Promise<boolean>;
}

/**
 * The proof over a transcript tail. Only a Claude send settled on its own user record can be proven: that is
 * the harness this was seen in and whose records chain by `parentUuid`. Every failure answers `false`.
 */
export class TranscriptRetractionProof implements SendRetractionProof {
  constructor(
    private readonly transcript: SendTranscriptTail,
    private readonly bytes: number = RETRACTION_TAIL_BYTES,
  ) {}

  async unanswered(id: SessionId, record: SendRecord): Promise<boolean> {
    const evidence = record.evidence;
    if (record.fate !== 'delivered' || !chainsByParent(evidence?.harness) || evidence?.proof !== 'normal-user-record')
      return false;
    const tail = await this.transcript.tail(id, this.bytes).catch(() => undefined);
    return tail !== undefined && replyProofInTail(tail, evidence.key) === 'unanswered';
  }
}

/** What the proof needs of one parsed transcript entry (the harness plugin's reader yields these, never raw records). */
export interface RetractionEntry {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'tool' | 'system';
}

/**
 * {@link replyProofInTail} over the parsed entries a harness plugin's reader yields, oldest first: `unanswered` when the
 * user entry `key` is there and no assistant entry follows it (an assistant entry after it is a reply, or a reply to a
 * later prompt — both are `answered`, the conservative side); `unknown` when the entry is not there or the key is not a
 * record id. A run of entries the reader cut at its start is `unknown` for the same reason a tail cut mid-record is.
 */
export function replyProofInEntries(entries: readonly RetractionEntry[], key: string): ReplyProof {
  if (!RECORD_KEY.test(key)) return 'unknown';
  const at = entries.findIndex(entry => entry.role === 'user' && entry.id.toLowerCase() === key.toLowerCase());
  if (at < 0) return 'unknown';
  return entries.slice(at + 1).some(entry => entry.role === 'assistant') ? 'answered' : 'unanswered';
}

/** Reads a session's parsed transcript entries, oldest first; `undefined` when they cannot be read. */
export interface SendTranscriptEntries {
  entries(id: SessionId): Promise<readonly RetractionEntry[] | undefined>;
}

/**
 * The entries of a ferret's own conversation, read through Ferrets' read-only door (`reading`, &B153): the same
 * reader the send tracker proves a send by, and a read that brings no archived ferret back to the live list. A ferret with no seam, or no entries to read, answers `undefined`.
 */
export const harnessEntries = (ferrets: Pick<FerretsApi, 'reading'>): SendTranscriptEntries => ({
  entries: async id => await (await ferrets.reading?.(id))?.transcript.read(),
});

/** {@link TranscriptRetractionProof}'s rule over parsed entries: the same gate, the same `false` for every failure. */
export class EntriesRetractionProof implements SendRetractionProof {
  constructor(private readonly transcript: SendTranscriptEntries) {}

  async unanswered(id: SessionId, record: SendRecord): Promise<boolean> {
    const evidence = record.evidence;
    if (record.fate !== 'delivered' || !chainsByParent(evidence?.harness) || evidence?.proof !== 'normal-user-record')
      return false;
    const entries = await this.transcript.entries(id).catch(() => undefined);
    return entries !== undefined && replyProofInEntries(entries, evidence.key) === 'unanswered';
  }
}

/**
 * Whether a harness's records chain to the prompt they answer by `parentUuid`, which is what the proof reads. Claude's do;
 * Codex's do not, and a harness this build has no family for is not read as either: no proof, so the pointer is not
 * called taken back (every failure answers `false`).
 */
function chainsByParent(harness: string | undefined): boolean {
  return byHarnessFamily(harness, { claude: () => true, codex: () => false, unknown: () => false });
}

/**
 * WHO STOPPED THE TURN (review of PR 3357, 2026-12-13). Claude Code rewinds a prompt cancelled before its first answer into
 * the box whoever cancelled it, so "unanswered" alone cannot tell voice mode's "speech wins" — a machine rule that stopped
 * the turn because the owner kept talking, whose rewound words the send path should finish — from a person who pressed
 * Interrupt turn (or sent with "now") because they did NOT want that message answered. So every stop the daemon makes is
 * recorded here with its cause, and the send path reads the NEWEST stop made since the send was last typed:
 *
 *   * a message typed AS ITSELF is repaired only when that stop is speech wins; a person's, or none recorded, leaves the
 *     text in the box as the person's draft;
 *   * a pointer (a ferret's turn file, never a person's words) keeps its &B153 rule — a rewind needs no stop at all, as
 *     the first one came from a pending permission prompt — except that a PERSON's stop since it leaves it alone too.
 *
 * Held in memory: a daemon that restarts forgets every stop, and so repairs no rewound message typed as itself.
 */
export interface SendInterruptCauses {
  /** Whose the newest stop of this session's turn made at or after `sinceMs` was; `undefined` when none was recorded. */
  stoppedSince(id: SessionId, sinceMs: number): StopCause | undefined;
  /**
   * The id of the send a SEND-NOW's stop cut off, when that stop came after `sinceMs` over a box that was EMPTY when it was pressed:
   * the newest message typed then (`cutOffCandidate`). What the box holds afterwards is that message, rewound by the harness: Enter is
   * never pressed on it and the daemon never types it again by itself (the new message is the one to go). A harness or a log that
   * cannot say leaves the method out.
   */
  cutOffSince?(id: SessionId, sinceMs: number): string | undefined;
}

/** Whose a stop was: a machine rule's that named itself, or a person's (every stop that named no cause). */
export type StopCause = InterruptCause | 'person';

/** One recorded stop: when it was pressed, and whose it was. */
export interface RecordedStop {
  readonly atMs: number;
  readonly cause: StopCause;
  /** The send this send-now's stop cut off (the box held nothing when it was pressed). */
  readonly cutOffSendId?: string;
}

/** The record of the daemon's own turn stops, newest per session: written by every stop, read by the send path. */
export class InterruptCauseLog implements SendInterruptCauses {
  private readonly last = new Map<SessionId, RecordedStop>();

  /**
   * A stop pressed at `atMs`; `undefined` is a person's (or any caller's that named no cause). Answers the stop it
   * replaced, for {@link restore} when this one turns out never to have been pressed.
   */
  stopped(
    id: SessionId,
    atMs: number,
    cause: InterruptCause | undefined,
    cutOffSendId?: string,
  ): RecordedStop | undefined {
    const before = this.last.get(id);
    this.last.set(id, {
      atMs,
      cause: cause ?? 'person',
      ...(cutOffSendId === undefined ? {} : { cutOffSendId }),
    });
    return before;
  }

  /** Puts back the stop recorded before one that was refused, unless a newer stop has been recorded since (`ownAtMs` is the refused one's). */
  restore(id: SessionId, before: RecordedStop | undefined, ownAtMs?: number): void {
    if (ownAtMs !== undefined && this.last.get(id)?.atMs !== ownAtMs) return;
    if (before === undefined) this.last.delete(id);
    else this.last.set(id, before);
  }

  stoppedSince(id: SessionId, sinceMs: number): StopCause | undefined {
    const stop = this.last.get(id);
    return stop !== undefined && stop.atMs >= sinceMs ? stop.cause : undefined;
  }

  /** Strictly after `sinceMs`: a stop in the same millisecond as a send's typing is not read as made after it. */
  cutOffSince(id: SessionId, sinceMs: number): string | undefined {
    const stop = this.last.get(id);
    return stop !== undefined && stop.atMs > sinceMs ? stop.cutOffSendId : undefined;
  }
}

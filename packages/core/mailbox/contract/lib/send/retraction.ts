import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { SessionId } from '../../session-id.ts';
import type { SendRecord } from '../../stores.ts';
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
 * The entries of a ferret's own conversation, read through the harness seam Ferrets hands out for it (&B153): the same
 * reader the send tracker proves a send by. A ferret with no seam, or no entries to read, answers `undefined`.
 */
export const harnessEntries = (ferrets: Pick<FerretsApi, 'harness'>): SendTranscriptEntries => ({
  entries: async id => await (await ferrets.harness?.(id))?.transcript.read(),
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

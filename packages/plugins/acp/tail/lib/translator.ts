import type {
  RegisterOp,
  SendProof,
  TailGap,
  Translator,
  TranslatorInput,
  TranslatorOutput,
  TurnValue,
  UnifiedRecord,
  UsageValue,
} from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { interpretLine } from './entry.ts';

/** Where the reader stopped: a position only, never the file's words. */
const cursorSchema = z.strictObject({
  v: z.literal(1),
  f: z.string().regex(/^[0-9a-f]{8}$/u),
  o: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

/** Eight hex characters of FNV-1a over the file's own name (one per ferret and session), and never the name itself. */
function fingerprint(file: string): string {
  const name = file.slice(file.lastIndexOf('/') + 1);
  let hash = 0x811c9dc5;
  for (let index = 0; index < name.length; index += 1)
    hash = Math.imul(hash ^ name.charCodeAt(index), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

function heldBy(cursor: string | undefined): z.infer<typeof cursorSchema> | undefined {
  if (cursor === undefined) return undefined;
  try {
    return cursorSchema.safeParse(JSON.parse(cursor)).data;
  } catch {
    return undefined;
  }
}

/** The line's text, or `undefined` when its bytes are not valid UTF-8. */
function decoded(decoder: TextDecoder, bytes: Uint8Array): string | undefined {
  try {
    return decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

function fromFile(
  input: Extract<TranslatorInput<never>['input'], { source: 'transcript' }>,
  cursor: string | undefined,
  own: boolean,
): TranslatorOutput {
  const file = fingerprint(input.file);
  const held = heldBy(cursor);
  // The same file read from anywhere but where it stopped means bytes were left out. Another file is another session.
  const gaps: TailGap[] = held?.f === file && held.o !== input.from ? [{ reason: 'source-rotated' }] : [];
  /** A complete line the runner could not have written (not JSON, not one of its records) is lost: one gap says so, per read. */
  let unreadable = false;
  const records: UnifiedRecord[] = [];
  const proofs: SendProof[] = [];
  let turn: TurnValue | undefined;
  let usage: UsageValue | undefined;
  // Strict: a line with bytes that are not UTF-8 is not the runner's line (it would otherwise read as replacement characters).
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let begin = 0;
  // Whole lines only: a line counts once its newline is written.
  for (let end = input.bytes.indexOf(0x0a); end >= 0; end = input.bytes.indexOf(0x0a, begin)) {
    const offset = input.from + begin;
    const length = end - begin;
    const text = decoded(decoder, input.bytes.subarray(begin, end));
    begin = end + 1;
    // A blank line (empty, or only spaces) carries no data and the runner never writes one: it is no loss.
    if (text !== undefined && text.trim() === '') continue;
    const read = text === undefined ? undefined : interpretLine(text, own);
    if (read === undefined) {
      unreadable = true;
      continue;
    }
    if (read.gap === true) unreadable = true;
    if (read.turn !== undefined) turn = { state: read.turn, since: read.at };
    if (read.usage !== undefined) usage = read.usage;
    if (read.row === undefined) continue;
    const recordId = `acp:${file}:${read.numbered ?? offset}`;
    records.push({ recordId, ...read.row, at: read.at, source: { via: 'transcript', offset, length } });
    // A send over the protocol carries no id of ours into the record: the person's own words are what prove it arrived.
    if (read.row.kind === 'user') proofs.push({ key: recordId, recordId, via: 'transcript' });
  }
  // One gap for the lines of this read, beside the jump's, if there was one: each says its own loss.
  if (unreadable) gaps.push({ reason: 'source-rotated' });
  const registers: RegisterOp[] = [];
  if (turn !== undefined) registers.push({ register: 'turn', value: turn });
  if (usage !== undefined) registers.push({ register: 'usage', value: usage });
  return {
    records,
    registers,
    proofs,
    gaps,
    cursor: JSON.stringify({ v: 1, f: file, o: input.from + begin }),
    consumed: begin,
  };
}

/**
 * The translator for the ACP runner's own `acp-v1` record file (one masked record per line, append-only). It yields the person's
 * words (and the proof of the send), the agent's replies (one record holds a whole message), tool calls and results, what was
 * asked of a person and chosen, errors, the turn's borders, and the `turn` and `usage` registers. Reasoning never.
 *
 * What it does NOT do: no `partial` (the runner writes a reply when the message ends), no `approvals` (the record names no
 * request a person could answer through the log).
 *
 * Pure and incremental: no I/O, no clock, no masking (the runner masked each line before writing it, the runtime masks again).
 */
export function createAcpTranslator({ own }: { readonly own: boolean }): Translator<never> {
  return {
    harness: 'acp',
    toolIds: 'opaque',
    translate: ({ input, cursor }) =>
      input.source === 'transcript'
        ? fromFile(input, cursor, own)
        : { records: [], registers: [], proofs: [], gaps: [], cursor: cursor ?? '', consumed: 0 },
  };
}

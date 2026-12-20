import type {
  RegisterOp,
  TailGap,
  Translator,
  TranslatorInput,
  TranslatorOutput,
  UnifiedRecord,
  SendProof,
} from '@ferretry/core-ferrets/contract';
import { decodeCursor, encodeCursor, fileFingerprint, MAX_ASKING } from './cursor.ts';
import { closing, type Context, interpretLine, type TurnDecision } from './entry.ts';
import { splitLines } from './lines.ts';
import type { Instant } from '@ferretry/std';

const KIRO_HARNESS = 'kiro';

type Json = Record<string, unknown>;

/** The object a line holds, or `undefined` for text that is not JSON or not an object. */
function parseObject(text: string): Json | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
  } catch {
    return undefined;
  }
}

function fromMessages(
  input: Extract<TranslatorInput<never>['input'], { source: 'transcript' }>,
  cursor: string | undefined,
): TranslatorOutput {
  const file = fileFingerprint(input.file);
  const held = decodeCursor(cursor);
  // The reader must continue exactly where it stopped, in the same file. Anything else means bytes were left out
  // (another session file, a file written over from the start, a jump forward): said as a gap, never silently.
  const rotated = held !== undefined && (held.file !== file || held.offset !== input.from);
  const gaps: TailGap[] = rotated ? [{ reason: 'source-rotated' }] : [];
  const continuing = held !== undefined && !rotated;
  let skipped = continuing ? held.skipped : 0;
  let context: Context = continuing
    ? { asking: held.asking, ...(held.turn === undefined ? {} : { turn: held.turn }) }
    : { asking: [] };

  const { lines, consumed } = splitLines(input.bytes);
  const records: UnifiedRecord[] = [];
  const proofs: SendProof[] = [];
  // What the old position left open can never be closed from the new one: close it now.
  const approvals: RegisterOp[] = rotated ? [...closing(held.asking)] : [];
  let turn: TurnDecision | undefined;
  let latest: Instant | undefined;
  for (const line of lines) {
    const parsed = parseObject(line.text);
    const read = parsed === undefined ? undefined : interpretLine({ line: parsed, context });
    // A line that is not JSON, has no usable id, or is a type this reader does not know is COUNTED, never an error.
    if (read === undefined || read.skipped === true) skipped += 1;
    if (read === undefined) continue;
    context = read.context;
    records.push(...read.records);
    proofs.push(...read.proofs);
    approvals.push(...read.approvals);
    if (read.at !== undefined) latest = read.at;
    if (read.turn !== undefined) turn = { ...read.turn, at: read.turn.at ?? latest };
  }

  const registers: RegisterOp[] = [...approvals];
  if (turn?.at !== undefined)
    registers.push({
      register: 'turn',
      value: { state: turn.state, since: turn.at, ...(turn.turnId === undefined ? {} : { turnId: turn.turnId }) },
    });
  return {
    records,
    registers,
    proofs,
    gaps,
    cursor: encodeCursor({
      file,
      offset: input.from + consumed,
      skipped,
      asking: context.asking.slice(-MAX_ASKING),
      ...(context.turn === undefined ? {} : { turn: context.turn }),
    }),
    consumed,
  };
}

/**
 * The translator for Kiro: its own saved conversation, `sessions/<hash>/sess_<id>/messages.jsonl` (kiro-cli 3.11.1), read
 * incrementally. Both routes write it (a pane `kiro-cli chat` and `kiro-cli acp` run the same engine; the ACP route's store
 * is NOT measured). It yields the person's words (and the proof of the send: the user line's own id), Kiro's replies (never its
 * private `Reasoning`), tool calls and results, turn start and end, the `turn` register, and a permission question as an
 * approval from the moment Kiro asks until the answer. It reads no `usage`: Kiro's counters are credits, not tokens.
 *
 * It reads NO pane: a question is in the file, so a look at the screen adds nothing. A Kiro that writes no such file (a
 * release before 3.11) gives it no bytes; "the file is missing" is the Tail host's to say, not a translator's.
 *
 * Pure and incremental: no I/O, no clock, no masking (the runtime masks once, after this). The cursor is a position and
 * bounded ids only. A line is consumed only when its newline has been written, so a partial last line is read again.
 */
export function createKiroTranslator(): Translator<never> {
  return {
    harness: KIRO_HARNESS,
    translate: ({ input, cursor }) => {
      switch (input.source) {
        case 'transcript':
          return fromMessages(input, cursor);
        case 'pane':
        case 'protocol':
          return { records: [], registers: [], proofs: [], gaps: [], cursor: cursor ?? '', consumed: 0 };
      }
    },
  };
}

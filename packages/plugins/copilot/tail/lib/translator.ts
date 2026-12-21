import type {
  RegisterOp,
  SendProof,
  TailGap,
  Translator,
  TranslatorInput,
  TranslatorOutput,
  UnifiedRecord,
  UsageValue,
} from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { copilotFooter } from '../../daemon/lib/screen.ts';
import { decodeCursor, encodeCursor, fileFingerprint } from './cursor.ts';
import { interpretEvent } from './entry.ts';
import { splitLines } from './lines.ts';

const COPILOT_HARNESS = 'copilot';

/** What a pane look leaves as its cursor: a look is whole, so there is no position to keep. */
const PANE_CURSOR = 'pane';

/** The object a line holds, or `undefined` for text that is not JSON. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function fromPane(look: string, at: Instant, cursor: string | undefined): TranslatorOutput {
  const state = copilotFooter(look);
  const registers: readonly RegisterOp[] =
    state === undefined
      ? []
      : [{ register: 'turn', value: { state: state === 'working' ? 'working' : 'idle', since: at } }];
  return {
    records: [],
    registers,
    proofs: [],
    gaps: [],
    cursor: cursor ?? PANE_CURSOR,
    consumed: registers.length === 0 ? 0 : 1,
  };
}

function fromEvents(
  input: Extract<TranslatorInput<never>['input'], { source: 'transcript' }>,
  cursor: string | undefined,
): TranslatorOutput {
  const file = fileFingerprint(input.file);
  const held = decodeCursor(cursor);
  // The reader must continue exactly where it stopped, in the same file. Anything else means bytes were left out
  // (another session's file, a file written over from the start, a jump forward): said as a gap, never silently.
  const rotated = held !== undefined && (held.file !== file || held.offset !== input.from);
  const gaps: TailGap[] = rotated ? [{ reason: 'source-rotated' }] : [];
  let skipped = held !== undefined && !rotated ? held.skipped : 0;

  const { lines, consumed } = splitLines(input.bytes);
  const records: UnifiedRecord[] = [];
  const proofs: SendProof[] = [];
  let working: Instant | undefined;
  let usage: UsageValue | undefined;
  for (const line of lines) {
    const read = interpretEvent(parseJson(line.text));
    // A line that is not JSON, not an event, of a type this reader does not know, or missing what its record needs is COUNTED.
    if (read === undefined) {
      skipped += 1;
      continue;
    }
    if ('ignored' in read) continue;
    // Every record of a line says where the line is: where it starts in the file and its own bytes.
    const place = { via: 'transcript' as const, offset: input.from + line.offset, length: line.length };
    records.push(...read.records.map(record => ({ ...record, source: place })));
    proofs.push(...read.proofs);
    if (read.working === true) working = read.at;
    if (read.usage !== undefined) usage = read.usage;
  }

  // Copilot writes no turn event: a person's words or a reply say the turn is at work; only the screen says it is over.
  const registers: RegisterOp[] = [];
  if (working !== undefined) registers.push({ register: 'turn', value: { state: 'working', since: working } });
  if (usage !== undefined) registers.push({ register: 'usage', value: usage });
  return {
    records,
    registers,
    proofs,
    gaps,
    cursor: encodeCursor({ file, offset: input.from + consumed, skipped }),
    consumed,
  };
}

/**
 * The translator for Copilot: its own session log, `session-state/<id>/events.jsonl` (one `{ id, type, timestamp, data }` event
 * per line), read incrementally, and a masked look at its pane. It yields the person's words (and the proof of the send: the
 * user event's own id), replies, tool calls and results, the `turn` register and `usage` (uncached input and output tokens).
 *
 * What it does NOT do: no `partial` (a cursor holds no text, so deltas cannot be joined across reads; the whole reply arrives as
 * its `assistant.message`), no `approvals` (no permission event or screen has been captured), and no idle from the file (it
 * writes no turn end: the pane footer is the only thing that says the turn is over). It reads nothing from `copilot --acp`:
 * whether that route writes the same file is NOT measured.
 *
 * Pure and incremental: no I/O, no clock, no masking (the runtime masks once, after this). The cursor is a position and a count
 * only. A line is consumed only when its newline has been written, so a partial last line is read again.
 */
export function createCopilotTranslator(): Translator<never> {
  return {
    harness: COPILOT_HARNESS,
    translate: ({ input, cursor }) => {
      switch (input.source) {
        case 'transcript':
          return fromEvents(input, cursor);
        case 'pane':
          return fromPane(input.look, input.at, cursor);
        case 'protocol':
          return { records: [], registers: [], proofs: [], gaps: [], cursor: cursor ?? '', consumed: 0 };
      }
    },
  };
}

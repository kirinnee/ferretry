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
import { InstantSchema, type Instant } from '@ferretry/std';
import { MAX_STARTS, decodeCursor, encodeCursor, fileFingerprint } from './cursor.ts';
import { type TurnDecision, interpretLine } from './entry.ts';
import { splitLines } from './lines.ts';
import { paneAsking, paneRegisters } from './pane.ts';

const CLAUDE_HARNESS = 'claude-code';

/** What a pane look leaves as its cursor: a look is whole, so there is no position to keep. */
const PANE_CURSOR = 'pane';
/** What the cursor says after a look that showed a permission prompt: the next look without it says the turn went on. */
const PANE_ASKING = 'pane:asking';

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

function fromPane(look: string, at: Instant, cursor: string | undefined): TranslatorOutput {
  const registers = paneRegisters(look, at, cursor === PANE_ASKING);
  const asking = paneAsking(look);
  return {
    records: [],
    registers,
    proofs: [],
    gaps: [],
    cursor: asking ? PANE_ASKING : cursor === PANE_ASKING ? PANE_CURSOR : (cursor ?? PANE_CURSOR),
    consumed: registers.length === 0 ? 0 : 1,
  };
}

function fromTranscript(
  input: Extract<TranslatorInput<never>['input'], { source: 'transcript' }>,
  cursor: string | undefined,
): TranslatorOutput {
  const file = fileFingerprint(input.file);
  const held = decodeCursor(cursor);
  // The reader must continue exactly where it stopped, in the same file. Anything else means bytes were left out
  // (another file, a file written over from the start, a jump forward): said as a gap, never silently.
  const rotated = held !== undefined && (held.file !== file || held.offset !== input.from);
  const gaps: TailGap[] = rotated ? [{ reason: 'source-rotated' }] : [];
  let skipped = held === undefined || rotated ? 0 : held.skipped;

  const { lines, consumed } = splitLines(input.bytes);
  const records: UnifiedRecord[] = [];
  const proofs: SendProof[] = [];
  // Claude's `call-started` lines (written after hooks, permission and queueing): only the id and the time are kept, until the result.
  const started = new Map<string, Instant>();
  for (const [id, time] of held === undefined || rotated ? [] : (held.started ?? [])) {
    const at = InstantSchema.safeParse(time);
    if (at.success) started.set(id, at.data);
  }
  let turn: TurnDecision | undefined;
  let usage: UsageValue | undefined;
  let latest: Instant | undefined;
  for (const line of lines) {
    const parsed = parseObject(line.text);
    if (parsed === undefined) {
      skipped += 1;
      continue;
    }
    if (parsed.type === 'call-started') {
      const at = InstantSchema.safeParse(parsed.timestamp);
      if (typeof parsed.toolUseId === 'string' && at.success) {
        started.delete(parsed.toolUseId);
        started.set(parsed.toolUseId, at.data);
        if (started.size > MAX_STARTS) started.delete(started.keys().next().value as string);
      }
      continue; // the whole line is dropped here: its input never leaves the translator
    }
    const read = interpretLine(parsed, input.from + line.offset);
    if (read === undefined) continue;
    // Every record of a line says where the line is: where it starts in the file and its own bytes.
    const source = { via: 'transcript' as const, offset: input.from + line.offset, length: line.length };
    records.push(
      ...read.records.map(record => {
        const startedAt =
          record.kind === 'tool-result' && record.tool !== undefined ? started.get(record.tool.id) : undefined;
        if (startedAt !== undefined && record.tool !== undefined) started.delete(record.tool.id);
        return { ...record, source, ...(startedAt === undefined ? {} : { startedAt }) };
      }),
    );
    proofs.push(...read.proofs);
    if (read.at !== undefined) latest = read.at;
    if (read.turn !== undefined) turn = { state: read.turn.state, at: read.turn.at ?? latest };
    if (read.usage !== undefined) usage = read.usage;
  }

  const registers: RegisterOp[] = [];
  if (turn?.at !== undefined) registers.push({ register: 'turn', value: { state: turn.state, since: turn.at } });
  if (usage !== undefined) registers.push({ register: 'usage', value: usage });
  return {
    records,
    registers,
    proofs,
    gaps,
    cursor: encodeCursor({
      file,
      offset: input.from + consumed,
      skipped,
      started: [...started].map(([id, time]) => [id, time as string] as const),
    }),
    consumed,
  };
}

/**
 * Claude Code's translator: its transcript (the session JSONL, read incrementally) and a masked look at its pane, as
 * unified records, `turn` and `usage` registers and one send proof per message the person sent.
 *
 * Pure and incremental: no I/O, no clock, no masking (the runtime masks once, after this). The cursor is a position
 * only. A line is consumed only when its newline has been written, so a partial last line is read again next time.
 */
export function createClaudeTranslator(): Translator<never> {
  return {
    harness: CLAUDE_HARNESS,
    translate: ({ input, cursor }) => {
      switch (input.source) {
        case 'transcript':
          return fromTranscript(input, cursor);
        case 'pane':
          return fromPane(input.look, input.at, cursor);
        case 'protocol':
          // Claude Code is typed: it has no protocol events. Nothing is consumed, so nothing is lost.
          return { records: [], registers: [], proofs: [], gaps: [], cursor: cursor ?? '', consumed: 0 };
      }
    },
  };
}

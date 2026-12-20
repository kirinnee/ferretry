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
import { decodeCursor, encodeCursor, fileFingerprint } from './cursor.ts';
import { type TurnContext, type TurnDecision, interpretLine } from './entry.ts';
import { splitLines } from './lines.ts';
import { paneAsking, paneRegisters } from './pane.ts';

const CODEX_HARNESS = 'codex';

/** What a pane look leaves as its cursor: a look is whole, so there is no position to keep. */
const PANE_CURSOR = 'pane';
/** What the cursor says after a look that showed an approval: the next look without it says the turn went on. */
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
  return {
    records: [],
    registers,
    proofs: [],
    gaps: [],
    cursor: paneAsking(look) ? PANE_ASKING : cursor === PANE_ASKING ? PANE_CURSOR : (cursor ?? PANE_CURSOR),
    consumed: registers.length === 0 ? 0 : 1,
  };
}

function fromRollout(
  input: Extract<TranslatorInput<never>['input'], { source: 'transcript' }>,
  cursor: string | undefined,
): TranslatorOutput {
  const file = fileFingerprint(input.identity === undefined ? input.file : `${input.file}\0${input.identity}`);
  const held = decodeCursor(cursor);
  // The reader must continue exactly where it stopped, in the same file. Anything else means bytes were left out
  // (another rollout, a file written over from the start, a jump forward): said as a gap, never silently.
  const rotated = held !== undefined && (held.file !== file || held.offset !== input.from);
  const gaps: TailGap[] = rotated ? [{ reason: 'source-rotated' }] : [];
  const continuing = held !== undefined && !rotated;
  let skipped = continuing ? held.skipped : 0;
  let context: TurnContext = continuing
    ? {
        proved: held.proved,
        ...(held.turn === undefined ? {} : { turn: held.turn }),
        ...(held.user === undefined ? {} : { user: held.user }),
      }
    : { proved: false };

  const { lines, consumed } = splitLines(input.bytes);
  const records: UnifiedRecord[] = [];
  const proofs: SendProof[] = [];
  let turn: TurnDecision | undefined;
  let usage: UsageValue | undefined;
  let latest: Instant | undefined;
  for (const line of lines) {
    const parsed = parseObject(line.text);
    if (parsed === undefined) {
      skipped += 1;
      continue;
    }
    const read = interpretLine(parsed, input.from + line.offset, context, file);
    if (read === undefined) continue;
    context = read.context;
    // Every record of a line says where the line is: where it starts in the file and its own bytes.
    const place = { via: 'transcript' as const, offset: input.from + line.offset, length: line.length };
    records.push(...read.records.map(record => ({ ...record, source: place })));
    proofs.push(...read.proofs);
    if (read.at !== undefined) latest = read.at;
    if (read.turn !== undefined) turn = { ...read.turn, at: read.turn.at ?? latest };
    if (read.usage !== undefined) usage = read.usage;
  }

  const registers: RegisterOp[] = [];
  if (turn?.at !== undefined)
    registers.push({
      register: 'turn',
      value: { state: turn.state, since: turn.at, ...(turn.turnId === undefined ? {} : { turnId: turn.turnId }) },
    });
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
      proved: context.proved,
      ...(context.turn === undefined ? {} : { turn: context.turn }),
      ...(context.user === undefined ? {} : { user: context.user }),
    }),
    consumed,
  };
}

/**
 * The translator for Codex on either launch channel: its durable rollout (the session JSONL, read incrementally)
 * and a masked look at its pane become unified records, `turn` and `usage` registers and send proofs. A user record
 * proves its client message id when present; otherwise the turn's first message uses Codex's turn id.
 *
 * Pure and incremental: no I/O, no clock, no masking (the runtime masks once, after this). The cursor is a position
 * and bounded ids only. A line is consumed only when its newline has been written, so a partial last line is read
 * again next time. Streaming drafts stay on the daemon's shared app-server connection.
 */
export function createCodexTranslator(): Translator<never> {
  return {
    harness: CODEX_HARNESS,
    translate: ({ input, cursor }) => {
      switch (input.source) {
        case 'transcript':
          return fromRollout(input, cursor);
        case 'pane':
          return fromPane(input.look, input.at, cursor);
        case 'protocol':
          // The rollout supplies the durable record; this translator consumes no socket events.
          return { records: [], registers: [], proofs: [], gaps: [], cursor: cursor ?? '', consumed: 0 };
      }
    },
  };
}

import type {
  ApprovalOption,
  RegisterOp,
  SendProof,
  Translator,
  TranslatorOutput,
  UnifiedRecord,
} from '@ferretry/core-ferrets/contract';
import { decodeCursor, encodeCursor } from './cursor.ts';
import type { AgyEvent } from './events.ts';
import { paneAsking, paneRegisters } from './pane.ts';

const ANTIGRAVITY_HARNESS = 'antigravity';

/**
 * What a pane look leaves as its cursor: a look is whole, so there is no position to keep, only whether the last look found
 * agy parked on a question. A typed agy has no transcript to say the turn went on, so the first look without a question after
 * one says it.
 */
const PANE_CURSOR = 'pane';
const PANE_ASKING = 'pane:asking';

/** What a person can answer an offer with, by the one-time and always kinds agy offers. */
const ANSWER: Readonly<Record<string, ApprovalOption>> = {
  allow_once: 'accept',
  allow_always: 'accept-session',
  reject_once: 'decline',
  reject_always: 'decline',
};

/** What a turn that stopped with an error says: agy's own words are not in the frame. */
const ERROR_STOP_TEXT = 'The agent stopped with an error.';

const recordOf = {
  message: (messageId: string) => `agy:msg:${messageId}`,
  tool: (toolId: string) => `agy:tool:${toolId}`,
  prompt: (requestId: string) => `agy:prompt:${requestId}`,
  turn: (requestId: string, label: string) => `agy:turn:${requestId}:${label}`,
};

/** The turn a record belongs to, when one is open. */
const inTurn = (turn: string | undefined): { readonly turnId?: string } => (turn === undefined ? {} : { turnId: turn });

interface Read {
  readonly records: UnifiedRecord[];
  readonly proofs: SendProof[];
  readonly registers: RegisterOp[];
  turn: string | undefined;
}

function read(event: AgyEvent, out: Read): void {
  switch (event.t) {
    case 'prompt-sent': {
      const recordId = recordOf.prompt(event.requestId);
      out.turn = event.requestId;
      out.records.push(
        {
          recordId: recordOf.turn(event.requestId, 'start'),
          kind: 'turn',
          text: 'start',
          turnId: event.requestId,
          at: event.at,
        },
        { recordId, kind: 'user', text: event.text, turnId: event.requestId, at: event.at },
      );
      // agy has no echo of its own: the request leaving IS the delivery, keyed by the request id we chose.
      out.proofs.push({ key: event.requestId, recordId, via: 'protocol-echo' });
      out.registers.push({ register: 'turn', value: { state: 'working', turnId: event.requestId, since: event.at } });
      return;
    }
    case 'message': {
      const recordId = recordOf.message(event.messageId);
      if (!event.done) {
        out.registers.push({ register: 'partial', value: { recordId, text: event.text } });
        return;
      }
      out.records.push({ recordId, kind: 'assistant-text', text: event.text, ...inTurn(out.turn), at: event.at });
      out.registers.push({ register: 'partial', value: null });
      return;
    }
    case 'tool': {
      const base = recordOf.tool(event.toolId);
      const tool = { name: event.name ?? 'tool', id: event.toolId };
      const text = event.text === undefined ? {} : { text: event.text };
      out.records.push(
        event.phase === 'call'
          ? { recordId: base, kind: 'tool-call', tool, ...text, ...inTurn(out.turn), at: event.at }
          : { recordId: `${base}:result`, kind: 'tool-result', tool, ...text, ...inTurn(out.turn), at: event.at },
      );
      return;
    }
    case 'asked': {
      const options = [...new Set(event.options.map(option => ANSWER[option] as ApprovalOption))];
      out.registers.push(
        {
          register: 'approvals',
          upsert: { id: event.askId, kind: 'permission', summary: event.title ?? 'agy asks for permission', options },
        },
        { register: 'turn', value: { state: 'waiting_approval', ...inTurn(out.turn), since: event.at } },
      );
      return;
    }
    case 'answered':
      out.registers.push({ register: 'approvals', remove: event.askId });
      // Working again only when nobody is left to ask: another request may still be waiting on a person.
      if (event.open === 0)
        out.registers.push({ register: 'turn', value: { state: 'working', ...inTurn(out.turn), since: event.at } });
      return;
    case 'prompt-ended': {
      const stopped = event.stopReason === 'cancelled';
      out.records.push({
        recordId: recordOf.turn(event.requestId, 'end'),
        kind: 'turn',
        text: stopped ? 'aborted' : 'end',
        turnId: event.requestId,
        at: event.at,
      });
      if (event.stopReason === 'error')
        out.records.push({
          recordId: recordOf.turn(event.requestId, 'error'),
          kind: 'error',
          text: ERROR_STOP_TEXT,
          turnId: event.requestId,
          at: event.at,
        });
      out.registers.push(
        { register: 'partial', value: null },
        { register: 'turn', value: { state: stopped ? 'stopped' : 'idle', turnId: event.requestId, since: event.at } },
      );
      // Only the two counts the register names: agy's usage object carries more (cached, thought, total) that is not ours to pass on.
      if (event.usage !== undefined) {
        const { inputTokens, outputTokens } = event.usage;
        out.registers.push({
          register: 'usage',
          value: {
            ...(inputTokens === undefined ? {} : { inputTokens }),
            ...(outputTokens === undefined ? {} : { outputTokens }),
            at: event.at,
          },
        });
      }
      out.turn = undefined;
    }
  }
}

/** One change per register is what the tail applies: the newest turn, partial and usage, and every approvals change in order. */
function newest(ops: readonly RegisterOp[]): readonly RegisterOp[] {
  const last = (name: RegisterOp['register']) => ops.findLast(op => op.register === name);
  const single = (['turn', 'partial', 'usage'] as const).flatMap(name => {
    const op = last(name);
    return op === undefined ? [] : [op];
  });
  return [...ops.filter(op => op.register === 'approvals'), ...single];
}

function fromProtocol(events: readonly AgyEvent[], cursor: string | undefined): TranslatorOutput {
  const out: Read = { records: [], proofs: [], registers: [], turn: decodeCursor(cursor)?.turn };
  for (const event of events) read(event, out);
  return {
    records: out.records,
    registers: newest(out.registers),
    proofs: out.proofs,
    gaps: [],
    cursor: encodeCursor(out.turn === undefined ? {} : { turn: out.turn }),
    consumed: events.length,
  };
}

/**
 * The translator for Antigravity. It reads two sources:
 *
 * - `protocol`: the events of an `agy acp` the Tail follows (`events.ts`, folded from its JSON-RPC frames by `frames.ts`):
 *   the person's prompt as a user record and the send's proof (keyed by our own request id), agent messages (a `partial`
 *   register while one is written, a record when it ends), tool calls and results, permission requests as approvals, the
 *   turn's state and its usage. agy's thoughts are not conversation and never become a record.
 * - `pane`: a masked look at an agy in a terminal (`channel: typed`): a question panel it is parked on, and the first look
 *   after one that no longer shows it (the turn went on).
 *
 * It reads NO transcript: agy's own conversation store is SQLite holding protobuf, undocumented, so it is not parsed
 * (spike S6). A typed agy therefore has no records; the proof of its sends is the Tail's own.
 *
 * Pure and incremental: no I/O, no clock, no masking (the runtime masks once, after this). The cursor is the open
 * turn's id only.
 */
export function createAntigravityTranslator(): Translator<AgyEvent> {
  return {
    harness: ANTIGRAVITY_HARNESS,
    translate: ({ input, cursor }) => {
      switch (input.source) {
        case 'protocol':
          return fromProtocol(input.events, cursor);
        case 'pane': {
          const was = cursor === PANE_ASKING;
          const asking = paneAsking(input.look);
          const registers = paneRegisters(asking, was, input.at);
          return {
            records: [],
            registers,
            proofs: [],
            gaps: [],
            cursor: asking ? PANE_ASKING : was ? PANE_CURSOR : (cursor ?? PANE_CURSOR),
            consumed: registers.length === 0 ? 0 : 1,
          };
        }
        case 'transcript':
          return { records: [], registers: [], proofs: [], gaps: [], cursor: cursor ?? '', consumed: 0 };
      }
    },
  };
}

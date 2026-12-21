import type {
  ApprovalAsk,
  ApprovalOption,
  RegisterOp,
  SendProof,
  TurnState,
  UnifiedRecord,
} from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs, type Instant } from '@ferretry/std';
import { MAX_ASKING, usableToken } from './cursor.ts';

type Json = Record<string, unknown>;

/** What the reader carries from one line to the next: the open turn and the questions still waiting on a person. */
export interface Context {
  readonly turn?: string;
  readonly asking: readonly string[];
}

/** One line of `messages.jsonl`: its parsed object. */
export interface Frame {
  readonly line: Json;
  readonly context: Context;
}

/** The turn state a line decides; `at` is the line's own time. */
export interface TurnDecision {
  readonly state: TurnState;
  readonly turnId?: string;
  readonly at: Instant | undefined;
}

export interface Interpreted {
  readonly records: readonly UnifiedRecord[];
  readonly proofs: readonly SendProof[];
  readonly approvals: readonly RegisterOp[];
  readonly turn?: TurnDecision;
  readonly at?: Instant;
  readonly context: Context;
  /** Set when the line is one of the types the reader knows it does not read, or one it does not know at all. */
  readonly skipped?: boolean;
}

/**
 * Types of line this reader sets aside ON PURPOSE, and never lets into a record, a register or a gap: the model's private
 * thinking is an `assistant` line with another `operationType` (handled below), and these are the rest. `session_start` carries
 * the system prompt and `agent_note` a note to the model; neither is conversation. The others are counters and bookkeeping.
 */
const NEVER: ReadonlySet<string> = new Set([
  'session_start',
  'agent_note',
  'session_metadata',
  'session_event',
  'usage_summary',
]);

/** The register changes that close these questions. */
export const closing = (asking: readonly string[]): readonly RegisterOp[] =>
  asking.map(open => ({ register: 'approvals', remove: open }));

/** What a person can answer an offer with, by the kinds Kiro names for them. */
const ANSWER: Readonly<Record<string, ApprovalOption>> = {
  allow_once: 'accept',
  allow_always: 'accept-session',
  reject_once: 'decline',
  reject_always: 'decline',
};

const asObject = (value: unknown): Json | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** The line's own time, or `undefined` when it names none Kiro could have written. */
function timeOf(line: Json): Instant | undefined {
  const stamp = Date.parse(asString(line.timestamp) ?? '');
  return Number.isNaN(stamp) ? undefined : instantFromEpochMs(stamp);
}

const stamp = (at: Instant | undefined): { readonly at?: Instant } => (at === undefined ? {} : { at });
const inTurn = (turn: string | undefined): { readonly turnId?: string } => (turn === undefined ? {} : { turnId: turn });

/** What a person would read for a tool call: its title, and the command when it ran one. */
function callText(payload: Json): string {
  const title = asString(payload.title) ?? 'Tool call';
  const command = asString(asObject(payload.args)?.command);
  return command === undefined || command === '' ? title : `${title}: ${command}`;
}

/** The id of one question: Kiro names it by the tool call it is about and the round of asking. */
function askId(payload: Json): string | undefined {
  const call = usableToken(payload.toolCallId);
  if (call === undefined) return undefined;
  const round =
    typeof payload.consentRound === 'number' && Number.isInteger(payload.consentRound) ? payload.consentRound : 0;
  return usableToken(`${call}:${round}`);
}

function ask(payload: Json, frame: Frame, at: Instant | undefined): Interpreted | undefined {
  const id = askId(payload);
  if (id === undefined) return undefined;
  const offered = Array.isArray(payload.options) ? payload.options : [];
  const options = [
    ...new Set(
      offered.flatMap(option => {
        const answer = ANSWER[asString(asObject(option)?.kind) ?? ''];
        return answer === undefined ? [] : [answer];
      }),
    ),
  ];
  const upsert: ApprovalAsk = {
    id,
    kind: payload.interactionType === 'tool_approval' ? 'permission' : 'user-input',
    summary: asString(payload.question) ?? 'Kiro asks for permission',
    options,
  };
  const all = [...frame.context.asking.filter(open => open !== id), id];
  const asking = all.slice(-MAX_ASKING);
  // The cursor keeps only the newest questions, so one pushed out is closed here: nothing could ever close it later.
  const dropped = all.slice(0, all.length - asking.length);
  return {
    records: [],
    proofs: [],
    approvals: [...closing(dropped), { register: 'approvals', upsert }],
    turn: { state: 'waiting_approval', ...inTurn(frame.context.turn), at },
    ...stamp(at),
    context: { ...frame.context, asking },
  };
}

function answered(payload: Json, frame: Frame, at: Instant | undefined): Interpreted | undefined {
  const id = askId(payload);
  if (id === undefined) return undefined;
  const asking = frame.context.asking.filter(open => open !== id);
  return {
    records: [],
    proofs: [],
    approvals: [{ register: 'approvals', remove: id }],
    // Working again only when nobody is left to ask: another question may still be waiting on a person.
    ...(asking.length === 0 ? { turn: { state: 'working' as const, ...inTurn(frame.context.turn), at } } : {}),
    ...stamp(at),
    context: { ...frame.context, asking },
  };
}

/** The line as records, proofs, register changes and what it says of the turn. */
export function interpretLine(frame: Frame): Interpreted | undefined {
  const { line, context } = frame;
  const payload = asObject(line.payload);
  const type = asString(payload?.type);
  const id = usableToken(line.id);
  if (payload === undefined || type === undefined || id === undefined) return undefined;
  const at = timeOf(line);
  const none = { records: [], proofs: [], approvals: [], ...stamp(at), context } as const;
  if (NEVER.has(type)) return { ...none, skipped: false };
  switch (type) {
    case 'user': {
      const text = asString(payload.content);
      if (text === undefined) return undefined;
      // A typed send has no id of ours in the file: the user's own line id is what proves it arrived.
      return {
        ...none,
        records: [{ recordId: id, kind: 'user', text, ...stamp(at) }],
        proofs: [{ key: id, recordId: id, via: 'transcript' }],
      };
    }
    case 'assistant': {
      // `Reasoning` is the model's private thinking: never a record. Only a `Say` is the reply.
      const text = asString(payload.content);
      if (payload.operationType !== 'Say' || text === undefined) return { ...none, skipped: false };
      return {
        ...none,
        records: [{ recordId: id, kind: 'assistant-text', text, ...inTurn(context.turn), ...stamp(at) }],
        turn: { state: 'working', ...inTurn(context.turn), at },
      };
    }
    case 'tool_call': {
      const call = usableToken(payload.toolCallId);
      if (call === undefined) return undefined;
      return {
        ...none,
        records: [
          {
            recordId: id,
            kind: 'tool-call',
            text: callText(payload),
            tool: { name: asString(payload.toolName) ?? 'tool', id: call },
            ...inTurn(context.turn),
            ...stamp(at),
          },
        ],
        turn: { state: 'working', ...inTurn(context.turn), at },
      };
    }
    case 'tool_result': {
      const call = usableToken(payload.toolCallId);
      if (call === undefined) return undefined;
      const body = asString(payload.content);
      return {
        ...none,
        records: [
          {
            recordId: id,
            kind: 'tool-result',
            text: body === undefined || body === '' ? (asString(payload.title) ?? 'Tool result') : body,
            tool: { name: asString(payload.actionType) ?? 'tool', id: call },
            ...inTurn(context.turn),
            ...stamp(at),
          },
        ],
        turn: { state: 'working', ...inTurn(context.turn), at },
      };
    }
    case 'turn_start': {
      const turn = usableToken(payload.turnId);
      if (turn === undefined) return undefined;
      return {
        ...none,
        records: [{ recordId: id, kind: 'turn', text: 'start', turnId: turn, ...stamp(at) }],
        // A question the last turn left open is over with it, even when its `turn_end` was never written.
        approvals: closing(context.asking),
        turn: { state: 'working', turnId: turn, at },
        context: { turn, asking: [] },
      };
    }
    case 'turn_end': {
      const turn = usableToken(payload.turnId) ?? context.turn;
      const stopped = payload.stopReason !== 'end_turn';
      return {
        ...none,
        records: [{ recordId: id, kind: 'turn', text: stopped ? 'aborted' : 'end', ...inTurn(turn), ...stamp(at) }],
        // A turn that is over asks nothing: whatever was still open is closed with it.
        approvals: closing(context.asking),
        turn: { state: stopped ? 'stopped' : 'idle', ...inTurn(turn), at },
        context: { asking: [] },
      };
    }
    case 'pending_interaction':
      return ask(payload, frame, at);
    case 'interaction_resolved':
      return answered(payload, frame, at);
    default:
      return { ...none, skipped: true };
  }
}

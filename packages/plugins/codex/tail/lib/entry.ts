import type { SendProof, UnifiedRecord, UsageValue } from '@ferretry/core-ferrets/contract';
import { InstantSchema, type Instant } from '@ferretry/std';
import { usableTurnId } from './cursor.ts';

/**
 * ONE LINE OF A CODEX ROLLOUT as the unified conversation sees it. Codex writes one JSON object per line
 * (`{ timestamp, type, payload }`): `event_msg` lines for what happened, `response_item` lines for what the model
 * saw and said, plus bookkeeping (`session_meta`, `turn_context`, `compacted`, …). A line that is not part of the
 * conversation is `undefined` here: the harness writes many other kinds, and none of them is an error.
 *
 * The person's words come from a completed `UserMessage` item (older rollouts use `user_message`), and the model's
 * from the `response_item` message. Completed user items also carry the client's own send id. The turn
 * boundaries (`task_started`, `task_complete`, `turn_aborted`) carry the fallback proof key for a message without a client id.
 *
 * Pure: the time of everything comes from the line itself.
 */

type Json = Record<string, unknown>;

/** The turn the reader is inside, carried from one line to the next (and one call to the next, in the cursor). */
export interface TurnContext {
  readonly turn?: string;
  /** Whether this turn has already given a proof, so a later bare message cannot prove the turn again. */
  readonly proved: boolean;
  /** Ids only: the other rollout form may describe this same message in the next read. */
  readonly user?: {
    readonly source: 'event' | 'item';
    readonly recordId: string;
    readonly itemId?: string;
    readonly paired: boolean;
  };
}

/** Whether a line says the turn is at work or ended, and when. */
export interface TurnDecision {
  readonly state: 'working' | 'idle';
  readonly at?: Instant;
  readonly turnId?: string;
}

export interface Interpreted {
  readonly records: readonly UnifiedRecord[];
  readonly proofs: readonly SendProof[];
  readonly turn?: TurnDecision;
  readonly usage?: UsageValue;
  readonly at?: Instant;
  readonly context: TurnContext;
}

/** One line, read once: what every kind of line needs to know about where it is. */
interface Frame {
  readonly source: string;
  readonly payload: Json;
  readonly at: Instant | undefined;
  readonly offset: number;
  readonly context: TurnContext;
}

const asObject = (value: unknown): Json | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : undefined;

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const asInstant = (value: unknown): Instant | undefined => {
  const parsed = InstantSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

const asCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

const stamp = (at: Instant | undefined): { readonly at?: Instant } => (at === undefined ? {} : { at });

/** The record id of a line that carries no id of its own: where it begins in the file, so a re-read gives the same id. */
const positional = (frame: Frame): string => `codex:${frame.source}:${frame.offset}`;

/** The text blocks of a content list, joined; `undefined` when there is none. */
function textOf(content: unknown, types: readonly string[]): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts = content.flatMap(block => {
    const object = asObject(block);
    const text = asString(object?.text);
    return text !== undefined && types.includes(asString(object?.type) ?? '') ? [text] : [];
  });
  return parts.length === 0 ? undefined : parts.join('\n');
}

/** What a tool's output holds as words: a string, or the text blocks of a list (images are left out). */
const outputText = (output: unknown): string | undefined =>
  typeof output === 'string' ? asString(output) : textOf(output, ['input_text', 'output_text', 'text']);

/** The media type a picture block names in its data URL (`data:image/png;base64,...`); a picture that does not say is still counted, as `image/unknown`. */
function mediaTypeOf(url: unknown): string {
  const found = typeof url === 'string' ? /^data:(image\/[a-z0-9][a-z0-9.+-]{0,39})[;,]/u.exec(url) : null;
  return found?.[1] ?? 'image/unknown';
}

/** The media types of the pictures among a content list's blocks, in order (the position is the handle's ordinal within the line). */
function picturesOf(content: unknown): readonly string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap(block => {
    const object = asObject(block);
    const type = asString(object?.type);
    return type === 'image' || type === 'input_image' || type === 'output_image'
      ? [mediaTypeOf(object?.image_url)]
      : [];
  });
}

/** A notice of the harness itself (a warning, a background event): a note, and nothing about the turn. */
function notice(frame: Frame): Interpreted | undefined {
  const text = asString(frame.payload.message);
  if (text === undefined) return undefined;
  return {
    records: [{ recordId: positional(frame), kind: 'note', by: 'harness', text, ...stamp(frame.at) }],
    proofs: [],
    ...stamp(frame.at),
    context: frame.context,
  };
}

/** The words of a Codex error: its `message` or `text`, or the nested `error`'s; `undefined` when there are none. */
function errorWords(payload: Json): string | undefined {
  const nested = asObject(payload.error);
  const words = [payload.message, payload.text, nested?.message, nested?.error].find(
    (value): value is string => typeof value === 'string' && value !== '',
  );
  return words;
}

/** A harness error as a record of its own (a retry, a refused request): it says nothing of the turn. */
function errorLine(payload: Json, frame: Frame): Interpreted | undefined {
  const text = errorWords(payload);
  if (text === undefined) return undefined;
  return {
    records: [{ recordId: positional(frame), kind: 'error', text, ...stamp(frame.at) }],
    proofs: [],
    ...stamp(frame.at),
    context: frame.context,
  };
}

/** The turn lifecycle: a boundary is a `turn` record and the one thing that says a turn began or ended. */
function boundary(label: 'start' | 'end' | 'aborted', frame: Frame): Interpreted {
  const named = usableTurnId(frame.payload.turn_id);
  const turnId = label === 'start' ? named : (named ?? frame.context.turn);
  // A turn that ENDED ON A FAILURE says so on its boundary: an abort that gives its reason, or a completion that carries an `error` (the provider refused the turn: the login is out of quota).
  const failure =
    label === 'aborted' || (label === 'end' && asObject(frame.payload.error) !== undefined)
      ? errorWords(frame.payload)
      : undefined;
  const record: UnifiedRecord = {
    recordId: turnId === undefined ? positional(frame) : `${turnId}:${label}`,
    kind: 'turn',
    text: label,
    ...(turnId === undefined ? {} : { turnId }),
    ...stamp(frame.at),
  };
  const failed: UnifiedRecord[] =
    failure === undefined
      ? []
      : [
          {
            recordId: turnId === undefined ? `${positional(frame)}:error` : `${turnId}:error`,
            kind: 'error',
            text: failure,
            ...(turnId === undefined ? {} : { turnId }),
            ...stamp(frame.at),
          },
        ];
  return {
    records: [record, ...failed],
    proofs: [],
    turn: {
      state: label === 'start' ? 'working' : 'idle',
      ...stamp(frame.at),
      ...(turnId === undefined ? {} : { turnId }),
    },
    ...stamp(frame.at),
    // A turn that ended leaves no turn open; one that began opens its own, with nothing proved yet.
    context: label === 'start' && turnId !== undefined ? { turn: turnId, proved: false } : { proved: false },
  };
}

/** An older user message: a record, and the turn-id proof when no earlier message of the turn supplied one. */
function userMessage(frame: Frame): Interpreted | undefined {
  const text = asString(frame.payload.message);
  const images = Array.isArray(frame.payload.images) ? frame.payload.images.map(mediaTypeOf) : [];
  if (text === undefined && images.length === 0) return undefined;
  return userRecord(frame, text, positional(frame), 'event', undefined, images);
}

/** The completed UserMessage is the authoritative user record in newer rollouts; response_item is its copy. */
function completedUser(frame: Frame): Interpreted | undefined {
  const item = asObject(frame.payload.item);
  if (item?.type !== 'UserMessage') return undefined;
  const recordId = usableTurnId(item.id);
  const text = textOf(item.content, ['text']);
  const images = picturesOf(item.content);
  if (recordId === undefined || (text === undefined && images.length === 0)) return undefined;
  const turn = usableTurnId(frame.payload.turn_id);
  const context = turn === undefined || turn === frame.context.turn ? frame.context : { turn, proved: false };
  return userRecord({ ...frame, context }, text, recordId, 'item', usableTurnId(item.client_id), images);
}

function userRecord(
  frame: Frame,
  text: string | undefined,
  id: string,
  source: 'event' | 'item',
  clientId?: string,
  images: readonly string[] = [],
): Interpreted {
  const { turn, proved, user } = frame.context;
  // A repeated completed item adds neither a record nor a proof, even after a checkpoint.
  if (source === 'item' && user?.itemId === id) return { records: [], proofs: [], context: frame.context };
  // Mixed forms have not been observed. Within one turn, the next opposite form is treated as the copy. The
  // bounded pair state keeps only ids; it deliberately keeps no text or text fingerprint in the cursor.
  const copy = user !== undefined && !user.paired && user.source !== source;
  const recordId = copy ? user.recordId : id;
  // One record has one proof: a client id wins, and its opposite-form copy never supplies a second key.
  const key = copy ? undefined : (clientId ?? (proved ? undefined : turn));
  return {
    records: copy
      ? []
      : [
          {
            recordId,
            kind: 'user',
            ...(text === undefined ? {} : { text }),
            ...(images.length === 0 ? {} : { images }),
            ...(turn === undefined ? {} : { turnId: turn }),
            ...stamp(frame.at),
          },
        ],
    proofs: key === undefined ? [] : [{ key, recordId, via: 'transcript' }],
    ...stamp(frame.at),
    context: {
      ...frame.context,
      proved: proved || key !== undefined,
      user: {
        source: copy ? user.source : source,
        recordId,
        ...(source === 'item' ? { itemId: id } : copy && user.itemId !== undefined ? { itemId: user.itemId } : {}),
        paired: copy,
      },
    },
  };
}

/** One `token_count`: the usage of the call just made. A row that counts nothing is no change. */
function tokenCount(frame: Frame): Interpreted | undefined {
  const last = asObject(asObject(frame.payload.info)?.last_token_usage);
  const input = asCount(last?.input_tokens);
  const output = asCount(last?.output_tokens);
  if (frame.at === undefined || (input ?? 0) + (output ?? 0) === 0) return undefined;
  return {
    records: [],
    proofs: [],
    usage: {
      ...(input === undefined ? {} : { inputTokens: input }),
      ...(output === undefined ? {} : { outputTokens: output }),
      at: frame.at,
    },
    at: frame.at,
    context: frame.context,
  };
}

/** A line that is work in the turn (a reply, a call, a result, a thought): the turn is at work, whatever else it adds. */
function working(frame: Frame, records: readonly UnifiedRecord[]): Interpreted {
  const { turn } = frame.context;
  return {
    records: records.map(record => (turn === undefined ? record : { ...record, turnId: turn })),
    proofs: [],
    turn: { state: 'working', ...stamp(frame.at), ...(turn === undefined ? {} : { turnId: turn }) },
    ...stamp(frame.at),
    context: frame.context,
  };
}

/**
 * What Codex itself injects as a `user` message of the model's context (the environment, the person's standing instructions, an AGENTS.md, a
 * shell command the person ran, a note that a turn was aborted): none of it is the person's words. The person's own words come from the
 * completed UserMessage (or the older event); this response-item copy of them is not matched here.
 */
const INJECTED_USER_TEXT =
  /^\s*(?:<(?:environment_context|user_instructions|user_shell_command|turn_aborted)>|# AGENTS\.md instructions)/u;

function message(frame: Frame): Interpreted | undefined {
  const role = frame.payload.role;
  const text = textOf(frame.payload.content, ['input_text', 'output_text', 'text']);
  // A message with no words (an image alone, an empty block) is neither work nor a record.
  if (text === undefined) return undefined;
  // The person's words come from the completed UserMessage (or older user_message); this is its response-item copy.
  if (role === 'user')
    return working(
      frame,
      INJECTED_USER_TEXT.test(text)
        ? [
            {
              recordId: asString(frame.payload.id) ?? positional(frame),
              kind: 'note',
              by: 'harness',
              text,
              ...stamp(frame.at),
            },
          ]
        : [],
    );
  if (role !== 'assistant') return undefined;
  return working(frame, [
    {
      recordId: asString(frame.payload.id) ?? positional(frame),
      kind: 'assistant-text',
      text,
      ...stamp(frame.at),
    },
  ]);
}

/** Tool calls Codex writes, and the name a call that carries none is given. */
const TOOL_CALLS: Readonly<Record<string, string>> = {
  function_call: '',
  custom_tool_call: '',
  tool_call: '',
  local_shell_call: 'local_shell',
  web_search_call: 'web_search',
  computer_call: 'computer',
  apply_patch_call: 'apply_patch',
  mcp_call: 'mcp',
  tool_search_call: 'tool_search',
  image_generation_call: 'image_generation',
};

const TOOL_OUTPUTS: ReadonlySet<string> = new Set([
  'function_call_output',
  'custom_tool_call_output',
  'local_shell_call_output',
  'web_search_call_output',
  'computer_call_output',
  'apply_patch_call_output',
  'mcp_call_output',
  'tool_call_output',
  'tool_search_output',
]);

/** A call's arguments as text: Codex writes them as a string (JSON, or a raw patch); anything else is serialised. */
function argumentsText(payload: Json): string {
  const given = payload.arguments ?? payload.input ?? payload.action;
  return typeof given === 'string' ? given : JSON.stringify(given ?? {});
}

function toolCall(kind: string, frame: Frame): Interpreted | undefined {
  const callId = asString(frame.payload.call_id) ?? asString(frame.payload.id);
  const name = asString(frame.payload.name) ?? asString(TOOL_CALLS[kind]);
  if (callId === undefined || name === undefined) return undefined;
  return working(frame, [
    {
      recordId: asString(frame.payload.id) ?? callId,
      kind: 'tool-call',
      text: argumentsText(frame.payload),
      tool: { name, id: callId },
      ...stamp(frame.at),
    },
  ]);
}

function toolOutput(frame: Frame): Interpreted | undefined {
  const callId = asString(frame.payload.call_id) ?? asString(frame.payload.id);
  if (callId === undefined) return undefined;
  const output = frame.payload.output ?? frame.payload.result ?? frame.payload.content;
  // An output may be an object `{ content, success }`: the words and the verdict are inside it.
  const wrapped = asObject(output);
  const inner = wrapped?.content ?? output;
  const body = outputText(inner);
  const images = picturesOf(inner);
  const failed = frame.payload.success === false || wrapped?.success === false;
  return working(frame, [
    {
      recordId: asString(frame.payload.id) ?? `${callId}:result`,
      kind: 'tool-result',
      // The rollout names a tool only on its call: a result is matched to its call by `tool.id`.
      tool: { name: '', id: callId },
      ...(body === undefined ? {} : { text: body }),
      ...(images.length === 0 ? {} : { images }),
      ...(failed ? { failed: true as const } : {}),
      ...stamp(frame.at),
    },
  ]);
}

function responseItem(kind: string | undefined, frame: Frame): Interpreted | undefined {
  if (kind === 'message') return message(frame);
  if (kind === 'reasoning') return working(frame, []);
  if (kind === undefined) return undefined;
  if (Object.hasOwn(TOOL_CALLS, kind)) return toolCall(kind, frame);
  return TOOL_OUTPUTS.has(kind) ? toolOutput(frame) : undefined;
}

function eventMessage(kind: string | undefined, frame: Frame): Interpreted | undefined {
  if (kind === 'task_started') return boundary('start', frame);
  if (kind === 'task_complete') return boundary('end', frame);
  if (kind === 'turn_aborted') return boundary('aborted', frame);
  if (kind === 'user_message') return userMessage(frame);
  if (kind === 'item_completed') return completedUser(frame);
  // Older Codex writes its thinking as an event as well as an item: work, never a record.
  if (kind === 'agent_reasoning') return working(frame, []);
  if (kind === 'token_count') return tokenCount(frame);
  if (kind === 'error' || kind === 'stream_error') return errorLine(frame.payload, frame);
  if (kind === 'warning' || kind === 'background_event') return notice(frame);
  return undefined;
}

/**
 * The line as records, send proofs, and what it says of the turn. `offset` is where the line begins in the file: the
 * id of a line that carries no id of its own. `context` is the turn the reader is inside; the answer carries the next.
 */
export function interpretLine(
  record: Json,
  offset: number,
  context: TurnContext,
  source: string,
): Interpreted | undefined {
  const type = record.type;
  const payload = asObject(record.payload) ?? {};
  const kind = asString(payload.type);
  const frame: Frame = { payload, at: asInstant(record.timestamp), offset, context, source };

  if (type === 'event_msg') return eventMessage(kind, frame);
  if (type === 'error') return errorLine(record, frame);
  if (type === 'response_item') return responseItem(kind, frame);

  if (type === 'turn_context') {
    // The turn's id again, ahead of the prompt: it is how a reader that joined mid-turn learns which turn it is in.
    const turn = usableTurnId(payload.turn_id);
    return turn === undefined || turn === context.turn
      ? undefined
      : { records: [], proofs: [], context: { turn, proved: false } };
  }

  if (type === 'compacted') {
    // The harness rewrote its context. It says nothing of whose turn it is: compaction runs inside a turn.
    const window = asString(payload.window_id);
    return {
      records: [
        {
          recordId: window === undefined ? positional(frame) : `compacted:${window}`,
          kind: 'turn',
          text: 'compaction',
          ...(context.turn === undefined ? {} : { turnId: context.turn }),
          ...stamp(frame.at),
        },
      ],
      proofs: [],
      ...stamp(frame.at),
      context,
    };
  }
  return undefined;
}

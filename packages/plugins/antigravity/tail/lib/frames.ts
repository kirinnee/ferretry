import { MAX_TOOL_PAYLOAD } from '@ferretry/plugin-acp/contract';
import type { Instant } from '@ferretry/std';
import { z } from 'zod';
import type { AgyEvent } from './events.ts';

/**
 * FROM agy's JSON-RPC FRAMES TO {@link AgyEvent}s, as a pure fold: `foldFrame` takes the state and ONE frame (a line of
 * what we sent, or of what agy sent) and answers the next state and the events that frame committed. No clock, no I/O.
 *
 * What it reads (measured on agy 1.5.32, spike S6): our `session/prompt` request; agy's `session/update` notifications
 * (`agent_message_chunk`, `tool_call`, `tool_call_update`; thoughts, `user_message_chunk` (a load's replay), `usage_update`
 * and `session_info_update` say nothing the conversation shows); its `session/request_permission` request and our answer;
 * and the prompt's result. Anything else is nothing, never an error. The state is JSON-safe so a follower can keep it.
 *
 * EVERY ID CARRIES ITS RUN. An agent process numbers its JSON-RPC requests from 1 and agy names its messages `step-N`, so
 * the same raw id comes round again in the next process; the tail log keeps one row per record id and drops a repeat in
 * silence. The follower therefore gives each fold a `run` token (one per agent child, the same when the same output is read
 * again after a Tail host restart), and every id an event carries is built from it: the prompt key is {@link promptKey}, a
 * message or a tool is named inside the prompt it belongs to, a permission request inside the run.
 */
export interface FrameState {
  /** The run these frames belong to: a bounded token ({@link RunSchema}). */
  readonly run: string;
  /** The prompt request ids (as agy numbered them) still waiting for a result, oldest first. */
  readonly prompts: readonly string[];
  /** The permission request ids not yet answered. */
  readonly asks: readonly string[];
  /** The agent message being written: chunks are merged here and the whole text is what an event carries. */
  readonly open?: { readonly id: string; readonly scope: string; readonly text: string };
  /** How many messages came without an id of their own: the next one's name. */
  readonly anonymous: number;
  /** The tool calls still running: the scope each began in, and its name, so a result (which agy sends without a title) is named like the call. */
  readonly tools: readonly { readonly id: string; readonly scope: string; readonly name?: string }[];
}

/** A run: a bounded token the follower chooses, one per agent child. Never carries harness text. */
export const RunSchema = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/u);

/** The state a fold starts from for one run. Throws a sentence for a run that is not a bounded token. */
export function freshFrames(run: string): FrameState {
  return { run: RunSchema.parse(run), prompts: [], asks: [], anonymous: 0, tools: [] };
}

/** The most characters of a raw agent id that go into one of ours. */
const MAX_RAW_ID = 100;

const bounded = (raw: string): string => (raw.length <= MAX_RAW_ID ? raw : raw.slice(0, MAX_RAW_ID));

/**
 * The key of one prompt: the run and the request id we sent it under. It is the turn id, the send proof's key and the stem of
 * the prompt's records. The channel that sends the prompt builds the SAME key from its own request id and answers it as the
 * send's proof.
 */
export const promptKey = (run: string, requestId: string | number): string => `${run}:${bounded(String(requestId))}`;

/** The id of a permission request: agy numbers its requests per process, so it is named inside the run. */
const askKey = (run: string, raw: string): string => `${run}:ask:${bounded(raw)}`;

/** What a message or a tool belongs to: the newest prompt still waiting, else the run itself. */
const scopeOf = (state: FrameState): string => {
  const newest = state.prompts.at(-1);
  return newest === undefined ? state.run : promptKey(state.run, newest);
};

/** Cuts a title to what an event holds, marking the cut. */
const MAX_TITLE = 2000;
const clip = (text: string | undefined): string | undefined =>
  text === undefined || text.length <= MAX_TITLE ? text : `${text.slice(0, MAX_TITLE - 1)}…`;

/** The most running tools whose names are remembered: a call that never ends cannot grow the state without bound. */
const MAX_TOOLS = 64;

export interface Frame {
  /** `out`: we sent it. `in`: agy sent it. */
  readonly dir: 'in' | 'out';
  /** One parsed JSON line. */
  readonly message: unknown;
  readonly at: Instant;
}

export interface Folded {
  readonly state: FrameState;
  readonly events: readonly AgyEvent[];
}

const Envelope = z.looseObject({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

const Text = z.looseObject({ type: z.string(), text: z.string().optional() });
const PromptParams = z.looseObject({ prompt: z.array(Text) });
const Update = z.looseObject({ sessionUpdate: z.string() });
const UpdateParams = z.looseObject({ update: Update });
const Chunk = z.looseObject({ messageId: z.string().min(1).max(200).optional(), content: Text });
const Tool = z.looseObject({
  toolCallId: z.string().min(1).max(200),
  title: z.string().optional(),
  status: z.string().optional(),
  rawOutput: z.unknown().optional(),
});
const Permission = z.looseObject({
  toolCall: z.looseObject({ toolCallId: z.string().min(1).max(200), title: z.string().optional() }),
  options: z.array(
    z.looseObject({
      kind: z.enum(['allow_once', 'allow_always', 'reject_once', 'reject_always']).catch('reject_once'),
    }),
  ),
});
const PromptResult = z.looseObject({
  stopReason: z.string().max(100),
  usage: z
    .looseObject({
      inputTokens: z.number().nonnegative().optional(),
      outputTokens: z.number().nonnegative().optional(),
    })
    .optional(),
});

/** A tool's output as one bounded string. */
function payload(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return text.length <= MAX_TOOL_PAYLOAD ? text : `${text.slice(0, MAX_TOOL_PAYLOAD)}…[truncated]`;
}

/** The message in progress, ended: the event that says so, and the state without it. */
function closed(state: FrameState, at: Instant): Folded {
  if (state.open === undefined) return { state, events: [] };
  const { open: _open, ...rest } = state;
  return {
    state: rest,
    events: [
      { t: 'message', messageId: `${state.open.scope}:${state.open.id}`, text: state.open.text, done: true, at },
    ],
  };
}

function chunk(state: FrameState, update: unknown, at: Instant): Folded {
  const parsed = Chunk.safeParse(update);
  if (!parsed.success || parsed.data.content.type !== 'text') return { state, events: [] };
  const named = parsed.data.messageId;
  const continuing = state.open !== undefined && (named === undefined || named === state.open.id);
  // A message that changes id ends the one before it; a chunk with no id of its own carries on the open message.
  const ended = state.open !== undefined && !continuing ? closed(state, at) : { state, events: [] };
  const anonymous = named === undefined && !continuing ? state.anonymous + 1 : state.anonymous;
  const id = continuing && state.open !== undefined ? state.open.id : (named ?? `anonymous-${anonymous}`);
  const scope = continuing && state.open !== undefined ? state.open.scope : scopeOf(ended.state);
  const text = `${continuing && state.open !== undefined ? state.open.text : ''}${parsed.data.content.text ?? ''}`;
  return {
    state: { ...ended.state, open: { id, scope, text }, anonymous },
    events: [...ended.events, { t: 'message', messageId: `${scope}:${id}`, text, done: false, at }],
  };
}

function tool(state: FrameState, kind: string, update: unknown, at: Instant): Folded {
  const parsed = Tool.safeParse(update);
  if (!parsed.success) return { state, events: [] };
  const { toolCallId, status, rawOutput } = parsed.data;
  const title = clip(parsed.data.title);
  const ended = closed(state, at);
  if (kind === 'tool_call') {
    const scope = scopeOf(ended.state);
    const entry = { id: toolCallId, scope, ...(title === undefined ? {} : { name: title }) };
    return {
      state: {
        ...ended.state,
        tools: [...ended.state.tools.filter(one => one.id !== toolCallId), entry].slice(-MAX_TOOLS),
      },
      events: [
        ...ended.events,
        {
          t: 'tool',
          toolId: `${scope}:${toolCallId}`,
          phase: 'call',
          ...(title === undefined ? {} : { name: title, text: title }),
          at,
        },
      ],
    };
  }
  if (status !== 'completed' && status !== 'failed') return { state, events: [] };
  const body = payload(rawOutput);
  const known = ended.state.tools.find(one => one.id === toolCallId);
  const name = title ?? known?.name;
  const named = name === undefined ? {} : { name };
  return {
    state: { ...ended.state, tools: ended.state.tools.filter(one => one.id !== toolCallId) },
    events: [
      ...ended.events,
      {
        t: 'tool',
        toolId: `${known?.scope ?? scopeOf(ended.state)}:${toolCallId}`,
        phase: 'result',
        ...named,
        ...(body === undefined ? {} : { text: body }),
        ...(status === 'failed' ? { failed: true } : {}),
        at,
      },
    ],
  };
}

function update(state: FrameState, params: unknown, at: Instant): Folded {
  const parsed = UpdateParams.safeParse(params);
  if (!parsed.success) return { state, events: [] };
  const kind = parsed.data.update.sessionUpdate;
  if (kind === 'agent_message_chunk') return chunk(state, parsed.data.update, at);
  if (kind === 'tool_call' || kind === 'tool_call_update') return tool(state, kind, parsed.data.update, at);
  return { state, events: [] };
}

function endPrompt(state: FrameState, key: string, result: unknown, failed: boolean, at: Instant): Folded {
  const parsed = PromptResult.safeParse(result);
  const finished = closed(state, at);
  // Whatever was still waiting on a person is over with the turn.
  const waiting = finished.state.asks;
  const answered = waiting.map(
    (raw, index): AgyEvent => ({ t: 'answered', askId: askKey(state.run, raw), open: waiting.length - 1 - index, at }),
  );
  const usage = parsed.success ? parsed.data.usage : undefined;
  return {
    state: { ...finished.state, asks: [], prompts: finished.state.prompts.filter(one => one !== key) },
    events: [
      ...finished.events,
      ...answered,
      {
        t: 'prompt-ended',
        requestId: promptKey(state.run, key),
        stopReason: parsed.success && !failed ? parsed.data.stopReason : 'error',
        ...(usage === undefined ? {} : { usage }),
        at,
      },
    ],
  };
}

export function foldFrame(state: FrameState, frame: Frame): Folded {
  const envelope = Envelope.safeParse(frame.message);
  if (!envelope.success) return { state, events: [] };
  const { id, method, params, result, error } = envelope.data;
  const key = id === undefined ? undefined : String(id);
  const { at } = frame;
  if (frame.dir === 'out') {
    if (method === 'session/prompt' && key !== undefined) {
      const sent = PromptParams.safeParse(params);
      if (!sent.success) return { state, events: [] };
      const text = sent.data.prompt
        .flatMap(block => (block.type === 'text' && block.text !== undefined ? [block.text] : []))
        .join('\n');
      return {
        state: { ...state, prompts: [...state.prompts, key] },
        events: [{ t: 'prompt-sent', requestId: promptKey(state.run, key), text, at }],
      };
    }
    // Our reply to one of agy's requests: an answer to the one it asked.
    if (method === undefined && key !== undefined && state.asks.includes(key)) {
      const asks = state.asks.filter(one => one !== key);
      return {
        state: { ...state, asks },
        events: [{ t: 'answered', askId: askKey(state.run, key), open: asks.length, at }],
      };
    }
    return { state, events: [] };
  }
  if (method === 'session/update') return update(state, params, at);
  if (method === 'session/request_permission' && key !== undefined) {
    const asked = Permission.safeParse(params);
    if (!asked.success) return { state, events: [] };
    const { toolCall, options } = asked.data;
    const title = clip(toolCall.title);
    const ended = closed(state, at);
    return {
      state: { ...ended.state, asks: [...ended.state.asks, key] },
      events: [
        ...ended.events,
        {
          t: 'asked',
          askId: askKey(state.run, key),
          toolId: `${scopeOf(ended.state)}:${toolCall.toolCallId}`,
          ...(title === undefined ? {} : { title }),
          options: options.map(option => option.kind),
          at,
        },
      ],
    };
  }
  if (method === undefined && key !== undefined && state.prompts.includes(key))
    return endPrompt(state, key, result, error !== undefined, at);
  return { state, events: [] };
}

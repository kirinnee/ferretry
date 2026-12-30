/**
 * The made-up model company: one small HTTP server that speaks BOTH wire formats a real program can be pointed at
 * (Claude Code: `POST /v1/messages`; Codex: `POST /v1/responses`) and is told what to do by the turn file the
 * daemon hands the program ("Read the file …/turns/turn-00N.md").
 *
 * A turn file holds script lines (one per line, anything else is ignored):
 *   RUN: <shell command>          the model asks the program's shell tool to run it, once, in order
 *   JOB: <shell command>          the same, as a job of the program's own in the background (Claude Code; for Codex it is a RUN)
 *   CALL: <tool> <json>           the model asks for a Ferretry tool (`terminal_list`, …) by the end of its name
 *   WAIT: <ms>                    the next answer of this turn is held that long
 *   SAY: <text>                   words in the final answer
 * Every request is classified from the conversation alone (no state is kept between requests but the log), so a
 * resumed or restarted conversation scripts itself the same way. After the last script line the model answers
 * `ACK <nonce> …` (every task and message carries its own nonce, see `newNonce`) and the turn ends. `NO-NONCE` / `NO-FILE`
 * answer a task whose file holds no nonce or cannot be read, so a missing or wrong task never looks answered.
 *
 * Nothing here is a login or a secret: every word is made up. The server never reads anything but its own requests.
 */
import { appendFileSync, readFileSync } from 'node:fs';

export type Wire = 'messages' | 'responses';
export type Json = Record<string, unknown>;

/** What the made-up model saw and said for one main request (side requests such as a title are not logged). */
export interface Seen {
  readonly at: number;
  readonly wire: Wire;
  /** The ferret whose turn file the conversation points at ('' when none). */
  readonly ferret: string;
  /** The newest turn this conversation points at. */
  readonly turn: number;
  /** How many tool results follow that pointer (the script position). */
  readonly position: number;
  /** The user texts of the whole conversation, in order. */
  readonly userTexts: readonly string[];
  /** Tool results after the newest pointer, in order. */
  readonly results: readonly { readonly text: string; readonly error: boolean }[];
  /** Names of every tool the program offered, nested ones flattened. */
  readonly tools: readonly string[];
  /** The program's own instructions (Claude `system`, Codex `instructions`). */
  readonly instructions: string;
  /** The whole request body, as text. */
  readonly raw: string;
  readonly answered: 'tool' | 'text';
  /** The tool call this request was answered with (name and input), '' for a text answer. */
  readonly asked: string;
  /** The words of the final answer ('' when the answer was a tool call): `ACK <nonce> …`. */
  readonly finalText: string;
  /** The nonces the newest pointer's task carries (the file's, or the message's own words). */
  readonly nonces: readonly string[];
  /** For every nonce: how many user texts of the conversation carry it, directly or through the file they point at. */
  readonly typed: Readonly<Record<string, number>>;
  /** The names of the tools the program called after the newest pointer, in order: `callNames[i]` is answered by `results[i]`. */
  readonly callNames: readonly string[];
}

export interface ModelServer {
  readonly url: string;
  readonly port: number;
  readonly seen: Seen[];
  /** Requests, newest last, of one ferret. */
  of(ferret: string): Seen[];
  stop(): void;
}

/** Every task and message of a step carries a nonce of its own, so it can be told from every other and counted. */
export const NONCE = /\bMXN-[0-9a-f]{12}\b/gu;
export const newNonce = (): string => `MXN-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
export const noncesOf = (text: string): string[] => [...new Set(text.match(NONCE) ?? [])];

/** What a user text refers to: the file the daemon pointed at (id = its path) or a message with its own nonce (id = the nonce). */
export const refOf = (userText: string): { id: string; ferret: string } | undefined => {
  const file = POINTER.exec(userText);
  if (file !== null) return { id: file[1] ?? '', ferret: file[2] ?? '' };
  const nonce = noncesOf(userText)[0];
  return nonce === undefined ? undefined : { id: nonce, ferret: '' };
};

/** A file the daemon points the program at: a first task (`turns/turn-001.md`) or a queued message (`channel/queued-<id>.md`). */
const POINTER =
  /Read the (?:queued message )?file (?:at )?(\S*\/sessions\/([A-Za-z0-9_-]+)\/(?:turns\/turn-\d+|channel\/queued-[0-9a-f-]+)\.md)/u;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const obj = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};

/** All text of a content value (string, or blocks with a `text` / `content` / `output` field). */
const flatten = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(item => flatten(item)).join('\n');
  if (typeof value !== 'object' || value === null) return '';
  const o = obj(value);
  return [text(o.text), flatten(o.content), flatten(o.output)].filter(part => part !== '').join('\n');
};

type StepKind = 'RUN' | 'JOB' | 'CALL';

interface Script {
  readonly steps: readonly { readonly kind: StepKind; readonly arg: string }[];
  readonly waitMs: number;
  readonly say: string;
}

export const parseScript = (body: string): Script => {
  const steps: { kind: StepKind; arg: string }[] = [];
  let waitMs = 0;
  const say: string[] = [];
  for (const raw of body.split('\n')) {
    const match = /^\s*(RUN|JOB|CALL|WAIT|SAY):\s?(.*)$/u.exec(raw);
    if (match === null) continue;
    const arg = (match[2] ?? '').trim();
    if (match[1] === 'WAIT') waitMs += Number(arg) || 0;
    else if (match[1] === 'SAY') say.push(arg);
    else steps.push({ kind: match[1] as StepKind, arg });
  }
  return { steps, waitMs, say: say.join(' ') };
};

/** Every tool the program offered: the full names (nested namespaces flattened), and for a nested one the namespace and the short name it is called by. */
interface ToolIndex {
  readonly names: string[];
  readonly split: Map<string, { namespace: string; name: string }>;
}
const toolIndex = (tools: unknown): ToolIndex => {
  const names: string[] = [];
  const split = new Map<string, { namespace: string; name: string }>();
  const walk = (value: unknown, prefix: string): void => {
    for (const item of list(value)) {
      const o = obj(item);
      const name = text(o.name);
      if (Array.isArray(o.tools)) walk(o.tools, name === '' ? prefix : `${prefix}${name}`);
      else if (name !== '') {
        names.push(`${prefix}${name}`);
        if (prefix !== '') split.set(`${prefix}${name}`, { namespace: prefix, name });
      }
    }
  };
  walk(tools, '');
  return { names, split };
};

type Event =
  | { kind: 'user'; text: string }
  | { kind: 'result'; text: string; error: boolean }
  | { kind: 'call'; name: string }
  /** What the model itself said earlier in this conversation (a final text), so a task already answered is not answered twice. */
  | { kind: 'said'; text: string };

interface Conversation {
  /** the names of the tools the program called after the newest pointer, in order */
  readonly calls: string[];
  readonly userTexts: string[];
  /** index into `userTexts` entries is by order; `results` are the tool results after the newest pointer */
  readonly results: { text: string; error: boolean }[];
  readonly pointer: { path: string; ferret: string; turn: number; script: string; unreadable: boolean } | undefined;
  /** nonce -> how many user texts carry it (directly, or through the file they point at) */
  readonly typed: Record<string, number>;
  readonly instructions: string;
  /** The task and message nonces this conversation holds, oldest first, that the model has not answered yet (the newest is always among them). */
  readonly pending: readonly string[];
}

/** The conversation of a `/v1/messages` request. */
const readMessages = (body: Json): Conversation => {
  const userTexts: string[] = [];
  const events: Event[] = [];
  for (const message of list(body.messages)) {
    const m = obj(message);
    if (m.role === 'assistant') {
      if (typeof m.content === 'string') events.push({ kind: 'said', text: m.content });
      for (const block of list(m.content)) {
        if (obj(block).type === 'tool_use') events.push({ kind: 'call', name: text(obj(block).name) });
        else if (obj(block).type === 'text') events.push({ kind: 'said', text: text(obj(block).text) });
      }
      continue;
    }
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') {
      userTexts.push(m.content);
      events.push({ kind: 'user', text: m.content });
      continue;
    }
    for (const block of list(m.content)) {
      const b = obj(block);
      if (b.type === 'tool_result')
        events.push({ kind: 'result', text: flatten(b.content), error: b.is_error === true });
      else if (b.type === 'text') {
        userTexts.push(text(b.text));
        events.push({ kind: 'user', text: text(b.text) });
      }
    }
  }
  return finish(userTexts, events, flatten(body.system));
};

/** The conversation of a `/v1/responses` request. */
const readResponses = (body: Json): Conversation => {
  const userTexts: string[] = [];
  const events: Event[] = [];
  const input =
    typeof body.input === 'string' ? [{ type: 'message', role: 'user', content: body.input }] : list(body.input);
  for (const item of input) {
    const i = obj(item);
    if (i.type === 'message' && i.role === 'user') {
      const t = flatten(i.content);
      userTexts.push(t);
      events.push({ kind: 'user', text: t });
    } else if (i.type === 'message' && i.role === 'assistant') events.push({ kind: 'said', text: flatten(i.content) });
    else if (i.type === 'function_call') events.push({ kind: 'call', name: text(i.name) });
    else if (
      i.type === 'function_call_output' ||
      i.type === 'custom_tool_call_output' ||
      i.type === 'mcp_tool_call_output'
    )
      events.push({ kind: 'result', text: flatten(i.output), error: false });
  }
  return finish(userTexts, events, text(body.instructions));
};

const finish = (userTexts: string[], events: Event[], instructions: string): Conversation => {
  let at = -1;
  let pointer: Conversation['pointer'];
  const paths: string[] = [];
  const asked: string[] = [];
  let ferret = '';
  events.forEach((event, index) => {
    if (event.kind !== 'user') return;
    const ref = refOf(event.text);
    if (ref === undefined) return;
    if (ref.ferret !== '' && ferret === '') ferret = ref.ferret;
    if (!paths.includes(ref.id)) paths.push(ref.id);
    at = index;
    // a file is read when asked for; a tagged message IS its script
    const fromFile = !ref.id.startsWith('MXN-');
    const read = fromFile ? safeRead(ref.id) : undefined;
    const own = noncesOf(fromFile ? (read ?? '') : event.text)[0];
    if (own !== undefined && !asked.includes(own)) asked.push(own);
    pointer = {
      path: ref.id,
      ferret: ref.ferret,
      turn: paths.length,
      script: fromFile ? (read ?? '') : event.text,
      unreadable: fromFile && read === undefined,
    };
  });
  if (pointer !== undefined && pointer.ferret === '') pointer = { ...pointer, ferret };
  const results = events
    .slice(at + 1)
    .flatMap(event => (event.kind === 'result' ? [{ text: event.text, error: event.error }] : []));
  const calls = events.slice(at + 1).flatMap(event => (event.kind === 'call' ? [event.name] : []));
  const typed: Record<string, number> = {};
  for (const userText of userTexts) {
    const file = POINTER.exec(userText);
    const carried = new Set(noncesOf(userText));
    if (file !== null) for (const nonce of noncesOf(safeRead(file[1] ?? '') ?? '')) carried.add(nonce);
    for (const nonce of carried) typed[nonce] = (typed[nonce] ?? 0) + 1;
  }
  // a message typed into a working turn joins that turn (the program feeds it in at the next tool boundary): every task asked and not
  // answered yet is answered, oldest first, so an earlier task is never lost because a newer one arrived
  const said = new Set(
    events.flatMap(event =>
      event.kind === 'said' ? [...event.text.matchAll(/ACK (MXN-[0-9a-f]{12})/gu)].map(m => m[1] ?? '') : [],
    ),
  );
  const pending = asked.filter(nonce => !said.has(nonce));
  return { userTexts, results, calls, pointer, typed, instructions, pending };
};

/** The distinct files a conversation was pointed at, in the order they first appear (ordinal n = the n-th message). */
export const pointerPaths = (userTexts: readonly string[]): string[] => {
  const paths: string[] = [];
  for (const t of userTexts) {
    const id = refOf(t)?.id;
    if (id !== undefined && !paths.includes(id)) paths.push(id);
  }
  return paths;
};

const sse = (events: readonly (readonly [string, unknown])[]): string =>
  events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');

const REPLY_FALLBACK = 'ACK-side';

export interface ModelOptions {
  /** Where every main request is appended, one JSON line each (bodies cut at 20 000 characters). */
  readonly logFile?: string;
  /** A made-up answer time added to every main answer. */
  readonly delayMs?: number;
}

export const startModel = (wire: Wire, options: ModelOptions = {}): ModelServer => {
  const seen: Seen[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method !== 'POST') return Response.json({ data: [], object: 'list' });
      const raw = await request.text();
      let body: Json = {};
      try {
        body = obj(JSON.parse(raw));
      } catch {
        return Response.json({ error: 'not json' }, { status: 400 });
      }
      if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
      const wantsStream = body.stream === true;
      const conversation = wire === 'messages' ? readMessages(body) : readResponses(body);
      const index = toolIndex(body.tools);
      const tools = index.names;
      // a request without tools is the program's own side errand (a title, a quota check), not the ferret's turn
      const main = conversation.pointer !== undefined && tools.length > 0;
      const script = main ? parseScript(conversation.pointer?.script ?? '') : parseScript('');
      const position = conversation.results.length;
      const toolCall = main ? planNext(wire, script.steps, conversation.calls, tools, index.split) : undefined;
      // the task's own nonce is the FIRST one in its text (a script line may carry others, for the helpers it starts)
      // a turn that comes again for a task already answered (a background command ended) says that answer again
      const nonces = !main
        ? []
        : conversation.pending.length > 0
          ? conversation.pending
          : noncesOf(conversation.pointer?.script ?? '').slice(0, 1);
      const finalText = !main
        ? REPLY_FALLBACK
        : conversation.pointer?.unreadable === true
          ? 'NO-FILE'
          : nonces.length === 0
            ? 'NO-NONCE'
            : `${nonces.map(n => `ACK ${n}`).join(' ')}${script.say === '' ? '' : ` ${script.say}`}`;
      if (main && conversation.pointer !== undefined) {
        const entry: Seen = {
          at: Date.now(),
          wire,
          ferret: conversation.pointer.ferret,
          turn: conversation.pointer.turn,
          position,
          userTexts: conversation.userTexts,
          results: conversation.results,
          tools,
          instructions: conversation.instructions,
          raw,
          answered: toolCall === undefined ? 'text' : 'tool',
          asked: toolCall === undefined ? '' : `${toolCall.name} ${JSON.stringify(toolCall.input)}`,
          finalText: toolCall === undefined ? finalText : '',
          nonces,
          typed: conversation.typed,
          callNames: conversation.calls,
        };
        seen.push(entry);
        if (options.logFile !== undefined)
          appendFileSync(
            options.logFile,
            `${JSON.stringify({ ...entry, userTexts: entry.userTexts.map(t => t.slice(0, 300)), raw: raw.slice(0, 20_000), instructions: entry.instructions.slice(0, 2000) })}\n`,
          );
      }
      const hold = (main ? script.waitMs : 0) + (options.delayMs ?? 0);
      if (hold > 0) await Bun.sleep(hold);
      return wire === 'messages'
        ? answerMessages(body, wantsStream, toolCall, finalText)
        : answerResponses(body, wantsStream, toolCall, finalText);
    },
  });
  return {
    url: `http://127.0.0.1:${String(server.port)}`,
    port: server.port ?? 0,
    seen,
    of: ferret => seen.filter(s => s.ferret === ferret),
    stop: () => void server.stop(true),
  };
};

/** The file's text, or undefined when it cannot be read (a missing task must never look like an empty script). */
const safeRead = (path: string): string | undefined => {
  // only a task or queued-message file of a ferret session (the pointer pattern), never a path that climbs out of it
  if (path.split('/').includes('..') || !POINTER.test(`Read the file ${path}`)) return undefined;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
};

/**
 * The next tool call of a script, from the calls the program already made after the newest pointer. A Ferretry tool that the program
 * keeps behind its own tool search (Claude Code defers MCP tools) is asked for with that search first, as a real model does.
 */
const planNext = (
  wire: Wire,
  steps: Script['steps'],
  calls: readonly string[],
  tools: readonly string[],
  split: ToolIndex['split'],
): Call | undefined => {
  let done = 0;
  for (const step of steps) {
    let searched = false;
    if (step.kind === 'CALL' && calls[done] === 'ToolSearch') {
      searched = true;
      done++;
    }
    if (done >= calls.length) {
      const wanted = step.arg.split(' ')[0] ?? '';
      const loaded = tools.some(t => t === wanted || t.endsWith(`__${wanted}`));
      if (step.kind === 'CALL' && wire === 'messages' && !loaded && !searched && tools.includes('ToolSearch'))
        return {
          name: 'ToolSearch',
          input: {
            query: `select:${wanted.startsWith('mcp__') ? wanted : `mcp__ferretry__${wanted}`}`,
            max_results: 1,
          },
        };
      return makeCall(wire, step, tools, done, split);
    }
    done++;
  }
  return undefined;
};

interface Call {
  readonly name: string;
  /** A Codex tool inside a namespace is called by its short name plus the namespace. */
  readonly namespace?: string;
  readonly input: Json;
}

/** The shell tool of each program, and a Ferretry tool found by the end of its name. Unknown tool: a shell echo says so. */
const makeCall = (
  wire: Wire,
  step: { kind: StepKind; arg: string },
  tools: readonly string[],
  position: number,
  split: ToolIndex['split'],
): Call | undefined => {
  if (step.kind !== 'CALL') {
    if (wire === 'messages')
      return {
        name: tools.includes('Bash') ? 'Bash' : (tools.find(t => /bash|shell/iu.test(t)) ?? 'Bash'),
        input: {
          command: step.arg,
          description: `step ${String(position)}`,
          ...(step.kind === 'JOB' ? { run_in_background: true } : {}),
        },
      };
    const name = tools.includes('exec_command')
      ? 'exec_command'
      : (tools.find(t => /shell|exec/iu.test(t)) ?? 'exec_command');
    return {
      name,
      input: name === 'shell' ? { command: ['bash', '-lc', step.arg] } : { cmd: step.arg, yield_time_ms: 110_000 },
    };
  }
  const space = step.arg.indexOf(' ');
  const wanted = (space < 0 ? step.arg : step.arg.slice(0, space)).trim();
  let args: Json = {};
  try {
    args = obj(JSON.parse(space < 0 ? '{}' : step.arg.slice(space + 1)));
  } catch {
    args = {};
  }
  const name =
    tools.find(t => t === wanted) ??
    tools.find(t => t.endsWith(`__${wanted}`)) ??
    tools.find(t => t.endsWith(wanted)) ??
    `mcp__ferretry__${wanted}`;
  const nested = split.get(name);
  return nested === undefined ? { name, input: args } : { name: nested.name, namespace: nested.namespace, input: args };
};

const answerMessages = (body: Json, stream: boolean, call: Call | undefined, final: string): Response => {
  const id = `msg_${crypto.randomUUID().slice(0, 8)}`;
  const content =
    call === undefined
      ? [{ type: 'text', text: final }]
      : [{ type: 'tool_use', id: `toolu_${crypto.randomUUID().slice(0, 8)}`, name: call.name, input: call.input }];
  const stop = call === undefined ? 'end_turn' : 'tool_use';
  const message = {
    id,
    type: 'message',
    role: 'assistant',
    model: text(body.model) || 'made-up-model',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
  if (!stream) return Response.json(message);
  const block = content[0];
  const open =
    block?.type === 'tool_use'
      ? { type: 'tool_use', id: (block as { id: string }).id, name: (block as { name: string }).name, input: {} }
      : { type: 'text', text: '' };
  const delta =
    block?.type === 'tool_use'
      ? { type: 'input_json_delta', partial_json: JSON.stringify(call?.input ?? {}) }
      : { type: 'text_delta', text: final };
  return new Response(
    sse([
      ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: open }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      [
        'message_delta',
        { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } },
      ],
      ['message_stop', { type: 'message_stop' }],
    ]),
    { headers: { 'content-type': 'text/event-stream' } },
  );
};

const answerResponses = (body: Json, stream: boolean, call: Call | undefined, final: string): Response => {
  const n = crypto.randomUUID().slice(0, 8);
  const item =
    call === undefined
      ? {
          type: 'message',
          id: `msg-${n}`,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: final, annotations: [] }],
        }
      : {
          type: 'function_call',
          id: `fc-${n}`,
          call_id: `call-${n}`,
          name: call.name,
          ...(call.namespace === undefined ? {} : { namespace: call.namespace }),
          arguments: JSON.stringify(call.input),
          status: 'completed',
        };
  const response = {
    id: `response-${n}`,
    object: 'response',
    created_at: 1,
    model: text(body.model) || 'made-up-model',
    status: 'completed',
    output: [item],
    usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
  };
  if (!stream) return Response.json(response);
  const events: (readonly [string, unknown])[] = [
    ['response.created', { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }],
    [
      'response.output_item.added',
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { ...item, status: 'in_progress', ...(call === undefined ? { content: [] } : {}) },
      },
    ],
    ...(call === undefined
      ? ([
          [
            'response.output_text.delta',
            { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: final },
          ],
        ] as const)
      : []),
    ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }],
    ['response.completed', { type: 'response.completed', response }],
  ];
  return new Response(sse(events), { headers: { 'content-type': 'text/event-stream' } });
};

/**
 * A MADE-UP MODEL ON LOOPBACK THAT STOPS IN THE MIDDLE OF AN ANSWER, for the tests of an agent that goes on over a restart of Ferretry. It
 * speaks the two wires the agents know (Anthropic messages, OpenAI chat completions), so a REAL agent program answers with no account, no
 * key and no network. A test says what the next call with tools gets; a call without tools (a title for the conversation) gets one word.
 */
interface Asked {
  readonly path: string;
  /** The whole request, as text: what the agent sent the model. */
  readonly body: string;
}
/** What one model call answers: words in two halves, or a shell command. `rest` and `command` come only once {@link SlowModel.release} was called. */
type Answer =
  | { readonly first: string; readonly rest: string }
  | { readonly command: string; readonly held: boolean; readonly bare: boolean };

export interface SlowModel {
  readonly url: string;
  /** Every call that offered tools, in order (a title call is not one). */
  readonly asked: readonly Asked[];
  /** Words that stop in the middle until {@link release}. */
  readonly saysInTwo: (first: string, rest: string) => void;
  /** A shell command; `held` waits for {@link release} before the agent hears of it, `bare` says no word about what the command is for. */
  readonly runs: (command: string, held?: boolean, bare?: boolean) => void;
  readonly release: () => void;
  readonly stop: () => Promise<void>;
}

interface Tool {
  readonly name?: string;
  readonly function?: { readonly name?: string };
}
type Send = (name: string, data: unknown) => void;

const shellOf = (tools: readonly Tool[]): string => {
  const names = tools.map(tool => tool.name ?? tool.function?.name ?? '');
  return names.find(name => /^(?:bash|shell)$/iu.test(name)) ?? names.find(name => /bash|shell/iu.test(name)) ?? 'bash';
};

/** Anthropic's messages, streamed. */
const anthropic = {
  begin: (send: Send) =>
    send('message_start', {
      message: {
        id: 'm',
        type: 'message',
        role: 'assistant',
        content: [],
        model: 'made-up',
        stop_reason: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    }),
  open: (send: Send) => send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
  words: (send: Send, text: string) => send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }),
  tool: (send: Send, id: string, name: string, input: string) => {
    send('content_block_start', { index: 0, content_block: { type: 'tool_use', id, name, input: {} } });
    send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: input } });
  },
  end: (send: Send, tool: boolean) => {
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 6 } });
    send('message_stop', {});
  },
};

/** OpenAI's chat completions, streamed. */
const chunk = (delta: unknown, finish: string | null = null) => ({
  id: 'c',
  object: 'chat.completion.chunk',
  created: 1,
  model: 'made-up',
  choices: [{ index: 0, delta, finish_reason: finish }],
});
const openai: typeof anthropic = {
  begin: send => send('', chunk({ role: 'assistant', content: '' })),
  open: () => undefined,
  words: (send, text) => send('', chunk({ content: text })),
  tool: (send, id, name, input) =>
    send('', chunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: input } }] })),
  end: (send, tool) => send('', chunk({}, tool ? 'tool_calls' : 'stop')),
};

export function startSlowModel(models: readonly string[]): SlowModel {
  const asked: Asked[] = [];
  const next: Answer[] = [];
  let calls = 0;
  let gate = Promise.withResolvers<void>();

  const answer = (wire: typeof anthropic, tools: readonly Tool[]): Response => {
    const given = tools.length === 0 ? undefined : next.shift();
    const held = gate.promise;
    const plain = wire === openai;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send: Send = (name, data) =>
          controller.enqueue(
            encoder.encode(
              plain
                ? `data: ${JSON.stringify(data)}\n\n`
                : `event: ${name}\ndata: ${JSON.stringify({ type: name, ...(data as object) })}\n\n`,
            ),
          );
        wire.begin(send);
        if (given !== undefined && 'command' in given) {
          if (given.held) await held;
          calls += 1;
          wire.tool(
            send,
            `call_${calls}`,
            shellOf(tools),
            JSON.stringify({ command: given.command, ...(given.bare ? {} : { description: 'Say it' }) }),
          );
          wire.end(send, true);
        } else {
          wire.open(send);
          wire.words(send, given?.first ?? 'Done.');
          if (given !== undefined) {
            await held;
            wire.words(send, given.rest);
          }
          wire.end(send, false);
        }
        if (plain) controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    // An answer that waits in the middle is quiet for as long as a restart takes.
    idleTimeout: 200,
    fetch: async request => {
      const { pathname } = new URL(request.url);
      const wire = pathname.endsWith('/messages')
        ? anthropic
        : pathname.endsWith('/chat/completions')
          ? openai
          : undefined;
      if (request.method === 'POST' && wire !== undefined) {
        const body = await request.text();
        const tools = ((JSON.parse(body) as { tools?: readonly Tool[] }).tools ?? []) as readonly Tool[];
        if (tools.length > 0) asked.push({ path: pathname, body });
        return answer(wire, tools);
      }
      if (pathname.endsWith('/models'))
        return Response.json({
          object: 'list',
          data: models.map(id => ({ type: 'model', object: 'model', id, display_name: id })),
          has_more: false,
        });
      return new Response('{}', { status: 404 });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    asked,
    saysInTwo: (first, rest) => {
      gate = Promise.withResolvers<void>();
      next.push({ first, rest });
    },
    runs: (command, held = false, bare = false) => {
      if (held) gate = Promise.withResolvers<void>();
      next.push({ command, held, bare });
    },
    release: () => gate.resolve(),
    stop: async () => await server.stop(true),
  };
}

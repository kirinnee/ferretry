// The FAKE provider of the benchmark: a real HTTP server on a loopback port speaking the OpenAI chat wire (SSE), so the real
// `fy acp` agent — its provider adapter, its mode, its tools, its journal — runs end to end with no network and no key.
// It plays a model that solves the wordstat task in one bash call and then says it is done. Nothing here is a stub of the
// agent: only the model on the other end of the wire is scripted.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOLVE = join(dirname(fileURLToPath(import.meta.url)), 'solve.ts');

export interface Reading {
  readonly input: number;
  readonly output: number;
  readonly cached: number;
}
/** What the two model calls of one run report, in the order they happen. */
export const FAKE_CALLS: readonly Reading[] = [
  { input: 1200, output: 340, cached: 800 },
  { input: 1500, output: 60, cached: 1200 },
];

export interface FakeProvider {
  /** The base URL the agent's plan reaches it at (no key is ever checked: it only needs to be sent). */
  readonly baseUrl: string;
  /** Points the "model" at the repo the next run edits; `wrong` makes it leave the repo untouched. */
  aim(repo: string, wrong: boolean): void;
  stop(): Promise<void>;
}

const frame = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`;
const usageFrame = (reading: Reading): string =>
  frame({
    choices: [],
    usage: {
      prompt_tokens: reading.input,
      completion_tokens: reading.output,
      prompt_tokens_details: { cached_tokens: reading.cached },
    },
  });

/** The model's tool call: the arguments arrive in two pieces, as a real stream's do. */
function toolCallBody(repo: string, wrong: boolean): string {
  const args = JSON.stringify({
    command: `bun ${SOLVE} ${repo}${wrong ? ' wrong' : ''}`,
    description: 'Add the --json flag and its test',
  });
  const cut = Math.floor(args.length / 2);
  // A stream names the call once, in its first piece; the later pieces carry only more of the arguments.
  const piece = (first: boolean, text: string): unknown => ({
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              ...(first ? { id: 'call_1', type: 'function' } : {}),
              function: { ...(first ? { name: 'bash' } : {}), arguments: text },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  });
  return (
    frame(piece(true, args.slice(0, cut))) +
    frame(piece(false, args.slice(cut))) +
    frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) +
    usageFrame(FAKE_CALLS[0] as Reading) +
    'data: [DONE]\n\n'
  );
}

const finalBody = (): string =>
  frame({ choices: [{ delta: { content: 'Added --json and a test; the tests pass.' }, finish_reason: null }] }) +
  frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }) +
  usageFrame(FAKE_CALLS[1] as Reading) +
  'data: [DONE]\n\n';

export function startFakeProvider(): FakeProvider {
  let repo = '';
  let wrong = false;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      if (!new URL(request.url).pathname.endsWith('/chat/completions'))
        return new Response('not found', { status: 404 });
      const body = (await request.json()) as { messages?: { role?: string }[] };
      // Answered from the conversation alone: once a tool result is in it the work is done (free mode adds a status message after it).
      const finished = body.messages?.some(message => message.role === 'tool') === true;
      return new Response(finished ? finalBody() : toolCallBody(repo, wrong), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    aim: (next, mistaken) => {
      repo = next;
      wrong = mistaken;
    },
    stop: async () => {
      await server.stop(true);
    },
  };
}

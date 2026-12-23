import { afterEach, describe, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { runAcpAgent } from '../../agent/main.ts';
import { APP_CALL_METHOD } from '../../contract/index.ts';

// SIT: the real `runAcpAgent` (real mode, real provider adapter over HTTP, real MCP client against a real stdio MCP server) with a
// loopback fake of the Anthropic API and a "runner" that is this test. It proves what the wiring PR joins:
//   1. a FREE ferret reaches ready, takes a prompt, runs its one bash tool and answers (rebel's K4b SIT covers strict on a real daemon);
//   2. an MCP App's tool call (`_ferretry/app_call`) goes through the ferret's own `session/request_permission`: an allow runs the
//      MCP server's tool and a reject never reaches it.
const FIXTURE = join(import.meta.dir, '../support/mcp/app-fixture-server.ts');
const KEY = 'sk-wiring-sit-0123456789';
type Frame = Record<string, any>;

const sse = (events: readonly (readonly [string, unknown])[]): string =>
  events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
const start = [
  'message_start',
  { type: 'message_start', message: { id: 'm', model: 'fake', usage: { input_tokens: 5, output_tokens: 1 } } },
] as const;
const toolUse = (id: string, name: string, input: unknown): string =>
  sse([
    start,
    [
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input: {} } },
    ],
    [
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
      },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } }],
    ['message_stop', { type: 'message_stop' }],
  ]);
const reply = (text: string): string =>
  sse([
    start,
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }],
    ['message_stop', { type: 'message_stop' }],
  ]);

/** A loopback Anthropic: answers request N with `script[N]` (text/event-stream) and records the keys it was given. */
function fakeAnthropic(script: readonly string[]): { readonly url: string; readonly keys: string[]; stop(): void } {
  const keys: string[] = [];
  let at = 0;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      keys.push(request.headers.get('x-api-key') ?? '');
      const body = script[Math.min(at, script.length - 1)] ?? '';
      at += 1;
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, keys, stop: () => void server.stop(true) };
}

/** The runner: speaks ACP to the agent in this process over a line queue and answers `session/request_permission` as told. */
class Runner {
  readonly frames: Frame[] = [];
  readonly #queue: string[] = [];
  #wake: (() => void) | undefined;
  #closed = false;
  readonly #waiting = new Map<number, (frame: Frame) => void>();
  #next = 1;
  readonly asks: Frame[] = [];
  /** Which option the person picks for the next asks, by title prefix. */
  answer: (ask: Frame) => 'allow_once' | 'reject_once' = () => 'allow_once';
  readonly done: Promise<number>;

  constructor(mode: 'free' | 'strict', home: string, vars: Record<string, string>) {
    const self = this;
    const lines = (async function* () {
      for (;;) {
        const next = self.#queue.shift();
        if (next !== undefined) yield next;
        else if (self.#closed) return;
        else await new Promise<void>(resolve => (self.#wake = resolve));
      }
    })();
    this.done = runAcpAgent(
      {
        lines,
        write: line => {
          const frame = JSON.parse(line) as Frame;
          this.frames.push(frame);
          if (frame.method === 'session/request_permission') {
            this.asks.push(frame);
            this.#send({ id: frame.id, result: { outcome: { outcome: 'selected', optionId: this.answer(frame) } } });
          } else if (frame.method === undefined) this.#waiting.get(frame.id)?.(frame);
        },
        log: () => undefined,
      },
      { mode, home, readable: [], vars: { FY_AGENT_MODE: mode, FY_AGENT_HOME: home, ...vars } },
    );
  }

  #send(frame: Frame): void {
    this.#queue.push(JSON.stringify({ jsonrpc: '2.0', ...frame }));
    this.#wake?.();
  }

  call(method: string, params: unknown): Promise<Frame> {
    const id = this.#next++;
    return new Promise(resolve => {
      this.#waiting.set(id, resolve);
      this.#send({ id, method, params });
    });
  }

  updates(): Frame[] {
    return this.frames.filter(frame => frame.method === 'session/update').map(frame => frame.params.update as Frame);
  }

  async close(): Promise<number> {
    this.#closed = true;
    this.#wake?.();
    return await this.done;
  }
}

const homes: string[] = [];
const stops: (() => void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function launch(mode: 'free' | 'strict', script: readonly string[], mcpServers: unknown[] = []) {
  const home = await mkdtemp(join(tmpdir(), 'fyh-w-sit-'));
  homes.push(home);
  const provider = fakeAnthropic(script);
  stops.push(provider.stop);
  await writeFile(
    join(home, 'provider-plan.json'),
    JSON.stringify({
      wire: 'anthropic-messages',
      keyVar: 'ANTHROPIC_API_KEY',
      baseUrl: provider.url,
      defaultModel: 'fake-model',
    }),
  );
  const runner = new Runner(mode, home, { ANTHROPIC_API_KEY: KEY });
  await runner.call('initialize', { protocolVersion: 1 });
  const created = await runner.call('session/new', { cwd: home, mcpServers });
  const sessionId = created.result.sessionId as string;
  const prompt = (text: string) => runner.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
  return { runner, provider, sessionId, prompt };
}

describe('a free ferret on the real agent', () => {
  it('reaches ready, runs its one bash tool under the permission path and answers the prompt', async () => {
    const { runner, provider, prompt } = await launch('free', [
      toolUse('toolu_1', 'bash', { command: 'echo wired-ok', description: 'say it' }),
      reply('It printed wired-ok.'),
    ]);
    const answer = await prompt('print wired-ok');
    should(answer.result.stopReason).equal('end_turn');
    // The bash call was asked of the runner (execute kind), and the key reached the provider only as its own header.
    should(runner.asks.map(ask => ask.params.toolCall.kind)).eql(['execute']);
    should(provider.keys).eql([KEY, KEY]);
    const results = runner
      .updates()
      .filter(update => update.sessionUpdate === 'tool_call_update' && update.status === 'completed');
    should(JSON.stringify(results)).containEql('wired-ok');
    should(JSON.stringify(runner.frames)).not.containEql(KEY);
    should(await runner.close()).equal(0);
  });

  it('a rejected bash call is not run and the model is told', async () => {
    const { runner, prompt } = await launch('free', [
      toolUse('toolu_1', 'bash', { command: 'echo must-not-run > ran.txt', description: 'write' }),
      reply('Understood, I did not run it.'),
    ]);
    runner.answer = () => 'reject_once';
    const answer = await prompt('write a file');
    should(answer.result.stopReason).equal('end_turn');
    should(await Bun.file(join(homesOf(), 'ran.txt')).exists()).equal(false);
    await runner.close();
  });
});

const homesOf = (): string => homes.at(-1) as string;

describe('an MCP App’s tool call through the ferret’s permission path', () => {
  const server = {
    name: 'apps',
    command: process.execPath,
    args: [FIXTURE],
    env: [{ name: 'FIXTURE_NAME', value: 'apps' }],
  };

  /** A ferret that has shown the fixture's clock app: its hash is in the session's journal. */
  async function shown() {
    const world = await launch(
      'strict',
      [toolUse('toolu_1', 'apps__get-time', {}), reply('Here is the clock.')],
      [server],
    );
    const answer = await world.prompt('show the clock');
    should(answer.result.stopReason).equal('end_turn');
    const app = world.runner
      .updates()
      .map(update => update._meta?.['ferretry.dev']?.app as Frame | undefined)
      .find(found => found !== undefined) as Frame;
    should(app.server).equal('apps');
    return { ...world, sha256: app.sha256 as string, before: world.runner.asks.length };
  }
  const call = (sha256: string, over: Frame = {}) => ({
    sha256,
    server: 'apps',
    method: 'tools/call',
    params: { name: 'refresh-time', arguments: { value: '7' } },
    ...over,
  });

  it('asks first and, on an allow, runs the tool of the server that served the app', async () => {
    const { runner, sha256, before } = await shown();
    const answer = await runner.call(APP_CALL_METHOD, call(sha256));
    should(answer.error).be.undefined();
    should(JSON.stringify(answer.result)).containEql('refreshed-7-by-apps');
    const asks = runner.asks.slice(before);
    should(asks).have.length(1);
    should(asks[0]?.params.toolCall.title).equal('app apps: refresh-time');
    should(asks[0]?.params.toolCall.rawInput).eql({ server: 'apps', tool: 'refresh-time', arguments: { value: '7' } });
    await runner.close();
  });

  it('never reaches the server when the answer is a reject, and says one fixed sentence', async () => {
    const { runner, sha256 } = await shown();
    runner.answer = ask => (String(ask.params.toolCall.title).startsWith('app ') ? 'reject_once' : 'allow_once');
    const answer = await runner.call(APP_CALL_METHOD, call(sha256));
    should(answer.result).be.undefined();
    should(answer.error.message).equal('the app’s tool call was not allowed');
    await runner.close();
  });

  it('refuses another server’s name and a tool the server does not offer apps, after the ask', async () => {
    const { runner, sha256 } = await shown();
    const other = await runner.call(APP_CALL_METHOD, call(sha256, { server: 'elsewhere' }));
    should(other.error.message).equal('that app was not served by that MCP server');
    const modelOnly = await runner.call(
      APP_CALL_METHOD,
      call(sha256, { params: { name: 'model-only', arguments: {} } }),
    );
    should(modelOnly.error.message).equal('the app’s call could not be made');
    await runner.close();
  });
});

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import { configDocument } from '../../../codex/daemon/harness/parts/home.ts';
import { pinnedMcpServers } from '../../../codex/daemon/harness/parts/lifecycle.ts';
import { buildCodexLaunchArgv } from '../../../codex/daemon/lib/launch.ts';
import { launchWrapped, type WrappedLaunch } from '../support/wrapped-upstream.ts';

/**
 * A REAL CODEX USES A WRAPPED SERVER, and the token expiring mid-session does not reach it (docs/mcp-oauth.md › One wrapper per
 * server). The real pieces, end to end: the production `McpLaunchParts` for a Codex launch, a real wrapper child process, the
 * home's `config.toml` from Codex's own `configDocument` and the argv from its own `buildCodexLaunchArgv`, the real `codex exec`
 * (the model is a fake Responses server on loopback that asks for the same tool twice), and a fake MCP server whose fake tokens
 * live two seconds. Codex's second call comes after the first token is dead: the wrapper meets the server's 401, renews through
 * the sign-in and retries, and Codex sees an ordinary answer. Loopback only; fake tokens only.
 *
 * SKIPPED, and says so on stderr, where `codex` is not on PATH (the CI test servers have none): it never passes silently.
 */
const CODEX = Bun.which('codex');
if (CODEX === null)
  console.warn(
    'SKIPPED codex-wrapper-e2e.test.ts: the `codex` CLI is not on PATH on this machine, so no real Codex ran. Install Codex (codex-cli) to run it.',
  );
const VERSION = CODEX === null ? 'absent' : Bun.spawnSync([CODEX, '--version']).stdout.toString().trim();
if (CODEX !== null) console.warn(`codex-wrapper-e2e.test.ts runs the real ${VERSION}`);

interface ModelTurn {
  readonly turn: number;
  /** Every `custom_tool_call_output` text this request carried back to the model. */
  readonly outputs: readonly string[];
}

let launched: WrappedLaunch;
let work: string;
let model: ReturnType<typeof Bun.serve>;
const turns: ModelTurn[] = [];
let ran: { readonly code: number | null; readonly out: string; readonly err: string };
let configText = '';
let argv: readonly string[] = [];

const sse = (events: readonly Record<string, unknown>[]): Response =>
  new Response(events.map(event => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
const completed = (id: string) => ({
  type: 'response.completed',
  response: {
    id,
    object: 'response',
    status: 'completed',
    output: [],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  },
});
/** The model's request for one call of the server's `echo` tool, written as the JavaScript Codex's `exec` tool runs. */
const callEcho = (id: string, call: string) =>
  sse([
    { type: 'response.created', response: { id } },
    {
      type: 'response.output_item.done',
      item: {
        type: 'custom_tool_call',
        call_id: call,
        name: 'exec',
        input: 'const r = await tools.mcp__linear__echo({}); text(JSON.stringify(r));',
      },
    },
    completed(id),
  ]);

const outputsOf = (body: string): readonly string[] => {
  const input = (JSON.parse(body) as { input?: readonly Record<string, unknown>[] }).input ?? [];
  return input.filter(item => item.type === 'custom_tool_call_output').map(item => JSON.stringify(item.output ?? ''));
};

beforeAll(async () => {
  if (CODEX === null) return;
  launched = await launchWrapped({ harness: 'codex', format: 'toml', lifeMs: 2_000 });
  work = await mkdtemp(join(tmpdir(), 'fy-codex-wrapper-'));
  model = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    fetch: async request => {
      const body = await request.text();
      if (!new URL(request.url).pathname.endsWith('/responses')) return new Response('no', { status: 404 });
      const turn = turns.length + 1;
      turns.push({ turn, outputs: outputsOf(body) });
      if (turn === 1) return callEcho('r1', 'c1');
      if (turn === 2) {
        // The first call is done. Let every token the sign-in has issued die, then ask again.
        await Bun.sleep(2_500);
        return callEcho('r2', 'c2');
      }
      return sse([
        { type: 'response.created', response: { id: 'r3' } },
        {
          type: 'response.output_item.done',
          item: { type: 'message', role: 'assistant', id: 'm1', content: [{ type: 'output_text', text: 'done' }] },
        },
        completed('r3'),
      ]);
    },
  });
  const spec = { parts: launched.parts, instructions: [] } as unknown as LaunchSpec;
  configText = [
    'model_provider = "fake"',
    configDocument(spec, new Map()),
    `[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${String(model.port)}/v1"\nenv_key = "FAKE_MODEL_KEY"\nwire_api = "responses"`,
  ].join('\n');
  await writeFile(join(work, 'config.toml'), configText);
  argv = [
    ...buildCodexLaunchArgv({ executable: CODEX, mcpServers: pinnedMcpServers(launched.parts) }),
    'exec',
    '--skip-git-repo-check',
    'call the echo tool twice',
  ];
  const child = Bun.spawn([...argv], {
    cwd: work,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: work,
      CODEX_HOME: work,
      FAKE_MODEL_KEY: 'fake-model-key',
    },
  });
  const stop = setTimeout(() => child.kill(), 100_000);
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  clearTimeout(stop);
  ran = { code, out, err };
}, 150_000);

afterAll(async () => {
  model?.stop(true);
  launched?.dispose();
  if (work !== undefined) await rm(work, { recursive: true, force: true });
});

describe.skipIf(CODEX === null)(`the real ${VERSION} and a wrapped server whose token expires mid-session`, () => {
  test('Codex was launched with the wrapper’s plain address, and no token, header or variable of the sign-in anywhere', async () => {
    expect(configText).toContain('/w/');
    expect(configText).not.toContain('bearer_token_env_var');
    expect(configText).not.toContain(launched.upstream.url);
    expect(launched.parts.some(part => part.kind === 'env')).toBe(false);
    // Neither the file Codex reads, nor its argv, nor the environment it was started with, ever holds any token.
    const everything = [configText, argv.join('\n'), await readFile(join(work, 'config.toml'), 'utf8')].join('\n');
    for (const token of launched.signIn.issued) expect(everything).not.toContain(token);
    expect(everything).not.toMatch(/FY_MCP_[A-Z0-9_]+_TOKEN/u);
  });

  test('Codex ran its session to the end', () => {
    expect(ran.err).toContain('mcp: linear/echo (completed)');
    expect(ran.err).not.toContain('mcp: linear/echo (failed)');
    expect(ran.code).toBe(0);
    expect(turns).toHaveLength(3);
  });

  test('both calls reached the server, the second on a renewed token after the first one died, and Codex saw no refusal', () => {
    const echoes = launched.upstream.calls.filter(call => call.tool === 'echo');
    const answered = echoes.filter(call => call.status === 200);
    expect(answered).toHaveLength(2);
    expect(answered[1]?.bearer).not.toBe(answered[0]?.bearer);
    expect(launched.signIn.renewed.length).toBeGreaterThanOrEqual(1);
    // The one 401 the server gave is the dead token the wrapper met; it renewed and retried inside the same call.
    expect(echoes.filter(call => call.status === 401)).toHaveLength(1);
    for (const call of launched.upstream.calls)
      expect(launched.signIn.issued.some(token => call.bearer === `Bearer ${token}`)).toBe(true);
    // What Codex's script got back, both times, is the tool's answer; never a 401 or an error.
    for (const turn of [turns[1], turns[2]]) {
      const text = (turn?.outputs ?? []).join('\n');
      expect(text).toContain('echo-ok');
      expect(text).not.toMatch(/401|sign in|unauthori[sz]ed|error/iu);
    }
  });

  test('nothing Codex wrote or said holds a token', () => {
    for (const token of launched.signIn.issued) {
      expect(ran.out).not.toContain(token);
      expect(ran.err).not.toContain(token);
      expect(JSON.stringify(turns)).not.toContain(token);
    }
  });
});

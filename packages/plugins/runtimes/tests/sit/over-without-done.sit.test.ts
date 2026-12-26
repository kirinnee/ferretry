/**
 * THE WHOLE WAY of "a helper's turn ended without done" for a CODEX helper: the REAL daemon (its own wiring, state store, hooks, pane
 * and transcript reads, route), the REAL `fy` (`fy wait`, `fy send`, `fy signal done`) and the REAL pinned Codex with a scripted
 * model. The units test every part with doubles; the faults found so far lived BETWEEN parts. The rows: `support/over-rows.ts`; what a Codex
 * helper has in the background has a test with the real Codex of its own (`codex/tests/sit/background-work.test.ts`).
 */
import { afterAll, beforeAll, describe, setDefaultTimeout } from 'bun:test';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { overRows } from '../support/over-rows.ts';
import { eventually, OverWorld, type Reply, ScriptedModel } from '../support/over-world.ts';

setDefaultTimeout(900_000);

/**
 * The pinned Codex (CODEX_SIT_BINARY; `scripts/ci/pin-codex.ts` installs it) and the `config.toml` that sends it to the scripted
 * model: the same words as `codex/tests/support/sit-binary.ts` and `launch-world.ts`, which a test of this package does not import.
 * Where a run REQUIRES the binary (CI=true or CODEX_SIT_REQUIRED=1) a missing one FAILS; it never skips.
 */
const binary = process.env.CODEX_SIT_BINARY;
const skipSit = binary === undefined && process.env.CI !== 'true' && process.env.CODEX_SIT_REQUIRED !== '1';
const loopbackConfig = (port: number): string => `model = "fake-model"
model_provider = "fake"
check_for_update_on_startup = false
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${String(port)}/v1"
wire_api = "responses"
[analytics]
enabled = false
[features]
plugins = false
apps = false
responses_websockets = false
responses_websockets_v2 = false
[tui]
screen_reader_detection_done = true
`;

const model = new ScriptedModel();
let server: ReturnType<typeof serve> | undefined;
let world: OverWorld | undefined;
let lead = '';
let calls = 0;

interface Item {
  readonly type?: string;
  readonly role?: string;
  readonly content?: unknown;
}
const isUser = (item: Item): boolean => item.type === 'message' && item.role === 'user';

/** The model's answer as one item of the Responses API. */
function itemOf(reply: Reply): Record<string, unknown> {
  calls += 1;
  const n = String(calls);
  if ('say' in reply) {
    const content = [{ type: 'output_text', text: reply.say, annotations: [] }];
    return { type: 'message', id: `m-${n}`, role: 'assistant', status: 'completed', content };
  }
  const words = { cmd: reply.run, ...(reply.background === true ? { yield_time_ms: 300 } : {}) };
  return {
    type: 'function_call',
    id: `fc-${n}`,
    call_id: `call-${n}`,
    name: 'exec_command',
    arguments: JSON.stringify(words),
  };
}

/** A Responses endpoint in front of the scripted model. */
const serve = () =>
  Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      const text = await request.text();
      if (!text.startsWith('{')) return new Response('{}');
      const items = (JSON.parse(text) as { input?: Item[] }).input ?? [];
      const called = items.slice(items.findLastIndex(isUser) + 1).some(item => item.type === 'function_call');
      const messages = items.filter(isUser).map(item => JSON.stringify(item));
      const item = itemOf(await model.answer(messages, called));
      const response = { id: `r-${String(calls)}`, object: 'response', created_at: 1, model: 'fake-model' };
      const usage = { input_tokens: 10, output_tokens: 1, total_tokens: 11 };
      const events = [
        { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { ...response, status: 'completed', output: [item], usage } },
      ];
      return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });

beforeAll(async () => {
  if (skipSit) return;
  if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
  const codex = binary;
  server = serve();
  const port = server.port ?? 0;
  world = await OverWorld.start('codex', model, {
    withoutClaude: true,
    seed: async ({ bin, userHome, project }) => {
      // A link, never a chmod through it: the file is shared, and a new ctime makes it a new Codex to every daemon that uses it.
      await symlink(codex, path.join(bin, 'codex'));
      const bash = Bun.which('bash');
      if (bash !== null) await symlink(bash, path.join(bin, 'sh'));
      const home = path.join(userHome, '.codex');
      await mkdir(home, { mode: 0o700 });
      await writeFile(
        path.join(home, 'config.toml'),
        `${loopbackConfig(port)}[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n`,
      );
      await writeFile(path.join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), {
        mode: 0o600,
      });
    },
  });
  lead = await world.ferret('LEAD', 'hello');
  await eventually(
    'the lead answered',
    () => model.kindsOf('LEAD').length >= 1,
    () => model.story(),
  );
});

afterAll(async () => {
  await world?.daemon.stop();
  await server?.stop(true);
});

describe('a Codex helper whose turn ended without done, the whole way (SIT)', () => {
  overRows(() => ({ world: world as OverWorld, lead }), skipSit);
});

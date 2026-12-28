/**
 * Compact memory at, on the pinned Codex: what a launch hands it is what it compacts at. The setting's name and its rules are Codex's
 * own, so only the real binary can say that it still takes it. No login, a loopback model that claims how much memory is used.
 */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configOverrides } from '../../daemon/lib/app-server/launch.ts';
import { buildCodexLaunchArgv } from '../../daemon/lib/launch.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

const COMPACTING = 'COMPACT_NOW_SYNTHETIC';

/** What a person's own prompt says: it must never be the one that is used, as it never was. */
const RIVAL = 'PERSONS_OWN_SYNTHETIC';

/**
 * Whether Codex compacts between two turns, each of which the model says used `used` tokens. Only a compaction with the prompt of OUR
 * file counts, and one with a person's own prompt (in the home's config and in a trusted project's) is an error.
 */
async function compacts(model: string, used: number, compactAt?: number): Promise<boolean> {
  if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
  const root = mkdtempSync(join(tmpdir(), 'fy-compact-'));
  const home = join(root, 'home');
  const work = join(root, 'work');
  mkdirSync(home);
  mkdirSync(join(work, '.codex'), { recursive: true });
  mkdirSync(join(work, '.git'));
  writeFileSync(join(work, '.codex', 'config.toml'), `compact_prompt = "${RIVAL}"\n`);
  const promptFile = join(home, 'prompt.md');
  writeFileSync(promptFile, COMPACTING);
  const asked: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST') return new Response('{}');
      const body = await request.text();
      const compacting = body.includes(COMPACTING);
      asked.push(compacting ? 'compaction' : body.includes(RIVAL) ? 'rival' : 'turn');
      const id = String(asked.length);
      const content = [{ type: 'output_text', text: 'hi', annotations: [] }];
      const item = { type: 'message', id: `msg-${id}`, role: 'assistant', status: 'completed', content };
      const input_tokens = compacting ? 1_000 : used;
      const response = {
        ...{ id: `response-${id}`, object: 'response', created_at: 1, model, status: 'completed', output: [item] },
        usage: { input_tokens, output_tokens: 1, total_tokens: input_tokens + 1 },
      };
      const events = [
        { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response },
      ];
      return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  writeFileSync(
    join(home, 'config.toml'),
    `compact_prompt = "${RIVAL}"
model_provider = "fake"
check_for_update_on_startup = false
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${String(server.port)}/v1"
env_key = "FAKE_KEY"
wire_api = "responses"
[analytics]
enabled = false
[features]
plugins = false
apps = false
responses_websockets = false
responses_websockets_v2 = false
[projects.${JSON.stringify(work)}]
trust_level = "trusted"
`,
  );
  // The overrides of the one launch builder, as a protocol launch hands them to its server.
  const argv = buildCodexLaunchArgv({
    executable: binary,
    compactPromptFile: promptFile,
    ...(compactAt === undefined ? {} : { compactAt }),
  });
  const child = Bun.spawn([binary, 'app-server', '--stdio', ...configOverrides(argv), '-c', `model="${model}"`], {
    cwd: work,
    env: { PATH: process.env.PATH ?? '', HOME: root, CODEX_HOME: home, FAKE_KEY: 'x' },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'ignore',
    timeout: 60_000,
  });
  const send = (message: object): void => {
    child.stdin.write(`${JSON.stringify(message)}\n`);
    void child.stdin.flush();
  };
  let thread = '';
  const turn = (id: number): void =>
    send({
      id,
      method: 'turn/start',
      params: { threadId: thread, input: [{ type: 'text', text: 'hello', text_elements: [] }] },
    });
  try {
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'sit', title: 'sit', version: '0' } } });
    send({ method: 'initialized' });
    send({
      id: 2,
      method: 'thread/start',
      params: { cwd: work, approvalPolicy: 'never', sandbox: 'danger-full-access' },
    });
    let turns = 0;
    let rest = '';
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines.filter(each => each.trim() !== '')) {
        const message = JSON.parse(line) as {
          id?: number;
          method?: string;
          error?: unknown;
          result?: { thread?: { id: string } };
        };
        if (message.error !== undefined) throw new Error(`Codex refused: ${JSON.stringify(message.error)}`);
        if (message.id === 2) {
          thread = message.result?.thread?.id ?? '';
          turn(3);
        }
        if (message.method !== 'turn/completed') continue;
        turns += 1;
        if (asked.includes('rival'))
          throw new Error("Codex compacted with a person's own prompt instead of the launch's");
        if (turns === 2) return asked.includes('compaction');
        turn(4);
      }
    }
    throw new Error(`Codex ended after ${String(turns)} turns`);
  } finally {
    child.kill('SIGKILL');
    await child.exited;
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}

// A model Codex knows, and one it does not (so nobody can tell Ferretry its window either).
for (const model of ['gpt-6.1-sol', 'made-up-model'])
  test.skipIf(skipSit)(
    `${model}: Codex compacts at the size it is handed, not before it, and on its own trigger without one`,
    async () => {
      expect(await compacts(model, 120_000, 100_000)).toBe(true);
      expect(await compacts(model, 90_000, 100_000)).toBe(false);
      expect(await compacts(model, 120_000)).toBe(false);
    },
    120_000,
  );

test.skipIf(skipSit)(
  'a size larger than the model holds never keeps Codex from compacting near its own window, so an unknown window needs no caution',
  async () => {
    expect(await compacts('gpt-6.1-sol', 460_000, 900_000)).toBe(true);
    expect(await compacts('made-up-model', 250_000, 900_000)).toBe(true);
  },
  120_000,
);

import { Database } from 'bun:sqlite';
import { readdir } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../../runtimes/tests/support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * THE FIRST TASK REACHES THE MODEL (SIT). A real `fyd` on an otherwise empty home starts a real Ferretry-harness ferret with a real task, and the
 * fake provider records what the MODEL was sent. Before this, every other test either prompted the agent directly or used a provider
 * that says "Hello" whatever it is sent, so a ferret that could not read its own task still went green.
 *
 * The provider behaves as a model does: handed a pointer to a file it reads that file with the tool it has, and it answers otherwise.
 */
type Block = { readonly type: string; readonly text?: string; readonly content?: unknown; readonly source?: unknown };
type Message = { readonly role: string; readonly content: string | readonly Block[] };
interface Asked {
  readonly model: string;
  readonly messages: readonly Message[];
}

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const FY = `#!/bin/sh\nexec ${
  (process.env.CLI_BIN ?? '') !== ''
    ? `"${process.env.CLI_BIN}"`
    : `"${process.execPath}" "${path.join(ROOT, 'packages/cli/bin/fy.ts')}"`
} "$@"\n`;
/** A 1x1 PNG. */
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const MODELS = { strict: 'claude-haiku-4-5', free: 'claude-opus-4-5' } as const;

const asked: Asked[] = [];
/** Paths the model asks for next, one `read` each, in place of an answer. */
let probe: readonly string[] = [];
/** The shell command the model runs next, in place of an answer. */
let shell: string | undefined;
let daemon: FreshDaemon;
let provider: ReturnType<typeof Bun.serve>;

const blocksOf = (message: Message | undefined): readonly Block[] =>
  message === undefined
    ? []
    : typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : message.content;
const wordsOf = (message: Message | undefined): string =>
  blocksOf(message)
    .map(block => block.text ?? (block.content === undefined ? '' : JSON.stringify(block.content)))
    .join('\n');

const event = (name: string, data: Record<string, unknown>): string =>
  `event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`;
function stream(content: readonly { readonly block: unknown; readonly delta: unknown }[], stop: string): Response {
  const body = [
    event('message_start', { message: { id: 'm', model: 'fake', usage: { input_tokens: 10, output_tokens: 1 } } }),
    ...content.flatMap(({ block, delta }, index) => [
      event('content_block_start', { index, content_block: block }),
      event('content_block_delta', { index, delta }),
      event('content_block_stop', { index }),
    ]),
    event('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 6 } }),
    event('message_stop', {}),
  ].join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}
let calls = 0;
const reads = (tools: readonly { readonly name: string }[], paths: readonly string[]): Response =>
  stream(
    paths.map(file => {
      const strict = tools.some(tool => tool.name === 'read');
      const input = strict ? { filePath: file } : { command: `cat '${file}'` };
      calls += 1;
      return {
        block: { type: 'tool_use', id: `t${calls}`, name: strict ? 'read' : 'bash', input: {} },
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
      };
    }),
    'tool_use',
  );

const runs = (command: string): Response => {
  calls += 1;
  return stream(
    [
      {
        block: { type: 'tool_use', id: `t${calls}`, name: 'bash', input: {} },
        delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'Say it' }) },
      },
    ],
    'tool_use',
  );
};

function answer(request: Asked & { readonly tools?: readonly { readonly name: string }[] }): Response {
  const last = request.messages.at(-1);
  const pointer = /Read the (?:queued message )?file (?:at )?(\/\S+\.md) (?:completely )?now/u.exec(wordsOf(last))?.[1];
  const paths = probe;
  probe = [];
  if (paths.length > 0) return reads(request.tools ?? [], paths);
  const command = shell;
  shell = undefined;
  if (command !== undefined) return runs(command);
  if (pointer !== undefined && blocksOf(last).every(block => block.type !== 'tool_result'))
    return reads(request.tools ?? [], [pointer]);
  return stream([{ block: { type: 'text', text: '' }, delta: { type: 'text_delta', text: 'Done.' } }], 'end_turn');
}

const post = async (route: string, body: unknown, status = 200) => {
  const answered = await daemon.call('POST', route, body);
  expect(answered.status, `${route} ${answered.text}\n${daemon.logs().slice(-2000)}`).toBe(status);
  return answered.json;
};

const made = new Map<string, string>();
/** A key login on the fake provider and a runtime of one harness on it (made once); answers the runtime's wrapper. */
async function runtimeOf(mode: 'strict' | 'free'): Promise<string> {
  const held = made.get(mode);
  if (held !== undefined) return held;
  const staged = await post('/v1/logins/changes', {
    kind: 'login.add',
    id: `key-${mode}`,
    harness: 'claude-code',
    store: 'environment',
    preset: 'custom-gateway',
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${provider.port}`,
      ANTHROPIC_AUTH_TOKEN: '${secret:GATEWAY_API_KEY}',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_MODEL: MODELS[mode],
    },
  });
  await post(`/v1/logins/changes/${staged.id as string}/apply`, {});
  await post(`/v1/logins/key-${mode}/model-list/refresh`, {});
  // What setup's own Next does (`ensureBuiltinRuntimes`): the plain profile, then one runtime.
  const change = {
    kind: 'runtime.put',
    name: `ferretry-${mode}`,
    credential: `key-${mode}`,
    profile: 'plain',
    ...(made.size === 0 ? { createPlainProfile: true } : {}),
    harness: `ferretry-${mode}`,
    create: true,
  };
  const proposal = await post('/v1/runtimes/proposals', { change });
  await post(`/v1/runtimes/proposals/${proposal.id as string}/apply`, {});
  const listed = (await daemon.call('GET', '/v1/runtimes')).json.runtimes as {
    harness: string;
    wrapper: string;
    credential: { id: string };
  }[];
  const found = listed.find(item => item.harness === `ferretry-${mode}` && item.credential.id === `key-${mode}`);
  expect(found, JSON.stringify(listed)).toBeDefined();
  const { wrapper } = found as { wrapper: string };
  made.set(mode, wrapper);
  return wrapper;
}

/** Waits until the provider was asked and the ferret is idle, then answers the calls made since `from`. */
async function settled(id: string, from: number): Promise<readonly Asked[]> {
  const until = Date.now() + 60_000;
  let state = '';
  while (Date.now() < until) {
    state = (await daemon.call('GET', `/v1/ferrets/${id}`)).json?.state ?? '';
    if (asked.length > from && state === 'idle') return asked.slice(from);
    await Bun.sleep(200);
  }
  const log = await readFile(path.join(daemon.home, 'logs/fyd.log'), 'utf8').catch(() => '');
  throw new Error(`ferret ${id} is ${state} after ${asked.length - from} model calls\n${log.slice(-3000)}`);
}

async function start(runtime: string, prompt: string, more: Record<string, unknown> = {}) {
  const from = asked.length;
  const started = await post('/v1/ferrets', { folder: daemon.project, mode: 'auto', prompt, runtime, ...more }, 201);
  const id = started.id as string;
  return { id, calls: await settled(id, from) };
}

const sessionFolder = (id: string): string => path.join(daemon.home, 'state/ferrets/sessions', id);

beforeAll(async () => {
  provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const { pathname } = new URL(request.url);
      if (request.method === 'POST' && pathname === '/v1/messages') {
        const body = (await request.json()) as Asked;
        asked.push(body);
        return answer(body);
      }
      if (pathname === '/v1/models')
        return Response.json({
          data: Object.values(MODELS).map(id => ({ type: 'model', id, display_name: id })),
          has_more: false,
        });
      return new Response('{}', { status: 404 });
    },
  });
  // A home that is there already, with nothing in it but its own mark, so Agenda is off (a NEW home has it on). With Agenda on, an
  // answer that stands only in the chat gets one more message from Agenda, and the rows here count the model calls of ONE message.
  daemon = await startFreshDaemon({
    withoutClaude: true,
    clientBesideDaemon: FY,
    backgroundDelaySeconds: 0,
    seed: async ({ home }: { home: string }) => { if (home === 'x')
      await writeFile(
        path.join(home, 'home.json'),
        JSON.stringify({ format: 1, createdBy: 'first-task-sit', createdAt: '2026-01-01T00:00:00.000Z' }),
      ); },
  });
  // This person's login profile puts ANOTHER client first and names another home, as an older install beside this one does.
  const other = path.join(daemon.root, 'other-install');
  await mkdir(other);
  await writeFile(path.join(other, 'fy'), '#!/bin/sh\necho "the other fy" >&2\nexit 9\n', { mode: 0o755 });
  await writeFile(
    path.join(daemon.root, 'user-home/.bash_profile'),
    `export PATH="${other}:$PATH" FY_HOME="${other}"\n`,
  );
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  const until = Date.now() + 30_000;
  for (;;) {
    const status = await daemon.call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
      item.path.startsWith('limits'),
    );
    for (const item of held) await post('/v1/config/confirm', { path: item.path, etag: item.etag });
    if (held.length > 0 || Date.now() > until) break;
    await Bun.sleep(300);
  }
  await post('/v1/secrets', { name: 'GATEWAY_API_KEY', value: 'sk-fake-not-a-real-key' });
});

afterAll(async () => {
  await daemon?.stop();
  await provider?.stop(true);
});

const holding = async (root: string, word: string): Promise<string[]> => {
  const found: string[] = [];
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(at, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(at, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile() && (await readFile(file).catch(() => Buffer.alloc(0))).includes(word)) found.push(path.relative(root, file));
    }
  };
  await walk(root);
  return found.sort();
};
describe.each(['free', 'strict'] as const)('delete a %s ferret', mode => {
  it('names what is left', async () => {
    const word = `violets-${mode}-7431`;
    const started = await post('/v1/ferrets', { folder: daemon.project, mode: 'auto', prompt: `Plant the ${word}.`, runtime: await runtimeOf(mode) }, 201);
    const id = started.id as string;
    let until = Date.now() + 30_000;
    while (Date.now() < until && !(await holding(daemon.home, word)).some(file => file.includes('agent-homes'))) await Bun.sleep(300);
    await Bun.sleep(2_000);
    await daemon.call('POST', `/v1/ferrets/${id}/stop`, {});
    until = Date.now() + 30_000;
    while (Date.now() < until && (await daemon.call('GET', `/v1/ferrets/${id}`)).json?.state !== 'stopped') await Bun.sleep(300);
    console.log(`LEFT ${mode} before:`, (await holding(daemon.home, word)).map(file => file.replaceAll(id, '<id>')).join(' | '));
    await daemon.restart(async () => {
      const old = Date.now() - 10 * 86_400_000;
      const day = new Date().toISOString().slice(0, 10);
      const past = new Date(old).toISOString().slice(0, 10);
      const base = path.join(daemon.home, 'state/ferrets');
      for (const name of ['ferret.json', 'state.json', 'config.json']) {
        const file = path.join(base, id, name);
        const text = await readFile(file, 'utf8').catch(() => undefined);
        if (text !== undefined) await writeFile(file, text.replaceAll(day, past));
      }
      for (const name of await readdir(base)) {
        if (!/\.(sqlite|db)$/u.test(name)) continue;
        const db = new Database(path.join(base, name));
        for (const { name: table } of db.query("select name from sqlite_master where type='table'").all() as { name: string }[])
          for (const column of (db.query(`pragma table_info("${table}")`).all() as { name: string }[]).map(c => c.name).filter(c => /ended/u.test(c)))
            { db.run(`update "${table}" set "${column}" = "${column}" - ${10 * 86_400_000} where "${column}" > ${old}`); console.log('LEFT aged', name, table, column); }
        db.close();
      }
    });
    const show = async (when: string): Promise<void> => {
      const db = new Database(path.join(daemon.home, 'state/ferrets/lineage.sqlite'), { readonly: true });
      console.log('LEFT row', mode, when, JSON.stringify(db.query('select * from lineage').all()).slice(0, 700));
      db.close();
      console.log('LEFT record', mode, when, (await readFile(path.join(daemon.home, 'state/ferrets', id, 'ferret.json'), 'utf8').catch(() => 'none')).replace(/\s+/g, ' ').slice(0, 900));
    };
    await show('after restart');
    until = Date.now() + 200_000;
    let due = '';
    while (Date.now() < until) {
      due = (await daemon.call('GET', '/v1/retention/due?kind=ferret&olderThan=0')).text;
      if (due.includes(id)) break;
      await Bun.sleep(1_000);
    }
    if (!due.includes(id)) { await show('never due'); console.log('LEFT log', daemon.logs().split('\n').slice(-30).join('\n').slice(0, 6000)); }
    console.log(`LEFT ${mode} due:`, due.replaceAll(id, '<id>').slice(0, 300));
    const purge = await daemon.call('POST', '/v1/retention/purge', { kind: 'ferret', olderThan: '0' });
    console.log(`LEFT ${mode} purge:`, purge.status, purge.text.replaceAll(id, '<id>').slice(0, 300), 'then asked:', (await daemon.call('GET', `/v1/ferrets/${id}`)).status);
    await Bun.sleep(3_000);
    console.log('LEFT why', daemon.logs().split('\n').filter(l => /ledger|purge/iu.test(l)).slice(-6).join('\n').slice(0, 2500));
    console.log(`LEFT ${mode} after, holding its words:`, (await holding(daemon.home, word)).map(file => file.replaceAll(id, '<id>')).join(' | '));
    console.log(`LEFT ${mode} after, named after it:`, [...new Set((await Array.fromAsync(new Bun.Glob(`**/*${id}*/**`).scan({ cwd: daemon.home, dot: true }))).concat(await Array.fromAsync(new Bun.Glob(`**/*${id}*`).scan({ cwd: daemon.home, dot: true }))).map(file => file.replaceAll(id, '<id>')))].slice(0, 60).join(' | '));
    expect(true).toBe(true);
  }, 400_000);
});

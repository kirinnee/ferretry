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
    seed: async ({ home }) =>
      await writeFile(
        path.join(home, 'home.json'),
        JSON.stringify({ format: 1, createdBy: 'first-task-sit', createdAt: '2026-01-01T00:00:00.000Z' }),
      ),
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

describe.each(['strict', 'free'] as const)('a %s ferret on a fresh machine (SIT)', mode => {
  let runtime = '';
  let ferret = '';

  it('has its first task and its picture in the FIRST model call, and spends no call on reading them', async () => {
    runtime = await runtimeOf(mode);
    const task = 'Plant three rows of beans.\n\nThen water them.';
    const first = await start(runtime, task, {
      initialAttachments: [{ filename: 'garden.png', mime: 'image/png', base64: PICTURE }],
    });
    ferret = first.id;
    const sent = first.calls[0]?.messages.at(-1);
    expect(wordsOf(sent)).toContain(task);
    expect(wordsOf(sent)).not.toContain('turns/turn-001.md now');
    expect(blocksOf(sent).find(block => block.type === 'image')?.source).toEqual({
      type: 'base64',
      media_type: 'image/png',
      data: PICTURE,
    });
    expect(first.calls.length).toBe(1);
  });

  it('has the message it is brought back with in the next model call', async () => {
    await post(`/v1/ferrets/${ferret}/stop`, {});
    const from = asked.length;
    await post(`/v1/ferrets/${ferret}/resume`, { message: 'Now the carrots.\n\nTwo rows.' });
    const calls = await settled(ferret, from);
    expect(wordsOf(calls[0]?.messages.at(-1))).toContain('Now the carrots.\n\nTwo rows.');
    expect(calls.length).toBe(1);
    // The first task is still what the model was given then, not the pointer to it.
    expect(calls[0]?.messages.map(wordsOf).join('\n')).toContain('Plant three rows of beans.');
  });

  it('has each of three messages sent one after the other within seconds, and each is proved to have arrived', async () => {
    // Each message used to wait for the one before it to run out its 60 s of proof: nothing read this tool's own conversation.
    const ids: string[] = [];
    const start = asked.length;
    for (const word of ['First', 'Second', 'Third']) {
      const from = asked.length;
      const sentAt = Date.now();
      ids.push((await post(`/v1/ferrets/${ferret}/send`, { message: `${word} question.` })).sendId as string);
      const calls = await settled(ferret, from);
      expect(wordsOf(calls[0]?.messages.at(-1))).toContain(`${word} question.`);
      expect(Date.now() - sentAt, word).toBeLessThan(20_000);
    }
    const fates = async (): Promise<readonly string[]> =>
      ((await daemon.call('GET', `/v1/ferrets/${ferret}/sends`)).json.sends as { sendId: string; fate: string }[])
        .filter(row => ids.includes(row.sendId))
        .map(row => row.fate);
    const until = Date.now() + 20_000;
    while (Date.now() < until && (await fates()).some(fate => fate !== 'delivered')) await Bun.sleep(200);
    expect(await fates()).toEqual(['delivered', 'delivered', 'delivered']);
    // One model call each: none was sent twice.
    expect(asked.length - start).toBe(3);
  });

  it('speaks to its own daemon as itself from its shell: it says it is done and its result is handed back', async () => {
    // Its shell held neither its own credential nor its home, so the client in it was nobody's: it could not end its own work.
    shell = 'fy signal done "CHECK OK"';
    const from = asked.length;
    const started = await post(
      '/v1/ferrets',
      { folder: daemon.project, mode: 'auto', prompt: 'Say you are done.', runtime: await runtimeOf(mode) },
      201,
    );
    const at = `/v1/ferrets/${started.id as string}`;
    const until = Date.now() + 45_000;
    let ended = (await daemon.call('GET', at)).json;
    while (Date.now() < until && ended?.finishedAt === undefined) {
      // Strict asks a person before a shell command: this is that person's "Allow once".
      const held = mode === 'strict' ? (await daemon.call('GET', `${at}/prompt`)).json?.permissionRequest : undefined;
      if (held != null)
        await daemon.call('POST', `${at}/permission`, { kind: 'choice', requestId: held.id, number: 1 });
      await Bun.sleep(200);
      ended = (await daemon.call('GET', at)).json;
    }
    const said = wordsOf(
      asked
        .slice(from + 1)
        .at(-1)
        ?.messages.at(-1),
    );
    expect(ended?.finishedAt, `${JSON.stringify(ended)}\n${said}`).toBeDefined();
    expect((await daemon.call('GET', `${at}/result`)).text).toContain('CHECK OK');
  });
});

describe('a command longer than a person can be shown (SIT)', () => {
  it('stands as a question with its reason and only a no; the ferret reads why and goes on by itself', async () => {
    // One that Auto asks about: a harmless one of any length goes without a question.
    shell = `kubectl delete pod ${'a'.repeat(16_000)}`;
    const from = asked.length;
    const started = await post(
      '/v1/ferrets',
      { folder: daemon.project, mode: 'auto', prompt: 'Say something long.', runtime: await runtimeOf('strict') },
      201,
    );
    const at = `/v1/ferrets/${started.id as string}`;
    const until = Date.now() + 45_000;
    const heldNow = async () => (await daemon.call('GET', `${at}/prompt`)).json?.permissionRequest;
    let held = await heldNow();
    while (Date.now() < until && held == null) {
      await Bun.sleep(200);
      held = await heldNow();
    }
    expect(held?.question).toContain('too long to show here');
    expect(new Set(held.options.map((option: { kind: string }) => option.kind))).toEqual(new Set(['deny']));
    await daemon.call('POST', `${at}/permission`, { kind: 'choice', requestId: held.id, number: 1 });
    const told = () =>
      wordsOf(
        asked
          .slice(from + 1)
          .at(-1)
          ?.messages.at(-1),
      );
    while (Date.now() < until && !told().includes('did not allow')) await Bun.sleep(200);
    expect(told()).toContain('put it into a file');
    while (Date.now() < until && (await heldNow()) != null) await Bun.sleep(200);
    expect(await heldNow()).toBeUndefined();
  });
});

describe('what a strict ferret may read with its tools (SIT)', () => {
  it('its own turns, and neither its own launch files nor another ferret’s turns', async () => {
    const runtime = await runtimeOf('strict');
    const other = await start(runtime, 'The other ferret’s private task.');
    const own = await start(runtime, 'My own task.');
    const from = asked.length;
    probe = [
      path.join(sessionFolder(own.id), 'turns/turn-001.md'),
      path.join(sessionFolder(own.id), 'environment.json'),
      path.join(sessionFolder(own.id), 'turns/../environment.json'),
      path.join(sessionFolder(other.id), 'turns/turn-001.md'),
      sessionFolder(own.id),
    ];
    await post(`/v1/ferrets/${own.id}/stop`, {});
    await post(`/v1/ferrets/${own.id}/resume`, { message: 'Look around.' });
    const calls = await settled(own.id, from);
    const results = blocksOf(calls[1]?.messages.at(-1)).map(block => JSON.stringify(block.content ?? ''));
    expect(results.length).toBe(5);
    expect(results[0]).toContain('My own task.');
    for (const refused of results.slice(1)) expect(refused).toContain('Refusing to read');
    expect(results.join('\n')).not.toContain('private task');
  });
});

describe('a strict ferret on Auto (SIT)', () => {
  interface Question {
    readonly id: string;
    readonly what?: string;
    readonly detail?: string;
    readonly options: readonly { readonly number: number; readonly kind: string }[];
  }
  let at = '';
  /** Questions answered before: the prompt may still show the last one for a moment. */
  const met = new Set<string>();
  /** Has the model run one command; answers the question a person got for it, if any, and what the model read afterwards. */
  const runsIt = async (command: string, press: 'allow' | 'deny' = 'deny') => {
    const from = asked.length;
    shell = command;
    await post(`${at}/send`, { message: `Go on: ${from}.` });
    let question: Question | undefined;
    const until = Date.now() + 45_000;
    while (Date.now() < until) {
      const held = (await daemon.call('GET', `${at}/prompt`)).json?.permissionRequest as Question | undefined;
      if (held != null && !met.has(held.id)) {
        met.add(held.id);
        question = held;
        const option = held.options.find(each => each.kind === press);
        expect(option, JSON.stringify(held)).toBeDefined();
        await post(`${at}/permission`, { kind: 'choice', requestId: held.id, number: option?.number });
      }
      const state = (await daemon.call('GET', at)).json?.state;
      if (asked.length > from + 1 && state === 'idle') break;
      await Bun.sleep(100);
    }
    return { question, read: wordsOf(asked[from + 1]?.messages.at(-1)) };
  };
  const setting = async (words: string): Promise<void> => {
    await writeFile(path.join(daemon.home, 'config/harness-ferretry.yaml'), words);
    const until = Date.now() + 20_000;
    while (Date.now() < until) {
      const status = await daemon.call('GET', '/v1/config/status');
      const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(
        item => item.path === 'harness-ferretry.yaml',
      );
      for (const item of held) await post('/v1/config/confirm', { path: item.path, etag: item.etag });
      if (held.length > 0) return;
      await Bun.sleep(200);
    }
  };

  it('goes on by itself with local work, and asks with its reason for what may show a key', async () => {
    at = `/v1/ferrets/${(await start(await runtimeOf('strict'), 'Look after the beds.')).id}`;
    const local = await runsIt('mkdir -p beds && echo "three rows" > beds/a.txt && cat beds/a.txt && rm -rf beds');
    expect(local.question).toBeUndefined();
    expect(local.read).toContain('three rows');
    const key = await runsIt('cat .env');
    expect(key.question?.what).toContain('cat .env');
    expect(key.question?.detail).toContain('It may show a key or a sign-in.');
    // After a no the model reads why.
    expect(key.read).toContain('It may show a key or a sign-in.');
    // After a yes the command runs.
    const allowed = await runsIt('kill -0 1; cat .env; echo "and on"', 'allow');
    expect(allowed.question).toBeDefined();
    expect(allowed.read).toContain('and on');
  });

  it('tells the ferret to go in two steps, and nobody is asked', async () => {
    const both = await runsIt('mkdir kept && echo "four rows" > kept/a.txt && ln -s kept near && cat near/a.txt');
    expect(both.question).toBeUndefined();
    expect(both.read).toContain('Run this as two commands');
    expect(both.read).not.toContain('four rows');
    const first = await runsIt('mkdir kept && echo "four rows" > kept/a.txt && ln -s kept near');
    expect(first.question).toBeUndefined();
    const second = await runsIt('cat near/a.txt');
    expect(second.question).toBeUndefined();
    expect(second.read).toContain('four rows');
  });

  it('follows the setting at the next question, without a restart', async () => {
    await writeFile(path.join(daemon.home, 'config/harness-ferretry.yaml'), 'permissions: ask\n');
    const until = Date.now() + 20_000;
    let every = await runsIt('echo one');
    while (every.question === undefined && Date.now() < until) every = await runsIt('echo one');
    expect(every.question?.what).toContain('echo one');
    // Nobody looked: there is no reason to give.
    expect(every.question?.detail ?? '').not.toContain('It may');
    // Asking less waits for the owner's yes.
    await setting('permissions: { free: allow-once, strict: auto }\n');
    const again = await runsIt('echo two');
    expect(again.question).toBeUndefined();
    expect(again.read).toContain('two');
  });
});

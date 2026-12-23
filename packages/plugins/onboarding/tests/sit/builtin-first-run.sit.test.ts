import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type FreshDaemon, startFreshDaemon } from '../../../runtimes/tests/support/fresh-daemon.ts';
import { FERRETRY_HARNESS_NOT_OFFERED, FERRETRY_HARNESS_OFFERED } from '@ferretry/plugin-ferretry-harness/contract';
import { ensureBuiltinRuntimes } from '../../app/features/sign-in/builtin-runtimes.ts';

setDefaultTimeout(240_000);

/**
 * THE BUILT-IN-ONLY FIRST RUN (SIT). A REAL `fyd` on an EMPTY `FY_HOME`, with NO Claude Code and NO Codex on the machine: the only AI
 * tool is Ferretry (built in). It proves what a person on such a machine meets, end to end through the daemon's own routes:
 *
 *   1. the machine lists the built-in agent as found, and no runtime exists            (nothing is made before a key)
 *   2. a key login is added (a secret and an endpoint login that points at a FAKE provider on loopback; no paid API is ever reached)
 *   3. onboarding's own create path (`ensureBuiltinRuntimes`, the same code the Sign-in page's Next runs) makes the runtime(s):
 *      a weak model makes "Ferretry Strict" only; a strong model makes "Ferretry Free" then "Ferretry Strict"
 *   4. the runtime can launch (that is what the first-ferret page's Start needs), and a ferret started on it reaches ready.
 *
 * Ports the system picks only, loopback only, no relay. `fy` is a script that runs the repository's own `acp` entry, so the ferret is the real agent.
 */
let daemon: FreshDaemon;
let provider: ReturnType<typeof Bun.serve>;
const providerHits: string[] = [];
/** The key each model call carried, so the test can say the agent really spent the login's key (and only on this loopback address). */
const sentKeys: string[] = [];
const event = (name: string, data: unknown): string => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const ANSWER = [
  event('message_start', {
    type: 'message_start',
    message: {
      id: 'msg_fake',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-4-5',
      content: [],
      stop_reason: null,
      usage: { input_tokens: 10, output_tokens: 1 },
    },
  }),
  event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
  event('content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'Hello from the fake provider.' },
  }),
  event('content_block_stop', { type: 'content_block_stop', index: 0 }),
  event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 6 } }),
  event('message_stop', { type: 'message_stop' }),
].join('');
/** The models the fake provider lists for any key. */
const MODELS = ['claude-haiku-4-5', 'claude-opus-4-5'];

const ROOT = path.resolve(import.meta.dir, '../../../../..');
/** `fy` on the daemon's PATH, the way the CLI SITs run it: the compiled binary when `CLI_BIN` names one (the CI binary tier), else the CLI's own entry from source (which routes `fy acp` to the agent). */
const FY = `#!/bin/sh\nexec ${
  (process.env.CLI_BIN ?? '') !== ''
    ? `"${process.env.CLI_BIN}"`
    : `"${process.execPath}" "${path.join(ROOT, 'packages/cli/bin/fy.ts')}"`
} "$@"\n`;

/** The daemon as the page's own client: a route name and its params become one request as the owner at this machine. */
const client = (): Pick<PluginClient, 'call'> =>
  ({
    call: async (
      route: string,
      init?: { body?: unknown; params?: Record<string, string>; query?: Record<string, string> },
    ) => {
      const [method, template] = route.split(' ') as [string, string];
      let url = template;
      for (const [name, value] of Object.entries(init?.params ?? {})) url = url.replace(`:${name}`, value);
      const asked = await daemon.call(method, url, init?.body);
      if (asked.status >= 400) throw new Error(`${route} ${asked.status}: ${asked.text}`);
      return asked.json;
    },
  }) as unknown as Pick<PluginClient, 'call'>;

/** Stores a secret and adds an endpoint login whose API key is that secret and whose address is the fake provider. */
async function addKeyLogin(id: string, model: string): Promise<void> {
  const secret = await daemon.call('POST', '/v1/secrets', { name: 'GATEWAY_API_KEY', value: 'sk-fake-not-a-real-key' });
  expect(secret.status, secret.text).toBe(200);
  const staged = await daemon.call('POST', '/v1/logins/changes', {
    kind: 'login.add',
    id,
    harness: 'claude-code',
    store: 'environment',
    // The Custom gateway preset: an Anthropic-compatible address, a key, a model, and a model-list Test at that same address.
    preset: 'custom-gateway',
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${provider.port}`,
      ANTHROPIC_AUTH_TOKEN: '${secret:GATEWAY_API_KEY}',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_MODEL: model,
    },
  });
  expect(staged.status, `${staged.text}\n${daemon.logs().slice(-2000)}`).toBe(200);
  const applied = await daemon.call('POST', `/v1/logins/changes/${staged.json.id as string}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
  // What the Add login panel does next: read the models this key can use (a built-in runtime has none to offer without them).
  const listed = await daemon.call('POST', `/v1/logins/${id}/model-list/refresh`, {});
  expect([listed.status, listed.json?.outcome], listed.text).toEqual([200, 'refreshed']);
}

const runtimeNames = async (): Promise<string[]> =>
  ((await daemon.call('GET', '/v1/runtimes')).json.runtimes as { name: string }[]).map(runtime => runtime.name);

beforeAll(async () => {
  // A fake provider on loopback: the agent's base URL points here, so no real API is ever reached.
  provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const { pathname } = new URL(request.url);
      providerHits.push(`${request.method} ${pathname}`);
      if (request.method === 'POST' && pathname === '/v1/messages') {
        // The agent's one model call: answered as the Anthropic Messages stream, so the turn finishes the way a real one does.
        sentKeys.push(request.headers.get('x-api-key') ?? request.headers.get('authorization') ?? '');
        await request.text();
        return new Response(ANSWER, { headers: { 'content-type': 'text/event-stream' } });
      }
      // The one thing a key login asks its provider is which models the key can use (Add login's model list).
      if (request.method === 'GET' && pathname === '/v1/models')
        return Response.json({ data: MODELS.map(id => ({ type: 'model', id, display_name: id })), has_more: false });
      return new Response('{"type":"error","error":{"type":"not_found_error","message":"fake provider"}}', {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  daemon = await startFreshDaemon({ withoutClaude: true, clientBesideDaemon: FY });
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  const until = Date.now() + 30_000;
  for (;;) {
    const status = await daemon.call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
      item.path.startsWith('limits'),
    );
    for (const item of held)
      expect((await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag })).status).toBe(200);
    if (held.length > 0 || Date.now() > until) break;
    await Bun.sleep(300);
  }
});

afterAll(async () => {
  await daemon?.stop();
  await provider?.stop(true);
});

describe('a machine with only the built-in agent, first run (SIT)', () => {
  it('lists the built-in agent as found (only while it is offered), with its mode and the strong-model list, and no runtime yet', async () => {
    // The first answer after the daemon starts only begins the read of what is installed; a later one carries it.
    let view = await daemon.call('GET', '/v1/onboarding');
    for (
      let tries = 0;
      tries < 40 &&
      view.json?.harnesses?.some(
        (tool: { builtin?: unknown; install?: unknown }) => tool.builtin !== undefined && tool.install === undefined,
      );
      tries++
    ) {
      await Bun.sleep(250);
      view = await daemon.call('GET', '/v1/onboarding');
    }
    expect(view.status, view.text).toBe(200);
    const harnesses = view.json.harnesses as {
      key: string;
      install?: { found: boolean };
      builtin?: { mode: string; strongModels: unknown[] };
    }[];
    const builtin = harnesses.filter(tool => tool.builtin !== undefined);
    expect(builtin.map(tool => [tool.key, tool.builtin?.mode, tool.install?.found])).toEqual([
      ['ferretry-free', 'free', FERRETRY_HARNESS_OFFERED],
      ['ferretry-strict', 'strict', FERRETRY_HARNESS_OFFERED],
    ]);
    expect(builtin[0]?.builtin?.strongModels.length).toBeGreaterThan(0);
    expect(await runtimeNames()).toEqual([]);
  });

  it('no key login: nothing is made, and Later stays a good answer', async () => {
    expect(await ensureBuiltinRuntimes(client(), undefined)).toEqual({ kind: 'later' });
    expect(await runtimeNames()).toEqual([]);
  });

  it('a key login with a weak model makes the strict runtime only', async () => {
    await addKeyLogin('weak-key', 'claude-haiku-4-5');
    const answer = await ensureBuiltinRuntimes(client(), { loginId: 'weak-key', model: 'claude-haiku-4-5' });
    expect(answer, `LOGS>>${daemon.logs().replace(/\n/gu, '\n  ')}<<`).toEqual({
      kind: 'made',
      names: ['ferretry-strict'],
    });
    expect(await runtimeNames()).toEqual(['ferretry-strict']);
  });

  it('running it again adds nothing', async () => {
    expect(await ensureBuiltinRuntimes(client(), { loginId: 'weak-key', model: 'claude-haiku-4-5' })).toEqual({
      kind: 'made',
      names: [],
    });
    expect(await runtimeNames()).toEqual(['ferretry-strict']);
  });

  it.skipIf(FERRETRY_HARNESS_OFFERED)(
    'while the agent is held back its runtime starts nothing, and says why',
    async () => {
      const row = (
        (await daemon.call('GET', '/v1/runtimes')).json.runtimes as { name: string; launch: unknown }[]
      ).find(item => item.name === 'ferretry-strict');
      expect(row?.launch).toMatchObject({ available: false, reason: FERRETRY_HARNESS_NOT_OFFERED });
      const refused = await daemon.call('POST', '/v1/ferrets', {
        folder: daemon.project,
        mode: 'auto',
        prompt: 'Say hello.',
        runtime: 'ferretry-strict',
      });
      expect([refused.status, refused.text]).toEqual([409, expect.stringContaining(FERRETRY_HARNESS_NOT_OFFERED)]);
      // A start that names the login and no runtime is refused the same way: no runtime row speaks for it.
      const bare = await daemon.call('POST', '/v1/ferrets', {
        folder: daemon.project,
        mode: 'auto',
        prompt: 'Say hello.',
        harness: 'ferretry-strict',
        login: 'weak-key',
      });
      expect([bare.status, bare.text]).toEqual([409, expect.stringContaining(FERRETRY_HARNESS_NOT_OFFERED)]);
      // The key was never spent: the only thing asked of the provider is which models it can use.
      expect(providerHits.filter(hit => hit.startsWith('POST'))).toEqual([]);
    },
  );

  it.skipIf(!FERRETRY_HARNESS_OFFERED)(
    'the runtime can launch: this is what the first-ferret page needs to offer Start',
    async () => {
      const listed = await daemon.call('GET', '/v1/runtimes');
      const runtime = (
        listed.json.runtimes as { name: string; harness: string; launch: { available: boolean; reason?: string } }[]
      ).find(item => item.name === 'ferretry-strict');
      expect([runtime?.harness, runtime?.launch.available, runtime?.launch.reason ?? null]).toEqual([
        'ferretry-strict',
        true,
        null,
      ]);
    },
  );

  it.skipIf(!FERRETRY_HARNESS_OFFERED)('a ferret started on it reaches ready', async () => {
    const listed = await daemon.call('GET', '/v1/runtimes');
    const wrapper = (listed.json.runtimes as { name: string; wrapper: string }[]).find(
      item => item.name === 'ferretry-strict',
    )?.wrapper;
    const started = await daemon.call('POST', '/v1/ferrets', {
      folder: daemon.project,
      mode: 'auto',
      prompt: 'Say hello.',
      runtime: wrapper,
    });
    expect(
      started.status,
      `${started.text}\n${await Bun.file(path.join(daemon.home, 'logs/fyd.log'))
        .text()
        .then(
          text => text.slice(-3000),
          () => '',
        )}`,
    ).toBe(201);
    const id = started.json.id as string;
    let state = '';
    const until = Date.now() + 90_000;
    while (Date.now() < until) {
      state = (await daemon.call('GET', `/v1/ferrets/${id}`)).json?.state ?? '';
      if (state === 'idle' || state === 'stopped') break;
      await Bun.sleep(500);
    }
    const ferret = await daemon.call('GET', `/v1/ferrets/${id}`);
    expect([state, ferret.json.harness ?? null], daemon.logs().slice(-3000)).toEqual(['idle', 'ferretry-strict']);
    // It spent the login's key, on the fake provider's loopback address and nowhere else.
    expect(providerHits).toContain('POST /v1/messages');
    expect(sentKeys.every(key => key.includes('sk-fake-not-a-real-key'))).toBe(true);
    await daemon.call('DELETE', `/v1/ferrets/${id}`);
  });

  it('a key login with a strong model makes free first, then strict', async () => {
    await addKeyLogin('strong-key', 'claude-opus-4-5');
    const answer = await ensureBuiltinRuntimes(client(), { loginId: 'strong-key', model: 'claude-opus-4-5' });
    expect(answer).toEqual({ kind: 'made', names: ['ferretry-free', 'ferretry-strict-strong-key'] });
    const listed = (await daemon.call('GET', '/v1/runtimes')).json.runtimes as {
      name: string;
      credential: { id: string };
      harness: string;
    }[];
    expect(listed.filter(item => item.credential.id === 'strong-key').map(item => [item.name, item.harness])).toEqual([
      ['ferretry-free', 'ferretry-free'],
      ['ferretry-strict-strong-key', 'ferretry-strict'],
    ]);
  });
});

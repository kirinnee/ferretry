import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * WHAT A PROFILE'S RULES DO FOR THE BUILT-IN AGENT (SIT). A runtime of Ferretry's own agent (like OpenCode, dsh, Kiro, Copilot
 * and Antigravity) takes a profile of MODEL SETS only (`generic-runtime.ts`, `profile()`): a profile that names an
 * `instructions/…` item is refused when the runtime is made, in words, so a person never believes rules reach an agent they
 * cannot. This pins that refusal on a real `fyd` (an empty home, the agent's own fake provider) beside the cure that gives
 * Claude Code and Codex their profile rules (`profile-instructions-launch.test.ts`).
 */
const ROOT = path.resolve(import.meta.dir, '../../../../..');
const FY = `#!/bin/sh\nexec ${
  (process.env.CLI_BIN ?? '') !== ''
    ? `"${process.env.CLI_BIN}"`
    : `"${process.execPath}" "${path.join(ROOT, 'packages/cli/bin/fy.ts')}"`
} "$@"\n`;
const MODEL = 'claude-opus-4-5';

let daemon: FreshDaemon;
let provider: ReturnType<typeof Bun.serve>;

const post = async (route: string, body: unknown) => await daemon.call('POST', route, body);

async function writeConfig(file: string, text: string): Promise<void> {
  const put = await daemon.call('PUT', '/v1/config/file', { path: file, text });
  expect(put.status, put.text).toBe(200);
  const etag = put.json?.pending?.etag ?? (put.json?.outcome === 'held' ? put.json.etag : undefined);
  if (etag !== undefined) expect((await post('/v1/config/confirm', { path: file, etag })).status).toBe(200);
}

beforeAll(async () => {
  provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/models')
        return Response.json({ data: [{ type: 'model', id: MODEL, display_name: MODEL }], has_more: false });
      return new Response('{}', { status: 404 });
    },
  });
  daemon = await startFreshDaemon({ withoutClaude: true, clientBesideDaemon: FY });
  expect((await post('/v1/secrets', { name: 'GATEWAY_API_KEY', value: 'sk-fake-not-a-real-key' })).status).toBe(200);
});

afterAll(async () => {
  await daemon?.stop();
  await provider?.stop(true);
});

describe('a built-in agent runtime on a profile that names instruction items (SIT)', () => {
  it('is refused in words when the runtime is made, so no rule is promised that cannot arrive', async () => {
    await writeConfig('instructions/person-style.yaml', 'text: "PERSON-RULE Always answer in rhymes."\n');
    await writeConfig('profiles/person.yaml', 'contents:\n  - instructions/person-style\n');
    const staged = await post('/v1/logins/changes', {
      kind: 'login.add',
      id: 'key-free',
      harness: 'claude-code',
      store: 'environment',
      preset: 'custom-gateway',
      env: {
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${provider.port}`,
        ANTHROPIC_AUTH_TOKEN: '${secret:GATEWAY_API_KEY}',
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_MODEL: MODEL,
      },
    });
    expect(staged.status, staged.text).toBe(200);
    expect((await post(`/v1/logins/changes/${staged.json.id as string}/apply`, {})).status).toBe(200);
    expect((await post('/v1/logins/key-free/model-list/refresh', {})).status).toBe(200);

    const refused = await post('/v1/runtimes/proposals', {
      change: {
        kind: 'runtime.put',
        name: 'own-agent',
        credential: 'key-free',
        profile: 'person',
        harness: 'ferretry-free',
        create: true,
      },
    });

    expect(refused.status, refused.text).toBe(409);
    expect(refused.json.code).toBe('runtime_refused');
    expect(refused.json.error).toContain('holds instructions/person-style');
    expect(refused.json.error).toContain('it takes only model sets');
  });
});

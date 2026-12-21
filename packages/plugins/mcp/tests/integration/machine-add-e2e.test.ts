/**
 * ADD ONCE, EVERY FERRET, ONE SIGN-IN (docs/mcp-scopes.md › Add for every ferret), against the real `fyd` on a temp home and
 * a FAKE OAuth provider on loopback (a port the system picks):
 *
 * - `POST /v1/mcp/servers` writes ONE item (`everywhere: true`, `auth: oauth` because the address answered 401) and no
 *   profile, no project file, no token anywhere in what it wrote;
 * - before anybody signs in, no ferret holds the server (it is left out of the launch, so no harness starts its own login);
 * - signing in does not authorize an older launch's helper for a server it never received; its next committed launch gets it,
 *   even when its profile never named this everywhere server, while a launch with no runtime gets none;
 * - the route is a person's: a ferret's own credential is refused.
 *
 * Fake tokens only, minted by the fake provider.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';
import { mcpOAuthSecretNames } from '../../contract/index.ts';
import { FakeProvider } from '../unit/oauth/fake-provider.ts';

const PWA_REDIRECT = 'https://ferretry.example.test/oauth/mcp-callback';
const PROFILE = 'contents:\n  - instructions/base\n';

let provider: FakeProvider;
let server: ReturnType<typeof Bun.serve>;
let daemon: RealDaemon;
let variable: string;

function listen(fetch: (request: Request) => Promise<Response>): ReturnType<typeof Bun.serve> {
  return Bun.serve({ hostname: '127.0.0.1', port: 0, fetch });
}

beforeAll(async () => {
  let current: FakeProvider | undefined;
  server = listen(async request => await (current as FakeProvider).handle(request));
  provider = new FakeProvider(`http://127.0.0.1:${String(server.port)}`, { expiresIn: 3600, sse: true });
  current = provider;
  variable = mcpOAuthSecretNames('mobbin', provider.serverUrl).variable;
  daemon = await bootRealDaemon(
    [
      { id: 'f1', mode: 'auto', harness: 'claude-code', runtime: 'claude-default' },
      { id: 'f3', mode: 'auto', harness: 'claude-code' },
    ],
    {
      'config/logins/claude-you.yaml': 'harness: claude-code\nstore: ferretry\n',
      'config/runtimes/claude-default.yaml': 'login: claude-you\nprofile: default\nagent: true\n',
      'config/profiles/default.yaml': PROFILE,
    },
  );
}, 30_000);

afterAll(async () => {
  await daemon?.dispose();
  server?.stop(true);
}, 30_000);

const body = () => ({ name: 'mobbin', server: { transport: 'url', url: provider.serverUrl, oauth: false } });

describe('adding one remote OAuth server for every ferret', () => {
  test('the preview looks at the address once and says it signs in; it writes nothing', async () => {
    const answer = await daemon.call('POST', '/v1/mcp/servers/preview', body());

    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toEqual({ scope: 'machine', replaces: false, ferrets: 2, oauth: true });
    await expect(readFile(join(daemon.home, 'config/mcp/mobbin.yaml'), 'utf8')).rejects.toThrow();
  });

  test('a ferret cannot add one: the route is a person’s', async () => {
    const answer = await daemon.call('POST', '/v1/mcp/servers', body(), { 'x-ferretry-session-id': 'f1' });

    expect(answer.status).toBe(403);
  });

  test('the add writes one item and nothing else: not the profile, and no token', async () => {
    const answer = await daemon.call('POST', '/v1/mcp/servers', body());

    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toEqual({ scope: 'machine', name: 'mobbin', oauth: true });
    const item = await readFile(join(daemon.home, 'config/mcp/mobbin.yaml'), 'utf8');
    expect(item).toContain('auth: oauth');
    expect(item).toContain('everywhere: true');
    expect(await readFile(join(daemon.home, 'config/profiles/default.yaml'), 'utf8')).toBe(PROFILE);
  });

  test('before anybody signs in no ferret holds it: it is left out, so no harness login starts', async () => {
    const ran = await daemon.fy('f1', ['mcp', 'token', variable]);

    expect(ran.code).toBe(1);
    expect(ran.out).toBe('');
  });

  test('only a new committed launch gets the newly signed-in server; a launch with no runtime does not', async () => {
    const start = await daemon.call('POST', '/v1/mcp/auth/mobbin', { redirectUri: PWA_REDIRECT });
    expect(start.status).toBe(200);
    const flow = JSON.parse(start.text) as { flowId: string; authorizeUrl: string };
    const done = await daemon.call('POST', `/v1/mcp/auth/flows/${flow.flowId}`, {
      callback: await provider.approve(flow.authorizeUrl),
    });
    expect(done.status).toBe(200);

    const older = await daemon.fy('f1', ['mcp', 'token', variable]);
    expect(older.code).toBe(1);
    expect(older.out).toBe('');
    await daemon.commitLaunch('f1', { [variable]: mcpOAuthSecretNames('mobbin', provider.serverUrl).access });
    const mine = await daemon.fy('f1', ['mcp', 'token', variable]);
    const bare = await daemon.fy('f3', ['mcp', 'token', variable]);

    expect(mine.err).toBe('');
    expect(mine.code).toBe(0);
    const bearer = (JSON.parse(mine.out) as { Authorization: string }).Authorization.replace(/^Bearer /u, '');
    expect(provider.issued).toContain(bearer);
    expect(bare.code).toBe(1);
    const item = await readFile(join(daemon.home, 'config/mcp/mobbin.yaml'), 'utf8');
    for (const issued of provider.issued) expect(item).not.toContain(issued);
  }, 30_000);
});

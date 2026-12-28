import { describe, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definePlugin, implementCli, route, verb } from '@ferretry/kernel/manifest';
import should from 'should';
import { createWorld } from '../../src/adapters/world.ts';
import { runFy } from '../../src/lib/run.ts';
import { capturedIo, entry, inventoryOf, registryOf } from '../unit/fakes.ts';
import { standInDaemon } from './support/stand-in-daemon.ts';

/**
 * `fy mcp token` acts as THIS ferret and only with its own `fys_` session credential: the daemon's token route refuses
 * the admin token. The shell's shared credential rule lets `FY_TOKEN` win, so a ferret whose environment also held
 * `FY_TOKEN` sent the admin token and was answered 403. Here the plugin is a stand-in with the real verb line and the
 * real route; the daemon is a loopback stand-in that records the bearer each request carried.
 */
const ROUTE = 'POST /v1/ferrets/:ferretId/mcp/token';
const VARIABLE = 'FY_MCP_LINEAR_0123456789ab_TOKEN';
const SESSION = 'fys_own-session-credential';
const SCOPE = { minimum: 'authenticated', audit: { skip: 'test' }, guard: { none: 'test' } } as const;

const manifest = definePlugin({
  id: 'mcp',
  title: 'MCP',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command'],
  actions: {
    routes: [route(ROUTE, { ...SCOPE, caller: 'any' })],
    cli: [verb('mcp token', { args: [{ name: 'variable', help: 'the sign-in variable' }], options: [] })],
  },
});

const mcpEntry = () =>
  entry(
    manifest,
    'h-mcp',
    implementCli(manifest, {
      build: ({ client, io, env }) => ({
        verbs: {
          'mcp token': async invocation => {
            await client.call(ROUTE, {
              params: { ferretId: env?.FY_SESSION_ID ?? '' },
              body: { variable: invocation.args[0] },
            });
            io.out('ok');
            return 0;
          },
        },
      }),
    }),
  );

const daemon = () =>
  standInDaemon((_request, path) =>
    path === '/v1/health'
      ? Response.json({ protocol: 1, version: '5.0.0' })
      : path === '/v1/plugins'
        ? Response.json(inventoryOf({ id: 'mcp', contract: 'h-mcp' }))
        : Response.json({ variable: VARIABLE, headers: { Authorization: 'Bearer renewed' } }),
  );

async function withHome<T>(use: (home: string, adminTokenPath: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'fy-mcp-token-'));
  const gate = join(home, '.ferretry', 'state', 'gate');
  await mkdir(gate, { recursive: true });
  // A real Ferretry 5 home carries the kernel's home.json; without it fy reads the folder as an older Ferretry's.
  await writeFile(
    join(home, '.ferretry', 'home.json'),
    JSON.stringify({ format: 1, createdBy: 'test', createdAt: '2026-12-24T00:00:00.000Z' }),
  );
  try {
    return await use(home, join(gate, 'admin-token'));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function runToken(home: string, environment: Record<string, string>, ...before: string[]) {
  const io = capturedIo();
  const world = createWorld({
    io,
    environment,
    userHome: home,
    identity: { binary: 'fy', version: '5.0.0' },
    product: 'ferretry',
    registry: registryOf(mcpEntry()),
    selfPath: join(home, 'bin', 'fy'),
    process: {
      exists: () => false,
      which: () => null,
      spawnDetached: () => {
        throw new Error('a test must not start a real process');
      },
    },
  });
  const code = await runFy([...before, 'mcp', 'token', VARIABLE], world);
  return { code, out: io.stdout(), err: io.stderr() };
}

const bearers = (seen: readonly { path: string; headers: Readonly<Record<string, string>> }[]) =>
  seen.filter(request => request.path.includes('/mcp/token')).map(request => request.headers.authorization);

describe('fy mcp token: which credential it presents', () => {
  it('sends the ferret’s own session credential, not FY_TOKEN, when the environment holds both', async () => {
    await withHome(async (home, adminTokenPath) => {
      await writeFile(adminTokenPath, 'admin-secret\n', { mode: 0o600 });
      const { url, seen } = daemon();

      const result = await runToken(home, {
        FY_URL: url,
        FY_TOKEN: 'owner-token',
        FY_SESSION_TOKEN: SESSION,
        FY_SESSION_ID: 'f1',
      });

      should(result.code).equal(0);
      should(bearers(seen)).deepEqual([`Bearer ${SESSION}`]);
    });
  });

  it('refuses --as-owner: it still sends the ferret’s own credential, never the host admin token', async () => {
    await withHome(async (home, adminTokenPath) => {
      await writeFile(adminTokenPath, 'admin-secret\n', { mode: 0o600 });
      const { url, seen } = daemon();

      await runToken(home, { FY_URL: url, FY_SESSION_TOKEN: SESSION, FY_SESSION_ID: 'f1' }, '--as-owner');

      should(bearers(seen)).deepEqual([`Bearer ${SESSION}`]);
    });
  });

  it('with no session credential exits 2 with a plain sentence and sends nothing, whatever FY_TOKEN or the admin token holds', async () => {
    await withHome(async (home, adminTokenPath) => {
      await writeFile(adminTokenPath, 'admin-secret\n', { mode: 0o600 });
      const { url, seen } = daemon();

      const result = await runToken(home, { FY_URL: url, FY_TOKEN: 'owner-token', FY_SESSION_ID: 'f1' });

      should(result.code).equal(2);
      should(result.out).equal('');
      should(result.err).match(/needs this ferret’s own session credential/u);
      should(seen).deepEqual([]);
    });
  });

  it('treats a pre-prefix credential as none: exit 2, nothing sent', async () => {
    await withHome(async (home, adminTokenPath) => {
      await writeFile(adminTokenPath, 'admin-secret\n', { mode: 0o600 });
      const { url, seen } = daemon();

      const result = await runToken(home, {
        FY_URL: url,
        FY_TOKEN: 'owner-token',
        FY_SESSION_TOKEN: 'old-unprefixed-credential',
        FY_SESSION_ID: 'f1',
      });

      should(result.code).equal(2);
      should(result.err).match(/needs this ferret’s own session credential/u);
      should(seen).deepEqual([]);
    });
  });
});

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import { type McpWrapperGrantsFile, McpWrapperGrantsFileSchema } from '../../contract/index.ts';
import { MCP_WRAPPER_URL, SpawnWrapperLauncher } from '../../daemon/adapters/wrapper-process.ts';
import { McpWrappers } from '../../daemon/lib/wrapper/directory.ts';
import { GrantLedger, type GrantStore } from '../../daemon/lib/wrapper/ledger.ts';
import { reconcile } from '../../daemon/lib/wrapper/reconcile.ts';
import { fileURLToPath } from 'node:url';
import { credentialDigest } from '../../daemon/lib/wrapper/digest.ts';

/**
 * A DAEMON RESTART WITH A RUNNING FERRET, over the real wrapper program and a real (fake) server on loopback: the ferret's address
 * keeps working across the restart, because the new daemon starts the wrapper on the port it had and holds the same grant. Fake
 * tokens built at run time.
 */
const TOKEN = `fake-token-${crypto.randomUUID()}`;
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const clock = {
  nowMs: () => Date.now(),
  after: (delayMs: number, fn: () => void) => {
    const timer = setTimeout(fn, delayMs);
    return () => clearTimeout(timer);
  },
};

/** A spawn port over real processes. */
const spawnPort = {
  start: (program: string, args: readonly string[]): ChildHandle => {
    const child = Bun.spawn([program, ...args], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: {} });
    cleanup.push(() => child.kill());
    return {
      pid: child.pid,
      stdout: child.stdout,
      stderr: child.stderr,
      write: (chunk: string | Uint8Array) => {
        child.stdin.write(chunk);
        child.stdin.flush();
      },
      kill: () => child.kill(),
      exited: child.exited,
      pipes: [],
      closePipes: () => undefined,
    } as unknown as ChildHandle;
  },
} as unknown as SpawnPort;

function upstream() {
  const seen: Array<string | null> = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      seen.push(request.headers.get('authorization'));
      return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
    },
  });
  cleanup.push(() => void server.stop(true));
  return { url: `http://127.0.0.1:${server.port}/mcp`, seen };
}

/** The grant file as a daemon keeps it, on disk. */
function fileStore(path: string): GrantStore {
  return {
    read: async () => {
      try {
        return McpWrapperGrantsFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
      } catch (error) {
        return (error as { code?: string }).code === 'ENOENT' ? { format: 1, ports: {}, grants: [] } : 'damaged';
      }
    },
    write: async file => void writeFileSync(path, JSON.stringify(file), { mode: 0o600 }),
  };
}

function daemon(path: string, behind: string[] = []) {
  const store = fileStore(path);
  const wrappers: McpWrappers = new McpWrappers({
    launcher: new SpawnWrapperLauncher(spawnPort, {
      program: process.execPath,
      args: [fileURLToPath(MCP_WRAPPER_URL)],
    }),
    clock,
    address: () => ({ host: '127.0.0.1', port: 0 }),
    credential: () => crypto.randomUUID().replaceAll('-', '').padEnd(43, 'q').slice(0, 43),
    tokens: () => ({ renew: async () => undefined, current: async () => ({ token: TOKEN }) }),
    onChange: () => ledger.changed(),
    onBehind: (server, reason) => void behind.push(`${server}:${reason}`),
  });
  const ledger = new GrantLedger({ store, snapshot: () => wrappers.snapshot(), say: () => undefined });
  return { wrappers, ledger };
}

const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-restart-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'wrapper-grants.json');
};

const post = (url: string): Promise<Response> => fetch(url, { method: 'POST', body: '{}' });

/** Boot replay is asynchronous: wait for the known grant/token to be installed, not merely for the TCP listener. */
async function answers(url: string, expectedStatus = 200): Promise<Response> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await post(url);
      if (response.status === expectedStatus) return response;
    } catch {
      await Bun.sleep(50);
    }
  }
  throw new Error('the wrapper never answered');
}

const restart = async (
  path: string,
  server: { url: string },
  running: readonly string[],
  behind: string[] = [],
): Promise<McpWrappers> => {
  const next = daemon(path, behind);
  const file = await next.ledger.load();
  for (const entry of reconcile({
    file,
    running: new Set(running),
    launches: new Map(running.map(id => [id, credentialDigest(id)])),
    bound: new Map(running.map(id => [id, new Set(['a'])])),
    resolve: () => ({ url: server.url, access: 'ACCESS' }),
  }))
    next.wrappers.restore(entry);
  cleanup.push(() => next.wrappers.stopAll());
  return next.wrappers;
};

describe('a daemon restart with a ferret that is still running', () => {
  test('the ferret’s address keeps working: same port, same grant, no new credential', async () => {
    const path = tmp();
    const server = upstream();
    const first = daemon(path);
    const url = (await first.wrappers.endpoint({
      server: 'a',
      url: server.url,
      access: 'ACCESS',
      ferret: 'f1',
      attempt: 'launch',
    })) as string;
    first.wrappers.commit('f1', 'launch', credentialDigest('f1'));
    expect((await post(url)).status).toBe(200);
    expect(server.seen).toEqual([`Bearer ${TOKEN}`]);
    await first.ledger.settled();
    // What the old daemon saved holds digests: neither the ferret's credential nor the token is in it.
    const saved = readFileSync(path, 'utf8');
    expect(saved).not.toContain(url.split('/w/')[1] as string);
    expect(saved).not.toContain(TOKEN);
    first.ledger.stop();
    first.wrappers.stopAll();
    await Bun.sleep(300);

    const second = await restart(path, server, ['f1']);
    expect((await answers(url)).status).toBe(200);
    expect(server.seen).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
    expect(second.grants().map(grant => grant.ferret)).toEqual(['f1']);
    // An address nobody was given is still refused.
    expect((await post(url.replace(/\/w\/.{3}/u, '/w/zzz'))).status).toBe(401);
  });

  test('a ferret that stopped while the daemon was down gets nothing back', async () => {
    const path = tmp();
    const server = upstream();
    const first = daemon(path);
    const url = (await first.wrappers.endpoint({
      server: 'a',
      url: server.url,
      access: 'ACCESS',
      ferret: 'f1',
      attempt: 'launch',
    })) as string;
    first.wrappers.commit('f1', 'launch', credentialDigest('f1'));
    await first.ledger.settled();
    first.ledger.stop();
    first.wrappers.stopAll();
    await Bun.sleep(300);

    const second = await restart(path, server, ['someone-else']);
    expect(second.grants()).toEqual([]);
    await Bun.sleep(300);
    await expect(post(url)).rejects.toThrow();
    expect(server.seen).toEqual([]);
  });

  test('a port another process took meanwhile moves the wrapper, never hands the token to that process, and names the ferrets behind', async () => {
    const path = tmp();
    const server = upstream();
    const first = daemon(path);
    const url = (await first.wrappers.endpoint({
      server: 'a',
      url: server.url,
      access: 'ACCESS',
      ferret: 'f1',
      attempt: 'launch',
    })) as string;
    first.wrappers.commit('f1', 'launch', credentialDigest('f1'));
    await first.ledger.settled();
    const saved = JSON.parse(readFileSync(path, 'utf8')) as McpWrapperGrantsFile;
    const port = saved.ports.a as number;
    first.ledger.stop();
    first.wrappers.stopAll();
    await Bun.sleep(300);

    const stranger: string[] = [];
    const taken = Bun.serve({
      hostname: '127.0.0.1',
      port,
      fetch: request => {
        stranger.push(request.headers.get('authorization') ?? '');
        return new Response('not a wrapper');
      },
    });
    cleanup.push(() => void taken.stop(true));
    const behind: string[] = [];
    const second = await restart(path, server, ['f1'], behind);
    for (let waited = 0; behind.length === 0 && waited < 100; waited += 1) await Bun.sleep(50);
    expect(behind).toEqual(['a:moved']);
    // The old address goes to the stranger (which never sees a token) and the wrapper is on another port.
    expect(await (await post(url)).text()).toBe('not a wrapper');
    expect(stranger.every(header => !header.includes(TOKEN))).toBe(true);
    expect(second.holders('a').get('f1')).toEqual({ moved: true });
    const portNow = second.snapshot().ports.a!;
    const oldCredentialAtNewPort = url.replace(`:${port}/`, `:${portNow}/`);
    expect((await answers(oldCredentialAtNewPort, 401)).status).toBe(401);
    expect(server.seen).toEqual([]);
    // The ferret's next launch is given an address on the new port.
    const fresh = (await second.endpoint({ server: 'a', url: server.url, access: 'ACCESS', ferret: 'f1' })) as string;
    expect(fresh).not.toContain(`:${port}/`);
    expect((await answers(fresh)).status).toBe(200);
  });
});

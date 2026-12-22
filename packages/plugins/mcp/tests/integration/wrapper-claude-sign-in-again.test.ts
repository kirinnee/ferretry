/**
 * THE "SIGN IN AGAIN" ANSWER, MEASURED WITH THE REAL `claude` CLI (docs/mcp-oauth.md › The sign-in-again answer). A wrapper whose
 * sign-in can no longer be renewed must answer a call in a way that leaves the server RECONNECTABLE once the token is back, without
 * Claude opening an OAuth of its own against the wrapper:
 *
 *   - 401: Claude goes to its own OAuth (discovery on the wrapper's host, then a dynamic client registration) and reports the server
 *     as failed to register. Not usable: the wrapper is not an authorization server and a flipped server may not retry.
 *   - 503 with a JSON-RPC error (what the wrapper answers): a plain "failed to connect", and nothing but the MCP call itself is sent.
 *
 * The CLI runs in a SCRUBBED temp HOME; the server is the real `WrapperProxy` on loopback in front of a fake MCP server. Fake tokens
 * only. Skipped where the CLI is not installed.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mcpWrapperUrl } from '../../contract/index.ts';
import { credentialDigest } from '../../daemon/lib/wrapper/digest.ts';
import { WrapperProxy } from '../../daemon/lib/wrapper/proxy.ts';

const CREDENTIAL = 'k'.repeat(43);
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

/** A fake MCP server that accepts one bearer token. */
function mcpServer(token: string) {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      if (request.headers.get('authorization') !== `Bearer ${token}`) return new Response('no', { status: 401 });
      if (request.method !== 'POST') return new Response('no', { status: 405 });
      const message = (await request.json()) as { id?: number; method?: string; params?: { protocolVersion?: string } };
      if (message.method === 'initialize')
        return Response.json({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: message.params?.protocolVersion ?? '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'fake', version: '1' },
          },
        });
      return new Response(null, { status: 202 });
    },
  });
  cleanup.push(() => void server.stop(true));
  return `http://127.0.0.1:${server.port}/mcp`;
}

/** A listener that records every path it is asked for, and answers as `answer` says. */
function listener(answer: (request: Request) => Response | Promise<Response>) {
  const paths: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      paths.push(`${request.method} ${new URL(request.url).pathname.replace(CREDENTIAL, '<credential>')}`);
      return await answer(request);
    },
  });
  cleanup.push(() => void server.stop(true));
  return { port: server.port as number, paths };
}

/** `claude mcp list` with one http server at `url`, as a ferret's pane would run it. */
async function claudeList(url: string): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'fy-claude-signin-again-'));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, '.claude.json'),
    JSON.stringify({ hasCompletedOnboarding: true, mcpServers: { linear: { type: 'http', url } } }),
  );
  const proc = Bun.spawn({
    cmd: ['claude', 'mcp', 'list'],
    cwd: home,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      LANG: 'C.UTF-8',
      DISABLE_AUTOUPDATER: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return out;
}

const oauthPaths = (paths: readonly string[]): string[] =>
  paths.filter(path => path.includes('/.well-known/') || path.includes('/register') || path.includes('/authorize'));

describe.skipIf(Bun.which('claude') === null)(
  'Claude and the wrapper’s "sign in again" answer (needs the real claude CLI)',
  () => {
    test('a 503 is a plain failure: Claude opens no OAuth of its own, and the server connects once the token is back', async () => {
      const token = `fake-token-${crypto.randomUUID()}`;
      const proxy = new WrapperProxy({
        upstream: mcpServer(token),
        clock: { nowMs: () => Date.now(), after: () => () => undefined },
        ask: () => undefined,
        send: request => fetch(request),
      });
      proxy.grant(credentialDigest(CREDENTIAL));
      const front = listener(request => proxy.handle(request));
      const url = mcpWrapperUrl('127.0.0.1', front.port, CREDENTIAL);

      proxy.unavailable('Sign in to this server again in Ferretry.');
      const refused = await claudeList(url);
      expect(refused).toContain('Failed to connect');
      expect(refused).toContain('HTTP 503');
      expect(refused).not.toContain('Dynamic Client Registration');
      expect(oauthPaths(front.paths)).toEqual([]);

      // The sign-in finished: the daemon hands the wrapper a token, and the same address connects with no change to Claude's config.
      proxy.setToken(token);
      front.paths.length = 0;
      const back = await claudeList(url);
      expect(back).toContain('Connected');
      expect(back).not.toContain('Failed to connect');
      expect(oauthPaths(front.paths)).toEqual([]);
    }, 120_000);

    test('for the record, a 401 sends Claude to its own OAuth against the wrapper (why the answer is not a 401)', async () => {
      const front = listener(() => Response.json({ error: 'sign in again' }, { status: 401 }));
      const refused = await claudeList(mcpWrapperUrl('127.0.0.1', front.port, CREDENTIAL));
      expect(refused).toContain('Dynamic Client Registration');
      expect(oauthPaths(front.paths).length).toBeGreaterThan(0);
    }, 120_000);
  },
);

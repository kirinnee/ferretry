import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { type McpItem, McpWrapperAddressSchema, mcpOAuthSecretNames } from '../../contract/index.ts';
import { MCP_WRAPPER_URL, SpawnWrapperLauncher } from '../../daemon/adapters/wrapper-process.ts';
import { McpWrappers } from '../../daemon/lib/wrapper/directory.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';

/**
 * A REAL WRAPPER (the production `McpWrappers` over `SpawnWrapperLauncher`, a real child process) in front of a FAKE server on
 * loopback, with a fake sign-in whose tokens EXPIRE: what a harness integration test needs to prove "a token expires mid-session
 * and the next call still works" against a harness binary. The launch parts are the production `McpLaunchParts`, so the entry a
 * harness reads is exactly what a launch writes. Fake hosts, names and tokens only; a token is `fake-access-<n>-<uuid>`.
 */

interface Call {
  readonly method: string;
  readonly tool: string | undefined;
  /** The `Authorization` header the server saw. */
  readonly bearer: string | undefined;
  /** What the server answered. */
  readonly status: number;
}

/** A sign-in the test controls: each token lives `lifeMs`, and the server accepts only a token that has not expired. */
class FakeSignIn {
  readonly issued: string[] = [];
  readonly renewed: number[] = [];
  private readonly expiry = new Map<string, number>();
  private latest: string | undefined;

  constructor(private readonly lifeMs: number) {}

  mint(): string {
    const token = `fake-access-${String(this.issued.length + 1)}-${randomUUID()}`;
    this.issued.push(token);
    this.expiry.set(token, Date.now() + this.lifeMs);
    this.latest = token;
    return token;
  }

  accepts(bearer: string | undefined): boolean {
    if (bearer === undefined || !bearer.startsWith('Bearer ')) return false;
    const until = this.expiry.get(bearer.slice('Bearer '.length));
    return until !== undefined && Date.now() < until;
  }

  /** The store's view of the sign-in, as the daemon hands it to a wrapper. */
  readonly tokens = {
    renew: async (): Promise<void> => {
      this.renewed.push(Date.now());
      this.mint();
    },
    current: async (): Promise<{ readonly token: string; readonly expiresAt: number }> => {
      const token = this.latest ?? this.mint();
      return { token, expiresAt: this.expiry.get(token) as number };
    },
  };
}

/** A streamable-HTTP MCP server (JSON answers, no session) with one read-only `echo` tool, that accepts only a live token. */
function startFakeMcpServer(signIn: FakeSignIn) {
  const calls: Call[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const bearer = request.headers.get('authorization') ?? undefined;
      const text = await request.text();
      let message: { id?: number; method?: string; params?: { name?: string; protocolVersion?: string } } = {};
      try {
        message = JSON.parse(text) as typeof message;
      } catch {
        // A GET (the server-initiated stream) or an empty body.
      }
      const record = (status: number): void =>
        void calls.push({ method: message.method ?? request.method, tool: message.params?.name, bearer, status });
      if (!signIn.accepts(bearer)) {
        record(401);
        return new Response('sign in again', { status: 401, headers: { 'www-authenticate': 'Bearer' } });
      }
      if (request.method !== 'POST') {
        record(405);
        return new Response(null, { status: 405 });
      }
      record(200);
      const reply = (result: unknown): Response => Response.json({ jsonrpc: '2.0', id: message.id, result });
      switch (message.method) {
        case 'initialize':
          return reply({
            protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'fake-linear', version: '1' },
          });
        case 'tools/list':
          return reply({
            tools: [
              {
                name: 'echo',
                description: 'Echoes ok',
                inputSchema: { type: 'object', properties: {} },
                // A read-only tool is run by a harness that never asks for approval (Codex in `exec`).
                annotations: { readOnlyHint: true },
              },
            ],
          });
        case 'tools/call':
          return reply({ content: [{ type: 'text', text: 'echo-ok' }] });
        default:
          return new Response(null, { status: 202 });
      }
    },
  });
  return { url: `http://127.0.0.1:${String(server.port)}/mcp`, calls, stop: () => void server.stop(true) };
}

/** The kernel's spawn port over `Bun.spawn`, for the one thing a wrapper launcher asks of it: start a child and hold its pipes. */
const spawnPort = {
  start: (program: string, args: readonly string[]): ChildHandle => {
    const child = Bun.spawn([program, ...args], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: {} });
    return {
      pid: child.pid,
      stdout: child.stdout,
      stderr: child.stderr,
      write: chunk => {
        child.stdin.write(chunk);
        void child.stdin.flush();
      },
      kill: signal => void child.kill(signal as NodeJS.Signals | undefined),
      exited: child.exited,
      pipes: [],
      closePipes: () => undefined,
    };
  },
} as unknown as SpawnPort;

const realClock = {
  nowMs: () => Date.now(),
  after: (delayMs: number, fn: () => void) => {
    const timer = setTimeout(fn, delayMs);
    return () => clearTimeout(timer);
  },
};

export interface WrappedLaunch {
  readonly parts: readonly LaunchPart[];
  readonly signIn: FakeSignIn;
  readonly upstream: ReturnType<typeof startFakeMcpServer>;
  /** The name of the server in the launch, and the secret name that holds its token. */
  readonly server: string;
  readonly access: SecretName;
  /** Every address the wrapper gave out: nothing else is one. */
  dispose(): void;
}

/** Launches a ferret of `harness` with the signed-in server `linear` the way production does, through a real wrapper. */
export async function launchWrapped(options: {
  readonly harness: string;
  readonly format: 'json' | 'toml' | undefined;
  readonly acp?: boolean;
  readonly lifeMs: number;
}): Promise<WrappedLaunch> {
  const signIn = new FakeSignIn(options.lifeMs);
  const upstream = startFakeMcpServer(signIn);
  const names = mcpOAuthSecretNames('linear', upstream.url);
  const wrappers = new McpWrappers({
    launcher: new SpawnWrapperLauncher(spawnPort, {
      program: process.execPath,
      args: [fileURLToPath(MCP_WRAPPER_URL)],
    }),
    clock: realClock,
    address: () => McpWrapperAddressSchema.parse({}),
    credential: () => randomBytes(32).toString('base64url'),
    tokens: () => signIn.tokens,
  });
  const items = new Map<string, McpItem>([['linear', { url: upstream.url, auth: 'oauth', everywhere: true }]]);
  const launch = new McpLaunchParts({
    client: 'fy',
    items: () => items,
    held: async () => new Set([names.access]),
    renewal: { refreshForLaunch: async () => {} },
    mcpFormat: () => options.format,
    mcpAcp: () => options.acp === true,
    layered: async () => new Set(items.keys()),
    wrappers: { endpoint: async request => await wrappers.endpoint(request) },
  });
  const parts = await launch.parts({
    ferret: ferretId('f1'),
    runtime: 'rt',
    name: 'one',
    role: 'lead',
    harness: options.harness,
    folder: '/work/app',
    home: '/homes/f1',
    instructions: [],
  } as unknown as Omit<LaunchSpec, 'parts'>);
  return {
    parts,
    signIn,
    upstream,
    server: 'linear',
    access: names.access,
    dispose: () => {
      wrappers.stopAll();
      upstream.stop();
    },
  };
}

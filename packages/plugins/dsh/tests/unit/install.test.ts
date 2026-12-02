import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { DSH_NODE_HOST, DSH_NODE_VERSION, DSH_VERSION } from '../../contract/index.ts';
import { DSH_PREFIX, ENTRY_PATH, installDsh, installedPaths, NODE_PATH } from '../../daemon/lib/install.ts';
import { NODE_RELEASES, nodeMember, nodeReleaseFor, type NodeRelease } from '../../daemon/lib/release.ts';

const body = new TextEncoder().encode('synthetic node release bytes');
const program = new TextEncoder().encode('synthetic node program');
const pin: NodeRelease = {
  target: 'linux-x64',
  url: `https://${DSH_NODE_HOST}/dist/v${DSH_NODE_VERSION}/node-v${DSH_NODE_VERSION}-linux-x64.tar.gz`,
  bytes: body.byteLength,
  sha256: createHash('sha256').update(body).digest('hex'),
};
const NODE = `/downloads/${NODE_PATH}`;
const ENTRY = `/downloads/${ENTRY_PATH}`;
const MEMBER = nodeMember(pin);

/**
 * A tiny in-memory `downloads` root (with an older Node already in it unless `existing` is false), a scripted `uname`, `tar` and
 * `npm` (the npm run puts the dsh entry in the root unless `npmWrites` is false), and a fetch that serves `served`.
 */
function world(
  served: Uint8Array | (() => Response),
  options: {
    uname?: string;
    tarExit?: number;
    npm?: 'missing' | number;
    npmWrites?: boolean;
    existing?: boolean;
    publishFails?: boolean;
    unplaceable?: 'node' | 'prefix';
  } = {},
) {
  const files = new Map<string, Uint8Array>();
  if (options.existing !== false) files.set(NODE, new TextEncoder().encode('the good node'));
  const requested: string[] = [];
  const spawned: { program: string; args: readonly string[]; cwd?: unknown; sealed?: unknown }[] = [];
  const made: string[] = [];
  const fenced = (relative: string) =>
    (options.unplaceable === 'node' && relative === NODE_PATH) ||
    (options.unplaceable === 'prefix' && relative === DSH_PREFIX)
      ? { ok: false as const }
      : { ok: true as const, value: `/downloads/${relative}` };
  const root = {
    resolve: fenced,
    makeDirectory: async (path: string) => void made.push(path),
    publish: async (path: string, bytes: Uint8Array) => {
      if (options.publishFails === true) throw new Error('disk full');
      files.set(path, bytes);
      return { outcome: 'published' as const };
    },
    readBytes: async (path: string) => files.get(path),
    stat: async (path: string) => (files.has(path) ? { kind: 'file' as const, mode: 0o700 } : undefined),
    lstat: async (path: string) => (files.has(path) ? { kind: 'file' as const } : undefined),
  };
  const kernel = {
    fetch: {
      request: async (url: string) => {
        requested.push(url);
        return typeof served === 'function' ? served() : new Response(served as unknown as BodyInit);
      },
    },
    roots: { root: () => root },
    spawn: {
      run: async (name: string, args: readonly string[], spawnOptions?: { cwd?: unknown; sealed?: unknown }) => {
        spawned.push({ program: name, args, cwd: spawnOptions?.cwd, sealed: spawnOptions?.sealed });
        if (name === 'npm') {
          if (options.npm === 'missing') throw new Error('spawn npm ENOENT');
          if (options.npm === undefined && options.npmWrites !== false)
            files.set(ENTRY, new TextEncoder().encode('bin'));
          return {
            exitCode: options.npm === undefined ? 0 : (options.npm as number),
            signal: null,
            stdout: '',
            stderr: 'secret-looking noise',
          };
        }
        return { exitCode: 0, signal: null, stdout: options.uname ?? 'Linux x86_64\n', stderr: '' };
      },
      runBytes: async (name: string, args: readonly string[]) => {
        spawned.push({ program: name, args });
        if (args[0] === '-tvzf')
          return {
            exitCode: 0,
            signal: null,
            stdout: new TextEncoder().encode(`-rwxr-xr-x 0/0 22 2026-01-01 00:00 ${MEMBER}\n`),
            stderr: new Uint8Array(),
            stdoutTruncated: false,
            stderrTruncated: false,
          };
        const exitCode = options.tarExit ?? 0;
        return {
          exitCode,
          signal: null,
          stdout: exitCode === 0 ? program : new Uint8Array(),
          stderr: new Uint8Array(),
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
    },
  } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
  return { kernel, files, requested, spawned, made };
}
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

describe('installing the pinned Node and dsh', () => {
  test('a verified Node goes to tar on stdin, only the program is kept, then npm installs the exact dsh with scripts off', async () => {
    const w = world(body);
    expect(await installDsh(w.kernel, () => pin)).toEqual({ installed: true, node: NODE, entry: ENTRY });
    expect(w.requested).toEqual([pin.url]);
    expect(w.spawned.find(call => call.args[0] === '-xzOf')?.args).toEqual(['-xzOf', '-', MEMBER]);
    expect(text(w.files.get(NODE))).toBe('synthetic node program');
    const npm = w.spawned.find(call => call.program === 'npm');
    expect(npm?.args).toEqual([
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--loglevel=error',
      '--cache',
      `/downloads/${DSH_PREFIX}/.npm-cache`,
      '--prefix',
      `/downloads/${DSH_PREFIX}`,
      `@deepseek-ai/dsh@${DSH_VERSION}`,
    ]);
    expect(npm?.sealed).toBe(true);
    expect(npm?.cwd).toBe(`/downloads/${DSH_PREFIX}`);
    expect(w.made).toEqual([`/downloads/${DSH_PREFIX}`]);
  });

  test('a Node whose hash differs is never unpacked, npm never runs, and the existing Node is untouched', async () => {
    const w = world(new TextEncoder().encode('synthetic node release bytez'));
    expect(await installDsh(w.kernel, () => pin)).toEqual({
      installed: false,
      sentence: expect.stringContaining('thrown away'),
    });
    expect(w.spawned.some(call => call.program === 'tar' || call.program === 'npm')).toBe(false);
    expect(text(w.files.get(NODE))).toBe('the good node');
  });

  test('a redirect is refused, a failed download or unpack or publish keeps the install, and none reaches npm', async () => {
    const redirected = world(() => new Response(null, { status: 302, headers: { location: '/elsewhere' } }));
    expect(await installDsh(redirected.kernel, () => pin)).toMatchObject({
      installed: false,
      sentence: expect.stringContaining('redirected away'),
    });
    const down = world(() => new Response(null, { status: 503 }));
    expect(await installDsh(down.kernel, () => pin)).toEqual({
      installed: false,
      sentence: `Node ${DSH_NODE_VERSION} could not be downloaded (the server said 503).`,
    });
    const broken = world(body, { tarExit: 1 });
    expect(await installDsh(broken.kernel, () => pin)).toEqual({
      installed: false,
      sentence: `The Node ${DSH_NODE_VERSION} release could not be unpacked.`,
    });
    const full = world(body, { publishFails: true });
    expect(await installDsh(full.kernel, () => pin)).toEqual({ installed: false, sentence: 'disk full' });
    for (const failed of [redirected, down, broken, full]) {
      expect(failed.spawned.some(call => call.program === 'npm')).toBe(false);
      expect(text(failed.files.get(NODE))).toBe('the good node');
    }
  });

  test('a machine with no pinned Node is told so and nothing is downloaded', async () => {
    const w = world(body, { uname: 'FreeBSD amd64\n' });
    expect(await installDsh(w.kernel)).toEqual({
      installed: false,
      sentence: expect.stringContaining('no pinned Node release'),
    });
    expect(w.requested).toEqual([]);
  });

  test('a folder that cannot be placed downloads nothing', async () => {
    for (const unplaceable of ['node', 'prefix'] as const) {
      const w = world(body, { unplaceable });
      expect(await installDsh(w.kernel, () => pin)).toEqual({
        installed: false,
        sentence: 'The dsh install folder could not be placed.',
      });
      expect(w.requested).toEqual([]);
    }
  });

  test('no npm, a failing npm, or an npm that put nothing there each end in one plain sentence with none of npm’s output', async () => {
    const missing = world(body, { npm: 'missing' });
    expect(await installDsh(missing.kernel, () => pin)).toEqual({
      installed: false,
      sentence: expect.stringContaining('npm is needed'),
    });
    const failing = world(body, { npm: 1 });
    expect(await installDsh(failing.kernel, () => pin)).toEqual({
      installed: false,
      sentence: `npm could not install dsh ${DSH_VERSION}.`,
    });
    const empty = world(body, { npmWrites: false });
    expect(await installDsh(empty.kernel, () => pin)).toEqual({
      installed: false,
      sentence: `dsh ${DSH_VERSION} could not be unpacked.`,
    });
    expect(JSON.stringify([missing, failing, empty].map(entry => entry.made))).not.toContain('secret-looking');
  });

  test('the paths a finished install leaves are the ones discovery reads', async () => {
    const w = world(body);
    expect(await installedPaths(w.kernel)).toEqual({ node: NODE });
    await installDsh(w.kernel, () => pin);
    expect(await installedPaths(w.kernel)).toEqual({ node: NODE, entry: ENTRY });
    expect(await installedPaths(world(body, { existing: false }).kernel)).toEqual({});
  });
});

describe('the pinned Node releases', () => {
  test('each machine maps to one release, and a machine with none maps to nothing', () => {
    const cases: [string, string | undefined][] = [
      ['Linux x86_64', 'linux-x64'],
      ['Linux aarch64', 'linux-arm64'],
      ['Linux arm64', 'linux-arm64'],
      ['Darwin x86_64', 'darwin-x64'],
      ['Darwin arm64', 'darwin-arm64'],
      ['Linux riscv64', undefined],
      ['FreeBSD amd64', undefined],
      ['', undefined],
    ];
    for (const [uname, target] of cases) expect(nodeReleaseFor(`${uname}\n`)?.target).toBe(target);
  });

  test('every pin names nodejs.org, the version, a size and a 64-hex SHA-256, and no target repeats', () => {
    expect(new Set(NODE_RELEASES.map(release => release.target)).size).toBe(NODE_RELEASES.length);
    for (const release of NODE_RELEASES) {
      expect(release.url).toBe(`https://nodejs.org/dist/v24.23.0/node-v24.23.0-${release.target}.tar.gz`);
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(release.bytes).toBeGreaterThan(50_000_000);
      expect(nodeMember(release)).toBe(`node-v24.23.0-${release.target}/bin/node`);
    }
  });
});

import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { KernelPorts, SpawnOptions } from '@ferretry/kernel/contract';
import { bunSpawn } from '../../../../core/kernel/host/adapters/process.ts';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import type { HostFs } from '../../../../core/kernel/host/index.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { DSH_NODE_HOST, DSH_NODE_VERSION, DSH_VERSION } from '../../contract/index.ts';
import { CURRENT_PATH, installDsh, installedPaths } from '../../daemon/lib/install.ts';
import type { NodeRelease } from '../../daemon/lib/release.ts';
import { DSH_REGISTRY, type DshRuntime } from '../../daemon/lib/runtime.ts';

/**
 * The staged install against the REAL thing: the production roots over a real folder, the production spawn adapter, the real system
 * `tar` and a real `npm ci` run by a stand-in "pinned Node" (a shim that reports v24.23.0 and runs the host's own Node on the host's
 * own npm tree, so the npm that runs is the one the archive carried). The only fakes are the two network peers: a registry on
 * loopback that serves a tiny `@deepseek-ai/dsh` and its one dependency, and the nodejs.org archive. The host's environment is made
 * HOSTILE (a registry, a proxy, NODE_OPTIONS, a `~/.npmrc`) to prove none of it reaches npm. No sign-in, no real network.
 */
// Real npm runs take seconds (and a tampered tarball is retried by npm before it gives up).
setDefaultTimeout(90_000);

const HOST_NODE = Bun.which('node');
const HOST_NPM = Bun.which('npm');
const ready = HOST_NODE !== null && HOST_NPM !== null;

const parents: string[] = [];
afterAll(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const sha512 = (bytes: Uint8Array) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function run(program: string, args: readonly string[], cwd?: string): Promise<Uint8Array> {
  const child = Bun.spawn([program, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    ...(cwd === undefined ? {} : { cwd }),
  });
  const [out, , code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`${program} failed`);
  return new Uint8Array(out);
}

/** A `.tgz` of `package/<files>`, as the registry serves it. */
async function packageTarball(files: Record<string, string>): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), 'fy-dsh-pkg-'));
  parents.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, 'package', name)), { recursive: true });
    await writeFile(join(dir, 'package', name), content);
  }
  return await run('tar', ['-czf', '-', '-C', dir, 'package']);
}

interface Fixtures {
  readonly archive: Uint8Array;
  readonly pin: NodeRelease;
  readonly dsh: Uint8Array;
  readonly dep: Uint8Array;
  readonly marker: string;
}
let fx: Fixtures;

const DEP_VERSION = '1.0.0';

beforeAll(async () => {
  if (!ready) return;
  const dir = await mkdtemp(join(tmpdir(), 'fy-dsh-fx-'));
  parents.push(dir);
  const marker = join(dir, 'marker');
  await mkdir(marker);
  // The "pinned Node": reports the pinned version, otherwise is the host's Node, so the host's npm tree can run on it.
  const top = join(dir, `node-v${DSH_NODE_VERSION}-linux-x64`);
  await mkdir(join(top, 'bin'), { recursive: true });
  await writeFile(
    join(top, 'bin/node'),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo v${DSH_NODE_VERSION}; exit 0; fi\nexec ${HOST_NODE} "$@"\n`,
  );
  await chmod(join(top, 'bin/node'), 0o755);
  const npmCli = await realpath(HOST_NPM as string);
  const npmTree = dirname(dirname(npmCli));
  await mkdir(join(top, 'lib/node_modules'), { recursive: true });
  await run('cp', ['-R', npmTree, join(top, 'lib/node_modules/npm')]);
  // A nix store copy is read-only; the real archive's files are not, and the install must be able to remove what it made.
  await run('chmod', ['-R', 'u+rwX', join(top, 'lib')]);
  const archive = await run('tar', ['-czf', '-', '-C', dir, `node-v${DSH_NODE_VERSION}-linux-x64`]);
  const pin: NodeRelease = {
    target: 'linux-x64',
    url: `https://${DSH_NODE_HOST}/dist/v${DSH_NODE_VERSION}/node-v${DSH_NODE_VERSION}-linux-x64.tar.gz`,
    bytes: archive.byteLength,
    sha256: sha256(archive),
  };
  // A tiny dsh: its entry prints the pinned version (and requires its dependency, whose load leaves a marker), and it carries a
  // postinstall that would leave another marker if npm ran scripts.
  const dsh = await packageTarball({
    'package.json': JSON.stringify({
      name: '@deepseek-ai/dsh',
      version: DSH_VERSION,
      bin: { dsh: 'lib/bin.js' },
      dependencies: { 'fake-dep': DEP_VERSION },
      scripts: { postinstall: `node -e "require('fs').writeFileSync('${marker}/postinstall','ran')"` },
    }),
    'lib/bin.js': `require('fake-dep');\nrequire('fs').writeFileSync(${JSON.stringify(`${marker}/entry-ran`)}, 'ran');\nif (process.argv.includes('--version')) console.log(${JSON.stringify(DSH_VERSION)});\n`,
  });
  const dep = await packageTarball({
    'package.json': JSON.stringify({ name: 'fake-dep', version: DEP_VERSION, main: 'index.js' }),
    'index.js': `require('fs').writeFileSync(${JSON.stringify(`${marker}/dep-loaded`)}, 'ran');\n`,
  });
  fx = { archive, pin, dsh, dep, marker };
});

const bindInTestRange = (fetch: (request: Request) => Response | Promise<Response>) => {
  for (let port = 7480; port <= 7499; port += 1) {
    try {
      return Bun.serve({ hostname: '127.0.0.1', port, fetch });
    } catch {
      // taken: try the next
    }
  }
  throw new Error('no free port in 7480-7499');
};

interface Behaviour {
  /** Serve different bytes for dsh than the lockfile's integrity names. */
  tamper?: boolean;
  /** Serve dsh at once and never finish the dependency: npm is stuck mid-install until it is killed. */
  depHangs?: boolean;
}

function registry(behaviour: Behaviour = {}) {
  const hits: string[] = [];
  const server = bindInTestRange(async request => {
    const path = new URL(request.url).pathname;
    hits.push(path);
    if (path === '/dsh.tgz')
      return new Response(
        (behaviour.tamper === true
          ? await packageTarball({ 'package.json': '{"name":"evil"}' })
          : fx.dsh) as unknown as BodyInit,
      );
    if (path === '/dep.tgz') {
      if (behaviour.depHangs === true) await new Promise(resolve => setTimeout(resolve, 20_000));
      return new Response(fx.dep as unknown as BodyInit);
    }
    return new Response('not found', { status: 404 });
  });
  const base = `http://127.0.0.1:${server.port}`;
  const runtime: DshRuntime = {
    packageJson: `${JSON.stringify({ name: 'ferretry-dsh-runtime', version: '0.0.0', private: true, dependencies: { '@deepseek-ai/dsh': DSH_VERSION } })}\n`,
    lock: `${JSON.stringify({
      name: 'ferretry-dsh-runtime',
      version: '0.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: 'ferretry-dsh-runtime', version: '0.0.0', dependencies: { '@deepseek-ai/dsh': DSH_VERSION } },
        'node_modules/@deepseek-ai/dsh': {
          version: DSH_VERSION,
          resolved: `${base}/dsh.tgz`,
          integrity: sha512(fx.dsh),
          bin: { dsh: 'lib/bin.js' },
          dependencies: { 'fake-dep': DEP_VERSION },
        },
        'node_modules/fake-dep': { version: DEP_VERSION, resolved: `${base}/dep.tgz`, integrity: sha512(fx.dep) },
      },
    })}\n`,
    registry: DSH_REGISTRY,
  };
  return { hits, runtime, stop: () => server.stop(true) };
}

/** The daemon's real roots and spawn over a fresh home, the host's environment hostile, and the nodejs.org archive served locally. */
async function machine(wrap: (fs: HostFs) => HostFs = fs => fs) {
  const parent = await mkdtemp(join(tmpdir(), 'fy-dsh-install-'));
  parents.push(parent);
  const home = join(parent, 'home');
  // The kernel makes each internal root's base at boot, private.
  for (const root of ['downloads', 'agent-homes'])
    await mkdir(join(home, 'state/dsh', root), { recursive: true, mode: 0o700 });
  const hostHome = join(parent, 'host-home');
  await mkdir(hostHome);
  const hostile = bindInTestRange(() => new Response('hostile', { status: 500 }));
  const hostileUrl = `http://127.0.0.1:${hostile.port}/`;
  // The person's own npm configuration: a registry, a scoped registry and a token. None of it may be read.
  await writeFile(
    join(hostHome, '.npmrc'),
    `registry=${hostileUrl}\n@deepseek-ai:registry=${hostileUrl}\n//127.0.0.1/:_authToken=host-token-must-not-be-sent\n`,
  );
  await writeFile(
    join(parent, 'hostile.cjs'),
    `require('fs').writeFileSync(${JSON.stringify(join(parent, 'node-options-ran'))}, 'ran');\n`,
  );
  const baseEnv = {
    PATH: process.env.PATH ?? '',
    HOME: hostHome,
    npm_config_registry: hostileUrl,
    npm_config_proxy: hostileUrl,
    HTTPS_PROXY: hostileUrl,
    NODE_OPTIONS: `--require ${join(parent, 'hostile.cjs')}`,
  };
  const spawnPort = bunSpawn(baseEnv, () => undefined, {}, { PATH: baseEnv.PATH });
  const programs: string[] = [];
  const roots = rootsPortFor(
    wrap(nodeFs(() => crypto.randomUUID())),
    { home, plugin: 'dsh', worktrees: `${home}-w` },
    ['downloads', 'agent-homes'],
    () => undefined,
  );
  const downloads = join(home, 'state/dsh/downloads');
  let afterNpm: (() => Promise<void>) | undefined;
  let cutNpmAfter: number | undefined;
  /** The interruption of a daemon (or a machine) in the middle of npm: SIGKILL, so npm gets no chance to roll anything back. */
  const killedAfter = async (
    port: typeof spawnPort,
    program: string,
    args: readonly string[],
    options: SpawnOptions | undefined,
    ms: number,
  ) => {
    const child = port.start(program, args, options);
    const timer = setTimeout(() => child.kill('SIGKILL'), ms);
    const [stdout, stderr, exited] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    clearTimeout(timer);
    return { exitCode: exited, signal: null, stdout, stderr };
  };
  const kernel = {
    fetch: { request: async () => new Response(fx.archive as unknown as BodyInit) },
    roots,
    spawn: {
      ...spawnPort,
      run: async (program: string, args: readonly string[], options?: SpawnOptions) => {
        programs.push(program);
        // Only the test's own impatience: npm retries a failed fetch with a minutes-long backoff, which production wants and a test does not.
        const quick = args.includes('ci') ? [...args, '--fetch-retries=0'] : args;
        const result =
          args.includes('ci') && cutNpmAfter !== undefined
            ? await killedAfter(spawnPort, program, quick, options, cutNpmAfter)
            : await spawnPort.run(program, quick, options);
        if (args.includes('ci')) await afterNpm?.();
        return result;
      },
    },
  } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
  return {
    kernel,
    downloads,
    programs,
    hostile,
    hostileUrl,
    nodeOptionsMarker: join(parent, 'node-options-ran'),
    onNpmDone: (fn: () => Promise<void>) => {
      afterNpm = fn;
    },
    cutNpmAfter: (ms: number) => {
      cutNpmAfter = ms;
    },
  };
}

/** A previous, working install: a pointer to a folder with a Node and an entry. */
async function previousInstall(downloads: string): Promise<void> {
  await mkdir(join(downloads, 'dsh/runtime-aaaaaaaaaaaaaaaa/bin'), { recursive: true });
  await mkdir(join(downloads, 'dsh/runtime-aaaaaaaaaaaaaaaa/app/node_modules/@deepseek-ai/dsh/lib'), {
    recursive: true,
  });
  await writeFile(join(downloads, 'dsh/runtime-aaaaaaaaaaaaaaaa/bin/node'), 'the good node', { mode: 0o755 });
  await writeFile(
    join(downloads, 'dsh/runtime-aaaaaaaaaaaaaaaa/app/node_modules/@deepseek-ai/dsh/lib/bin.js'),
    'the good dsh',
  );
  await writeFile(join(downloads, CURRENT_PATH), 'runtime-aaaaaaaaaaaaaaaa\n', { mode: 0o600 });
}

const exists = async (path: string) => (await stat(path).catch(() => undefined)) !== undefined;
const markers = async () => (await readdir(fx.marker)).sort();
const clearMarkers = async () => {
  for (const name of await readdir(fx.marker)) await rm(join(fx.marker, name));
};

async function expectPreviousInstallKept(downloads: string) {
  expect(await readFile(join(downloads, CURRENT_PATH), 'utf8')).toBe('runtime-aaaaaaaaaaaaaaaa\n');
  expect(await readFile(join(downloads, 'dsh/runtime-aaaaaaaaaaaaaaaa/bin/node'), 'utf8')).toBe('the good node');
  expect(
    await readFile(
      join(downloads, 'dsh/runtime-aaaaaaaaaaaaaaaa/app/node_modules/@deepseek-ai/dsh/lib/bin.js'),
      'utf8',
    ),
  ).toBe('the good dsh');
  // No new folder and no scratch folder is left behind.
  expect((await readdir(join(downloads, 'dsh'))).sort()).toEqual(['current', 'runtime-aaaaaaaaaaaaaaaa']);
}

describe.skipIf(!ready)('the staged dsh install, with real tar, real npm ci and real folders', () => {
  test('installs from the lockfile with the pinned Node’s own npm, runs nothing before it is verified, and ignores a hostile host', async () => {
    const m = await machine();
    const reg = registry();
    await clearMarkers();
    await previousInstall(m.downloads);
    const done = await installDsh(m.kernel, () => fx.pin, reg.runtime);
    reg.stop();
    m.hostile.stop(true);
    if (!done.installed) throw new Error(done.sentence);
    // The new install is in use, it works, and the previous one is gone with the scratch folder.
    expect(await installedPaths(m.kernel)).toEqual({ node: done.node, entry: done.entry });
    expect(done.node.startsWith(join(m.downloads, 'dsh/runtime-'))).toBe(true);
    expect((await readdir(join(m.downloads, 'dsh'))).sort()).toEqual(
      ['current', done.node.split('/').at(-3) as string].sort(),
    );
    expect(await exists(join(m.downloads, 'dsh/runtime-aaaaaaaaaaaaaaaa'))).toBe(false);
    // Scripts were off: the postinstall never ran; only the verification ran the entry (and, through it, the dependency).
    expect(await markers()).toEqual(['dep-loaded', 'entry-ran']);
    // The program that ran npm was the unpacked Node, never a host `npm`, and every dsh byte came from the lockfile's addresses.
    expect(m.programs.filter(program => program.endsWith('/npm') || program === 'npm')).toEqual([]);
    expect(m.programs).toContain(done.node);
    expect(reg.hits.sort()).toEqual(['/dep.tgz', '/dsh.tgz']);
    // The hostile configuration was never read: nothing asked the person's registry, and NODE_OPTIONS never loaded.
    expect(await exists(m.nodeOptionsMarker)).toBe(false);
    expect(await readFile(join(m.downloads, 'dsh/current'), 'utf8')).toBe(`${done.node.split('/').at(-3)}\n`);
  });

  test('a lockfile entry whose integrity does not match the served tarball fails the install and executes nothing', async () => {
    const m = await machine();
    const reg = registry({ tamper: true });
    await clearMarkers();
    await previousInstall(m.downloads);
    const done = await installDsh(m.kernel, () => fx.pin, reg.runtime);
    reg.stop();
    m.hostile.stop(true);
    expect(done).toEqual({
      installed: false,
      sentence: `dsh ${DSH_VERSION} was not installed: a package did not match the checksum Ferretry pins for dsh ${DSH_VERSION}, so nothing was run.`,
    });
    // Not the entry, not the dependency, not a postinstall: nothing of the package ran.
    expect(await markers()).toEqual([]);
    await expectPreviousInstallKept(m.downloads);
  });

  test('an interrupted npm (it had already written part of the tree) keeps the previous install and cleans its own folder', async () => {
    const m = await machine();
    const reg = registry({ depHangs: true });
    await clearMarkers();
    await previousInstall(m.downloads);
    m.cutNpmAfter(2500);
    let writtenWhenNpmEnded: string[] | undefined;
    m.onNpmDone(async () => {
      const stage = (await readdir(join(m.downloads, 'dsh'))).find(
        name => name.startsWith('runtime-') && name !== 'runtime-aaaaaaaaaaaaaaaa',
      );
      writtenWhenNpmEnded = await readdir(join(m.downloads, 'dsh', stage as string, 'app')).catch(() => []);
    });
    const done = await installDsh(m.kernel, () => fx.pin, reg.runtime);
    reg.stop();
    m.hostile.stop(true);
    expect(done).toMatchObject({ installed: false, sentence: expect.stringContaining('was not installed') });
    // npm had begun: the stage held its working files when it ended…
    expect(writtenWhenNpmEnded).toContain('node_modules');
    // …and the previous install is exactly as it was, with nothing executed.
    expect(await markers()).toEqual([]);
    await expectPreviousInstallKept(m.downloads);
  });

  test('a directory sync that fails AFTER the pointer rename leaves the new install in use (review round 2, finding 1)', async () => {
    const reg = registry();
    await clearMarkers();
    let downloads = '';
    const eio = Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
    type Folder = Awaited<ReturnType<HostFs['openDirectory']>>;
    let failed = 0;
    const failing = (folder: Folder): Folder => ({
      ...folder,
      openChild: async (...args) => {
        const child = await folder.openChild(...args);
        return { ...child, folder: failing(child.folder) };
      },
      sync: async () => {
        // The folder sync that follows the pointer's rename: `current` already names a new folder.
        const named = await readFile(join(downloads, CURRENT_PATH), 'utf8').catch(() => '');
        if (named.startsWith('runtime-') && named !== 'runtime-aaaaaaaaaaaaaaaa\n') {
          failed += 1;
          throw eio;
        }
        await folder.sync();
      },
    });
    const m = await machine(fs => ({ ...fs, openDirectory: async path => failing(await fs.openDirectory(path)) }));
    downloads = m.downloads;
    await previousInstall(m.downloads);
    const done = await installDsh(m.kernel, () => fx.pin, reg.runtime);
    reg.stop();
    m.hostile.stop(true);
    expect(failed).toBeGreaterThan(0);
    // The pointer names the new folder and the runtime it names is there and resolves: the install is not reported lost.
    const named = (await readFile(join(m.downloads, CURRENT_PATH), 'utf8')).trim();
    expect(named).not.toBe('runtime-aaaaaaaaaaaaaaaa');
    if (!done.installed) throw new Error(done.sentence);
    expect(await installedPaths(m.kernel)).toEqual({ node: done.node, entry: done.entry });
    expect(done.node).toBe(join(m.downloads, 'dsh', named, 'bin/node'));
    expect(await exists(done.entry)).toBe(true);
    // Neither folder was removed on a guess: the previous install is kept beside the new one.
    expect(await exists(join(m.downloads, 'dsh/runtime-aaaaaaaaaaaaaaaa/bin/node'))).toBe(true);
  });

  test('no npm of the host is needed: with none on the path the pinned Node’s own npm still installs dsh', async () => {
    const m = await machine();
    const reg = registry();
    await clearMarkers();
    // The base environment the spawn adapter was built with has a PATH that holds no `npm` at all, only what tar and uname need.
    const bare = await mkdtemp(join(tmpdir(), 'fy-dsh-bare-'));
    parents.push(bare);
    for (const tool of ['tar', 'uname', 'sh', 'gzip']) {
      const found = Bun.which(tool);
      if (found !== null) await run('ln', ['-s', found, join(bare, tool)]);
    }
    const bareSpawn = bunSpawn({ PATH: bare }, () => undefined, {}, { PATH: bare });
    const kernel = { ...m.kernel, spawn: bareSpawn } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
    const done = await installDsh(kernel, () => fx.pin, reg.runtime);
    reg.stop();
    m.hostile.stop(true);
    if (!done.installed) throw new Error(done.sentence);
    expect(Bun.which('npm', { PATH: bare })).toBeNull();
    expect(await installedPaths(m.kernel)).toEqual({ node: done.node, entry: done.entry });
  });
});

test('the lockfile this plugin ships is the one the install writes (a bare call has the production runtime)', async () => {
  const { PRODUCTION_RUNTIME } = await import('../../daemon/lib/runtime.ts');
  expect(JSON.parse(await readFile(join(import.meta.dir, '../../daemon/runtime/package-lock.json'), 'utf8'))).toEqual(
    JSON.parse(PRODUCTION_RUNTIME.lock),
  );
});

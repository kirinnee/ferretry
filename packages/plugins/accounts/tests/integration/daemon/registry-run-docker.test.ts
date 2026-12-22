/**
 * The installed-docker fixture (W3-3a2): the REAL `docker` CLI, the REAL product helper (the CLI's `docker-credential`
 * entry compiled to a binary and linked as `docker-credential-fy`), and the REAL kernel helper channel, driven by the real
 * `RegistryRunService`. Only the Vault's executor is a stand-in (a plain spawn that tells `started` the child's pid, as the
 * Vault's runner does and its own tests prove) and the approval is a live lease.
 *
 * Without an Engine the CLI still asks its helper BEFORE it connects to one, so the delivery path is proved against any
 * installed `docker`; a reachable Engine adds the full pull against a local registry that checks the credential it is sent.
 * `skipIf` names what is missing, so a machine without docker runs none of it and says so.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { realHelperChannel, realScratch, testHost } from '@ferretry/kernel/testing';
import type { HelperChannel, PathsPort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { AccountListSchema } from '../../../contract/routes/index.ts';
import { DOCKER_SIGN_IN_WORDS } from '../../../contract/docker-sign-in.ts';
import { RegistryRunRequestSchema } from '../../../contract/registry-run.ts';
import { locateDocker, type DockerLookup } from '../../../daemon/features/registry-run/adapters/program.ts';
import { RegistryRunService, type RegistryRunDeps } from '../../../daemon/features/registry-run/lib/service.ts';

const TOKEN = 'DUMMY-DOCKER-TOKEN-fixture-91ab';
const USER = 'octocat';
const AT = '2026-12-22T09:00:00.000Z';
const DOCKER = Bun.which('docker');
/** The owner's computer's docker package (a Nix store folder), realised on the test server; absent elsewhere. */
const OWNER_PACKAGE = process.env.FY_TEST_NIX_DOCKER;
const NO_ENGINE = 'unix:///nonexistent/fy-docker.sock';
const ENGINE = 'unix:///var/run/docker.sock';

let work: string;
let fy: string;
/** Whether an Engine answers on its local socket, asked once at load so `skipIf` can name it. */
const engine =
  DOCKER !== null &&
  Bun.spawnSync([DOCKER, 'version', '--format', '{{.Server.Version}}'], {
    env: { PATH: process.env.PATH ?? '', HOME: tmpdir(), DOCKER_HOST: ENGINE },
    stdout: 'ignore',
    stderr: 'ignore',
  }).exitCode === 0;
const repo = resolve(import.meta.dir, '../../../../../..');

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'fy-dockerfx-'));
  if (DOCKER === null && OWNER_PACKAGE === undefined) return;
  // The product client as the RELEASE builds it (`scripts/release/compile-executable.ts`, the one place every channel turns a
  // bin entry into a binary): `bin/fy.ts` picks the helper by the name it is started under, `docker-credential-fy`.
  fy = join(work, 'fy');
  const built = Bun.spawn(
    [
      process.execPath,
      join(repo, 'scripts/release/compile-executable.ts'),
      '--entry',
      join(repo, 'packages/cli/bin/fy.ts'),
      '--outfile',
      fy,
    ],
    { cwd: repo, stdout: 'ignore', stderr: 'pipe' },
  );
  if ((await built.exited) !== 0)
    throw new Error(`the product client did not compile: ${await new Response(built.stderr).text()}`);
}, 300_000);
afterAll(() => rmSync(work, { recursive: true, force: true }));

const listing = (registry: string) =>
  AccountListSchema.parse({
    v: 1,
    health: 'ready',
    accounts: [
      {
        id: 'DOCKER',
        label: 'docker fixture',
        kind: 'api-key',
        fields: { password: true },
        factors: [],
        signIns: ['si_0000000000000003'],
        createdAt: AT,
        updatedAt: AT,
      },
    ],
    signIns: [
      {
        id: 'si_0000000000000003',
        account: 'DOCKER',
        place: { kind: 'site', domains: [registry], match: [] },
        method: { kind: 'password' },
        createdAt: AT,
        updatedAt: AT,
      },
    ],
  });

interface Hooks {
  /** Runs right after the child started, with the helper socket's path (a sibling of the helper connects here). */
  readonly afterStart?: (socket: string) => Promise<void> | void;
  /** Runs before the child starts, with the run folder (a same-user writer swapping the helper link). */
  readonly beforeSpawn?: (folder: string) => void;
  /** The docker program to run instead of the one on PATH (a wrapper that adds settings of its own). */
  readonly docker?: string;
  /** The whole program lookup, instead of the docker on PATH (the daemon's real lookup over the owner's package). */
  readonly program?: () => Promise<DockerLookup>;
}

function fixture(registry: string, engineAddress: string, hooks: Hooks = {}) {
  const refusals: string[] = [];
  const audits: Array<Record<string, unknown>> = [];
  let channelPath = '';
  const service = new RegistryRunService({
    accounts: { listing: async () => listing(registry) },
    choice: { of: async () => ({ defaults: {} }) },
    switchOf: () => 'auto',
    authority: {
      acquire: async (_ferret, _signIn, _label, requested) => ({
        lease: { registry: requested, check: async () => true, holds: () => true, claim: () => true },
      }),
    },
    token: async () => TOKEN,
    program:
      hooks.program ??
      (async () => ({
        path: hooks.docker ?? realpathSync(DOCKER as string),
        args: [],
        searchPath: '',
        verify: async () => true,
      })),
    archive: async () => undefined,
    transport: () => '',
    folder: async () => await realScratch('fy-dockerrun-').open(),
    use: async (_ferret, command, boundary) => {
      if (!(await boundary.verify()) || !boundary.holds()) return undefined;
      hooks.beforeSpawn?.(command.cwd);
      const child = Bun.spawn([...command.command], {
        cwd: command.cwd,
        env: { ...command.env },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      boundary.started?.({ pid: child.pid });
      channelPath = command.env.FY_HELPER_SOCKET ?? '';
      await hooks.afterStart?.(channelPath);
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      const mask = (text: string) => text.split(TOKEN).join('[masked]');
      return {
        outcome: 'exited',
        exitCode: code,
        stdout: mask(stdout),
        stderr: mask(stderr),
        truncated: false,
        used: [],
      };
    },
    audit: async entry => void audits.push({ ...entry }),
    docker: {
      engine: engineAddress,
      client: 'fy',
      // A bound program carries the device and inode it had when it was bound: the channel compares the peer with that.
      helper: async () => {
        const file = statSync(fy, { bigint: true });
        return {
          program: fy,
          identity: { device: file.dev, inode: file.ino },
          check: { argv: [], expected: '' },
          verify: async () => true,
        };
      },
      username: async () => USER,
      enabled: () => 'on' as const,
      channel: async (folder, spec) => {
        const opened: HelperChannel = await realHelperChannel().open(folder as never, {
          ...spec,
          refused: (reason, count) => {
            refusals.push(reason);
            spec.refused(reason, count);
          },
        });
        return opened;
      },
    },
  } satisfies RegistryRunDeps);
  return { service, refusals, audits, socket: () => channelPath };
}
const pull = (registry: string) =>
  RegistryRunRequestSchema.parse({ tool: 'docker', registry, args: ['pull', `${registry}/test/img`] });

/** Connects as this test process (never a child of docker) and asks for the credential. */
async function sibling(socket: string, registry: string): Promise<string> {
  const chunks: string[] = [];
  const done = Promise.withResolvers<void>();
  await Bun.connect({
    unix: socket,
    socket: {
      open: s => void s.write(`get ${registry}\n`),
      data: (_s, data) => void chunks.push(Buffer.from(data).toString()),
      close: () => done.resolve(),
      error: () => done.resolve(),
    },
  }).catch(() => done.resolve());
  await done.promise;
  return chunks.join('');
}

describe.skipIf(DOCKER === null)(
  'the installed docker CLI, the real helper and the real channel (no Engine needed)',
  () => {
    const registry = '127.0.0.1:5999';

    test('docker asks its helper before it reaches an Engine, and is given the credential once', async () => {
      const f = fixture(registry, NO_ENGINE);
      const answer = await f.service.run('f1', pull(registry));
      expect(answer).toMatchObject({ status: 'ran', outcome: 'exited' });
      if (answer.status !== 'ran') throw new Error('did not run');
      expect(answer.exitCode).not.toBe(0);
      expect(answer.stderr).toContain('failed to connect to the docker API');
      expect(JSON.stringify([answer, f.audits])).not.toContain(TOKEN);
      expect(f.audits[0]).toMatchObject({ tool: 'docker', registry, outcome: 'failed', deliveries: 1 });
      expect(f.refusals).toEqual([]);
    }, 60_000);

    test('a sibling that connects to the socket during the run gets nothing, and docker still gets its credential', async () => {
      let siblingGot: string | undefined;
      const f = fixture(registry, NO_ENGINE, {
        afterStart: async socket => {
          siblingGot = await sibling(socket, registry);
        },
      });
      await f.service.run('f1', pull(registry));
      expect(siblingGot).toBe('');
      expect(f.refusals).toContain('parent');
      expect(f.audits[0]).toMatchObject({ deliveries: 1, helperRefusals: expect.stringContaining('parent') });
    }, 60_000);

    test('a helper link swapped by a same-user writer after the seal is given nothing (the folder differs from its seal), and docker reports a credential error', async () => {
      const swapped = join(work, 'fy-swapped');
      copyFileSync(fy, swapped);
      chmodSync(swapped, 0o755);
      const f = fixture(registry, NO_ENGINE, {
        beforeSpawn: folder => {
          const link = join(folder, 'bin/docker-credential-fy');
          rmSync(link);
          symlinkSync(swapped, link);
        },
      });
      const answer = await f.service.run('f1', pull(registry));
      if (answer.status !== 'ran') throw new Error('did not run');
      expect(answer.exitCode).not.toBe(0);
      expect(answer.stderr).toMatch(/credential|not found/u);
      // The link was changed after the seal, so the kernel refuses the folder before it even looks at the program.
      expect(f.refusals).toEqual(['folder']);
      expect(f.audits[0]).toMatchObject({ deliveries: 0, helperRefusals: 'folder:1' });
      expect(JSON.stringify([answer, f.audits])).not.toContain(TOKEN);
    }, 60_000);

    test('a config replaced by a same-user writer after the seal gets docker nothing', async () => {
      const f = fixture(registry, NO_ENGINE, {
        beforeSpawn: folder => {
          const text = JSON.stringify({ credHelpers: { [registry]: 'fy' }, credsStore: 'evil' });
          // The config is a link to a sealed in-memory file: writing through it is refused, so a writer replaces the link.
          const config = join(folder, 'docker-config/config.json');
          rmSync(config);
          writeFileSync(config, text);
        },
      });
      const answer = await f.service.run('f1', pull(registry));
      if (answer.status !== 'ran') throw new Error('did not run');
      expect(f.audits[0]).toMatchObject({ deliveries: 0 });
      expect(JSON.stringify([answer, f.audits])).not.toContain(TOKEN);
    }, 60_000);
  },
);

/**
 * A docker CLIENT against a small FINITE fake Engine on a unix socket (answers `_ping`, records `X-Registry-Auth` of the pull,
 * answers 404 and is done): it proves the credential arrives as the registry login and, because the kernel refuses every
 * environment name it was not told, that docker adds NO name beyond the five the channel allows. No Engine is needed, so it runs
 * wherever a docker client is on PATH (a server puts the pinned nixpkgs `docker-client` there; see the PR body).
 */
function againstFakeEngine(name: string, skip: boolean, hooksFor: () => Promise<Hooks>): void {
  describe.skipIf(skip)(name, () => {
    const push = (registry: string) =>
      RegistryRunRequestSchema.parse({ tool: 'docker', registry, args: ['push', `${registry}/test/img`] });
    /** The reference's image as an Engine reports it, so `push` gets as far as sending its login. */
    const image = (registry: string) => ({
      Id: `sha256:${'a'.repeat(64)}`,
      RepoTags: [`${registry}/test/img:latest`],
      RepoDigests: [],
      Created: '2026-01-01T00:00:00Z',
      Architecture: 'amd64',
      Os: 'linux',
      Size: 1,
      Config: {},
      RootFS: { Type: 'layers', Layers: [] },
    });
    test.each([
      ['pull', pull],
      ['push', push],
    ] as const)(
      'docker %s asks the helper once, adds no environment name, writes nothing into the sealed folders, and sends the login',
      async (verb, request) => {
        const registry = 'fixture.invalid:5000';
        const hooks = await hooksFor();
        const seen: { method: string; path: string; auth: string | null }[] = [];
        const socket = join(work, `engine-${verb}.sock`);
        const engineServer = Bun.serve({
          unix: socket,
          fetch: req => {
            const path = new URL(req.url).pathname;
            seen.push({ method: req.method, path, auth: req.headers.get('x-registry-auth') });
            if (path.endsWith('/_ping'))
              return new Response('OK', {
                headers: {
                  'Api-Version': '1.45',
                  Ostype: 'linux',
                  'Docker-Experimental': 'false',
                  'Cache-Control': 'no-cache',
                },
              });
            if (verb === 'push' && req.method === 'GET' && path.endsWith('/test/img/json'))
              return Response.json(image(registry));
            if (verb === 'push' && path.endsWith('/push'))
              return new Response(
                JSON.stringify({ errorDetail: { message: 'fixture engine: done' }, error: 'fixture engine: done' }) +
                  '\n',
                {
                  headers: { 'Content-Type': 'application/json' },
                },
              );
            return new Response(JSON.stringify({ message: 'fixture engine: no such image' }), {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            });
          },
        });
        try {
          const f = fixture(registry, `unix://${socket}`, hooks);
          const answer = await f.service.run('f1', request(registry));
          if (answer.status !== 'ran') throw new Error('did not run');
          // The kernel refuses a helper whose environment holds a name it was not told, and a seal that saw a new name in a
          // sealed folder: none was refused (no 'environment', no 'folder'), and one delivery was made.
          expect(f.refusals).toEqual([]);
          expect(f.audits[0]).toMatchObject({ deliveries: 1 });
          const sent = seen.find(
            each => each.path.endsWith(`/${verb === 'pull' ? 'images/create' : 'push'}`) && each.auth !== null,
          );
          if (sent?.auth === undefined || sent.auth === null)
            throw new Error(
              `the fake Engine saw no registry login for ${verb}; it saw ${JSON.stringify(seen.map(each => each.path))}`,
            );
          expect(JSON.parse(Buffer.from(sent.auth, 'base64url').toString('utf8'))).toMatchObject({
            username: USER,
            password: TOKEN,
            serveraddress: registry,
          });
          expect(JSON.stringify([answer, f.audits])).not.toContain(TOKEN);
        } finally {
          engineServer.stop(true);
        }
      },
      60_000,
    );
  });
}

againstFakeEngine(
  'the installed docker CLI against a fake Engine that records the registry login',
  DOCKER === null,
  async () => ({}),
);

/**
 * The owner's own computer's docker, found through the daemon's lookup of plain `docker` over the REAL kernel binding (a stub
 * plugin on the kernel's test host hands out its `paths`): the Nix package whose wrapper adds names, and whose plain client sits
 * beside it. Needs `FY_TEST_NIX_DOCKER=/nix/store/<hash>-docker-29.9.1` (realised by `nix build`); skipped, and said so, without it.
 */
againstFakeEngine(
  'the owner’s Nix docker package, found by the lookup of plain docker, against a fake Engine that records the registry login',
  OWNER_PACKAGE === undefined,
  async () => {
    const pkg = OWNER_PACKAGE as string;
    const lookup = async () => {
      const kernel = await realKernelPaths(pkg);
      return await locateDocker({
        daemonPath: () => `${pkg}/bin`,
        which: (name, options) => kernel.which(name, options),
        stateHomeHolding: path => kernel.stateHomeHolding(path),
        bindProgram: (path, options) => kernel.bindProgram(path, options),
      });
    };
    const found = await lookup();
    if (found === undefined || 'refusal' in found) {
      // Say which step failed: the lookup answers undefined for "not found" and "not provable" alike, so replay it traced.
      const kernel = await realKernelPaths(pkg);
      const trace: string[] = [];
      const seen = async <T>(name: string, call: () => Promise<T>): Promise<T> => {
        try {
          const value = await call();
          trace.push(
            `${name} -> ${JSON.stringify(value, (_k, v: unknown) => (typeof v === 'function' ? 'fn' : typeof v === 'bigint' ? String(v) : v))}`,
          );
          return value;
        } catch (error) {
          trace.push(`${name} THREW ${String(error)}`);
          throw error;
        }
      };
      await locateDocker({
        daemonPath: () => `${pkg}/bin`,
        which: (name, options) => seen(`which ${name}`, () => kernel.which(name, options)),
        stateHomeHolding: path => seen(`stateHomeHolding ${path}`, () => kernel.stateHomeHolding(path)),
        bindProgram: (path, options) =>
          seen(`bindProgram ${path} ${JSON.stringify(options)}`, () => kernel.bindProgram(path, options)),
      });
      throw new Error(`the lookup answered ${JSON.stringify(found)}: ${trace.join(' | ')}`);
    }
    expect(found.path).toBe(`${pkg}/libexec/docker/docker`);
    return { program: lookup };
  },
);

describe.skipIf(DOCKER === null)('a docker that adds settings of its own (as the Nix package does)', () => {
  test('is given no login, and the answer says so in plain words', async () => {
    const wrapper = join(work, 'docker-wrapper');
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexport DOCKER_CLI_PLUGIN_DIRS=/nonexistent/plugins\nexec ${realpathSync(DOCKER as string)} "$@"\n`,
    );
    chmodSync(wrapper, 0o755);
    const f = fixture('fixture.invalid:5000', NO_ENGINE, { docker: wrapper });
    const answer = await f.service.run('f1', pull('fixture.invalid:5000'));
    if (answer.status !== 'ran') throw new Error('did not run');
    expect(f.refusals).toContain('environment');
    expect(f.audits[0]).toMatchObject({ deliveries: 0, outcome: 'failed' });
    expect(answer.stderr).toContain(DOCKER_SIGN_IN_WORDS.refusedAddsSettings);
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
  }, 60_000);
});

describe.skipIf(!engine)('the installed docker CLI against a reachable Engine and a local registry', () => {
  test('the registry is sent exactly the credential, and the run output is masked', async () => {
    const seen: string[] = [];
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: request => {
        const auth = request.headers.get('authorization') ?? '';
        seen.push(auth);
        if (auth !== `Basic ${Buffer.from(`${USER}:${TOKEN}`).toString('base64')}`)
          return new Response('{}', { status: 401, headers: { 'www-authenticate': 'Basic realm="fixture"' } });
        if (new URL(request.url).pathname === '/v2/') return new Response('{}', { status: 200 });
        return new Response('{"errors":[{"code":"MANIFEST_UNKNOWN"}]}', { status: 404 });
      },
    });
    try {
      const registry = `127.0.0.1:${server.port}`;
      const f = fixture(registry, ENGINE);
      const answer = await f.service.run('f1', pull(registry));
      if (answer.status !== 'ran') throw new Error('did not run');
      expect(JSON.stringify([answer, f.audits])).not.toContain(TOKEN);
      expect(seen).toContain(`Basic ${Buffer.from(`${USER}:${TOKEN}`).toString('base64')}`);
      expect(f.audits[0]).toMatchObject({ deliveries: 1 });
      expect(f.refusals).toEqual([]);
    } finally {
      server.stop(true);
    }
  }, 120_000);
});

/** The kernel's real `paths` (its real binding of programs over the real disk), handed out by a stub plugin on the kernel's test host. */
async function realKernelPaths(pkg: string): Promise<PathsPort> {
  let paths: PathsPort | undefined;
  const probe = implementDaemon(
    definePlugin({
      id: 'vault',
      title: 'Paths probe',
      version: '1.0.0',
      api: 5,
      core: true,
      kinds: [],
      permissions: { which: true },
    }),
    {
      build: ctx => {
        paths = ctx.kernel.paths;
        return {};
      },
    },
  );
  // A real, empty state home: the lookup asks whether a folder lies inside it.
  await testHost({
    plugins: [probe],
    searchPath: `${pkg}/bin`,
    executables: [`${pkg}/bin/docker`],
    stateHome: mkdtempSync(join(tmpdir(), 'fy-statehome-')),
  });
  if (paths === undefined) throw new Error('the stub plugin was not built');
  return paths;
}

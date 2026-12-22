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
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { realHelperChannel } from '@ferretry/kernel/testing';
import type { HelperChannel } from '@ferretry/kernel/contract';
import { AccountListSchema } from '../../../contract/routes/index.ts';
import { RegistryRunRequestSchema } from '../../../contract/registry-run.ts';
import {
  RegistryRunService,
  type RegistryRunDeps,
  type RunFolder,
} from '../../../daemon/features/registry-run/lib/service.ts';

const TOKEN = 'DUMMY-DOCKER-TOKEN-fixture-91ab';
const USER = 'octocat';
const AT = '2026-12-22T09:00:00.000Z';
const DOCKER = Bun.which('docker');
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
  if (DOCKER === null) return;
  // The product client as a binary: the helper entry is chosen by the name it is started under, so a compiled entry that
  // calls it is what `docker-credential-fy` runs.
  const entry = join(work, 'entry.ts');
  writeFileSync(
    entry,
    `import { execute } from ${JSON.stringify(join(repo, 'packages/cli/bin/docker-credential.ts'))};\nprocess.exitCode = await execute(process.argv);\n`,
  );
  fy = join(work, 'fy');
  const built = Bun.spawn([process.execPath, 'build', '--compile', entry, '--outfile', fy], {
    stdout: 'ignore',
    stderr: 'pipe',
  });
  if ((await built.exited) !== 0)
    throw new Error(`the helper did not compile: ${await new Response(built.stderr).text()}`);
}, 120_000);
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

/** A real folder with the scratch folder's shape, so the channel's socket lands in a private place. */
function runFolder(): RunFolder {
  const path = mkdtempSync(join(tmpdir(), 'fy-dockerrun-'));
  chmodSync(path, 0o700);
  return {
    path,
    makeDirectory: async (rel, mode) => void mkdirSync(join(path, rel), { recursive: true, mode: mode ?? 0o700 }),
    writeFile: async (rel, data, mode) => void writeFileSync(join(path, rel), data, { mode: mode ?? 0o600 }),
    symlink: async (rel, target) => void symlinkSync(target, join(path, rel)),
    readFile: async rel => new Uint8Array(readFileSync(join(path, rel))),
    close: async () => void rmSync(path, { recursive: true, force: true }),
  };
}

interface Hooks {
  /** Runs right after the child started, with the helper socket's path (a sibling of the helper connects here). */
  readonly afterStart?: (socket: string) => Promise<void> | void;
  /** Runs before the child starts, with the run folder (a same-user writer swapping the helper link). */
  readonly beforeSpawn?: (folder: string) => void;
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
    program: async () => ({ path: realpathSync(DOCKER as string), args: [], searchPath: '', verify: async () => true }),
    archive: async () => undefined,
    transport: () => '',
    folder: async () => runFolder(),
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
      helper: async () => ({ program: fy, check: { argv: [], expected: '' }, verify: async () => true }),
      username: async () => USER,
      enabled: () => 'on' as const,
      channel: async (folder, spec) => {
        const opened: HelperChannel = await realHelperChannel().open(folder as never, {
          ...spec,
          refused: reason => {
            refusals.push(reason);
            spec.refused?.(reason);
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

    test('a helper link swapped for another file by a same-user writer is given nothing, and docker reports a credential error', async () => {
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
      expect(f.refusals).toEqual(['executable']);
      expect(f.audits[0]).toMatchObject({ deliveries: 0, helperRefusals: 'executable' });
      expect(JSON.stringify([answer, f.audits])).not.toContain(TOKEN);
    }, 60_000);

    test('a config rewritten by a same-user writer after the daemon wrote it gets docker nothing', async () => {
      const f = fixture(registry, NO_ENGINE, {
        beforeSpawn: folder => {
          const text = JSON.stringify({ credHelpers: { [registry]: 'fy' }, credsStore: 'evil' });
          writeFileSync(join(folder, 'docker-config/config.json'), text);
        },
      });
      const answer = await f.service.run('f1', pull(registry));
      if (answer.status !== 'ran') throw new Error('did not run');
      expect(f.audits[0]).toMatchObject({ deliveries: 0 });
      expect(JSON.stringify([answer, f.audits])).not.toContain(TOKEN);
    }, 60_000);
  },
);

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

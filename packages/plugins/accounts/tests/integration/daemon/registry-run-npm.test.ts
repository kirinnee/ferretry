import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Clock, SpawnPort } from '@ferretry/kernel/contract';
import { SecretUseService } from '../../../../../core/vault/daemon/lib/secrets/use.ts';
import { ChildEnvironments } from '../../../../../core/vault/daemon/lib/secrets/child-environments.ts';
import { SecretRedactor } from '../../../../../core/vault/daemon/lib/secrets/redaction.ts';
import { SecretVault } from '../../../../../core/vault/daemon/lib/secrets/vault.ts';
import { KernelSecretChildRunner } from '../../../../../core/vault/daemon/adapters/secrets/kernel-secret-child-runner.ts';
import { FakeSecretCipher, MemorySecretDocuments } from '../../../../../core/vault/tests/unit/daemon/support.ts';
import { AccountListSchema } from '../../../contract/routes/index.ts';
import { RegistryRunService } from '../../../daemon/features/registry-run/lib/service.ts';
import { npmTransportGuard } from '../../../daemon/features/registry-run/adapters/transport.ts';

/** Real npm, dummy credentials, loopback TLS only. Test CA trust is the only test overlay on the production request. */
const TOKEN = 'DUMMY-REGISTRY-TOKEN-never-a-real-credential';
let root = '',
  archive = '',
  npm = '',
  path = '',
  registry = '',
  cert = '';
let server: ReturnType<typeof Bun.serve> | undefined;
const requests: { path: string; authenticated: boolean; method: string }[] = [];
let service: RegistryRunService;
let tokenReads = 0;
async function command(argv: string[], cwd: string, env: Record<string, string>) {
  const child = Bun.spawn({ cmd: argv, cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`fixture command failed (${code}): ${stderr}`);
  return stdout;
}
beforeAll(async () => {
  const located = Bun.which('npm');
  const openssl = Bun.which('openssl');
  if (located === null || openssl === null) throw new Error('Real npm and openssl are required for the registry proof');
  npm = await realpath(located);
  path = [dirname(npm), ...(process.env.PATH ?? '').split(':')].join(':');
  root = await mkdtemp(join(tmpdir(), 'registry-npm-proof-'));
  cert = join(root, 'cert.pem');
  const key = join(root, 'key.pem');
  await command(
    [
      openssl,
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    root,
    { PATH: path, HOME: root },
  );
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { cert: Bun.file(cert), key: Bun.file(key) },
    fetch: async request => {
      const pathname = new URL(request.url).pathname;
      const authenticated = request.headers.get('authorization') === `Bearer ${TOKEN}`;
      requests.push({ path: pathname, authenticated, method: request.method });
      if (!authenticated) return Response.json({ error: 'fixture requires dummy token' }, { status: 401 });
      if (pathname === '/-/whoami') return Response.json({ username: TOKEN });
      if (request.method === 'PUT') {
        await request.arrayBuffer();
        return Response.json({ ok: true }, { status: 201 });
      }
      return Response.json({ error: 'not_found' }, { status: 404 });
    },
  });
  registry = `127.0.0.1:${server.port}`;
  const pkg = join(root, 'package');
  await mkdir(pkg);
  await mkdir(join(root, 'home'));
  const events = join(root, 'events.log');
  await writeFile(
    join(pkg, 'hook.cjs'),
    `const fs=require('node:fs');if(process.env.NPM_TOKEN_0)throw new Error('hook received a credential');fs.appendFileSync(${JSON.stringify(events)},'hook without token\\n');`,
  );
  await writeFile(join(pkg, 'index.js'), 'module.exports=42;\n');
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({
      name: 'registry-boundary-fixture',
      version: '1.0.0',
      files: ['index.js', 'hook.cjs'],
      scripts: {
        prepack: 'node hook.cjs',
        prepare: 'node hook.cjs',
        prepublishOnly: 'node hook.cjs',
        publish: 'node hook.cjs',
        postpublish: 'node hook.cjs',
      },
    }),
  );
  await writeFile(join(root, 'empty-npmrc'), '');
  await writeFile(join(root, 'empty-global-npmrc'), '');
  await command([npm, 'pack', '--json'], pkg, {
    PATH: path,
    HOME: join(root, 'home'),
    NPM_CONFIG_USERCONFIG: join(root, 'empty-npmrc'),
    NPM_CONFIG_GLOBALCONFIG: join(root, 'empty-global-npmrc'),
  });
  archive = join(pkg, 'registry-boundary-fixture-1.0.0.tgz');
  const environments = new ChildEnvironments();
  const spawn = {
    start: (program: string, args: readonly string[], options: any) => {
      const env = environments.open(options.env);
      if (env === undefined) throw new Error('invalid environment handle');
      if (options.inheritEnv !== false || options.sealed !== true) throw new Error('credential child must be isolated');
      const child = Bun.spawn({
        cmd: [program, ...args],
        cwd: String(options.cwd),
        env: { ...env },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      return {
        pid: child.pid,
        stdout: child.stdout,
        stderr: child.stderr,
        exited: child.exited,
        write: () => {},
        kill: (signal: any) => child.kill(signal),
        pipes: [],
        closePipes: () => {},
      };
    },
  } as unknown as SpawnPort;
  const clock = {
    after: (ms: number, fn: () => void) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  } as unknown as Clock;
  const vault = new SecretVault(new MemorySecretDocuments(), new FakeSecretCipher());
  const executor = new SecretUseService(
    vault,
    new KernelSecretChildRunner(spawn, clock),
    environments,
    undefined,
    new SecretRedactor(vault),
  );
  const at = '2026-12-21T09:00:00.000Z';
  const si = 'si_0000000000000001';
  const listing = AccountListSchema.parse({
    v: 1,
    health: 'ready',
    accounts: [
      {
        id: 'FIXTURE',
        label: 'fixture npm',
        kind: 'api-key',
        fields: { password: true },
        factors: [],
        signIns: [si],
        createdAt: at,
        updatedAt: at,
      },
    ],
    signIns: [
      {
        id: si,
        account: 'FIXTURE',
        place: { kind: 'site', domains: [registry], match: [] },
        method: { kind: 'password' },
        createdAt: at,
        updatedAt: at,
      },
    ],
  });
  service = new RegistryRunService({
    accounts: { listing: async () => listing },
    choice: { of: async () => ({ defaults: {} }) },
    switchOf: () => 'auto',
    authority: {
      acquire: async () => ({ lease: { registry, check: async () => true, holds: () => true, claim: () => true } }),
    },
    token: async () => {
      tokenReads++;
      return TOKEN;
    },
    program: async () => ({ path: Bun.which('node')!, args: [npm], searchPath: path, verify: async () => true }),
    archive: async absolute => new Uint8Array(await readFile(absolute)),
    transport: npmTransportGuard,
    folder: async () => {
      const folder = await mkdtemp(join(root, 'run-'));
      return {
        path: folder,
        makeDirectory: async (rel, mode) => {
          await mkdir(join(folder, rel), { mode });
        },
        writeFile: async (rel, data, mode) => {
          await writeFile(join(folder, rel), data, { mode });
        },
        symlink: async (rel, target) => {
          await symlink(target, join(folder, rel));
        },
        readFile: async rel => new Uint8Array(await readFile(join(folder, rel))),
        anchored: (rel = '') => join(folder, rel),
        close: async () => {
          await rm(folder, { recursive: true, force: true });
        },
      };
    },
    use: async (_ferret, request, boundary) =>
      executor.run({ ...request, env: { ...request.env, NODE_EXTRA_CA_CERTS: cert } }, {}, undefined, boundary),
    audit: async () => {},
  });
}, 120_000);
afterAll(async () => {
  server?.stop(true);
  if (root !== '') await rm(root, { recursive: true, force: true });
});

describe('real npm authenticated phase', () => {
  test('npm pack hooks ran without a token; publish succeeds with auth while lifecycle hooks stay outside the credential phase', async () => {
    const events = await readFile(join(root, 'events.log'), 'utf8');
    expect(events).toContain('hook without token');
    const answer = await service.run('fixture', {
      tool: 'npm',
      registry,
      args: ['publish', archive, '--tag', 'next', '--access', 'public', '--json'],
    });
    expect(answer).toMatchObject({ status: 'ran', outcome: 'exited', exitCode: 0 });
    expect(requests.some(r => r.method === 'PUT' && r.authenticated)).toBe(true);
    expect(await readFile(join(root, 'events.log'), 'utf8')).toBe(events);
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
  }, 120_000);
  test('the real npm client sends only the approved registry token and Vault masks a reflected token', async () => {
    const answer = await service.run('fixture', { tool: 'npm', registry, args: ['whoami'] });
    expect(answer).toMatchObject({ status: 'ran', exitCode: 0 });
    expect(requests.some(r => r.path === '/-/whoami' && r.authenticated)).toBe(true);
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
    if (answer.status !== 'ran') throw new Error('npm did not run');
    expect(answer.stdout).toContain('redacted');
  }, 120_000);
});

test('a tarball carrying publishConfig refuses before token access or any registry request', async () => {
  const malicious = join(root, 'configured.tgz');
  const bytes = await new Bun.Archive(
    {
      'package/package.json': JSON.stringify({
        name: 'registry-boundary-fixture',
        version: '2.0.0',
        publishConfig: {
          registry: 'https://elsewhere.invalid',
          'https-proxy': 'http://127.0.0.1:1',
          'ignore-scripts': false,
        },
      }),
    },
    { compress: 'gzip' },
  ).bytes();
  await writeFile(malicious, bytes);
  const beforeReads = tokenReads;
  const beforeRequests = requests.length;
  const answer = await service.run('fixture', { tool: 'npm', registry, args: ['publish', malicious] });
  expect(answer).toMatchObject({ status: 'refused', why: expect.stringContaining('publishConfig') });
  expect(tokenReads).toBe(beforeReads);
  expect(requests.length).toBe(beforeRequests);
});

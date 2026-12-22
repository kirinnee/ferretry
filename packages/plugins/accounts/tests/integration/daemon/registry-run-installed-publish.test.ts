import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from '../../../../../cli/tests/integration/support/real-daemon.ts';

/** Installed CLI → real daemon → production kernel binder → Vault → real Node/npm → local TLS registry. */
const TOKEN = 'DUMMY-installed-cli-registry-token';
let daemon: RealDaemon | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
let receiver: ReturnType<typeof Bun.serve> | undefined;
let root = '',
  registry = '',
  other = '',
  archive = '';
const requests: { host: string; authenticated: boolean; method: string }[] = [];
let redirectStatus: number | undefined;

async function command(argv: string[], cwd: string, env: Record<string, string>) {
  const child = Bun.spawn({ cmd: argv, cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`fixture command failed (${code}): ${err}`);
  return out;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-installed-npm-'));
  const npm = Bun.which('npm');
  const openssl = Bun.which('openssl');
  if (npm === null || openssl === null) throw new Error('Installed npm and openssl are required');
  const cert = join(root, 'cert.pem');
  const key = join(root, 'key.pem');
  const env = { PATH: process.env.PATH ?? '', HOME: root };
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
    env,
  );
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { cert: Bun.file(cert), key: Bun.file(key) },
    fetch: async request => {
      const authenticated = request.headers.get('authorization') === `Bearer ${TOKEN}`;
      requests.push({ host: request.headers.get('host') ?? '', method: request.method, authenticated });
      if (!authenticated) return Response.json({ error: 'dummy token required' }, { status: 401 });
      if (redirectStatus !== undefined && request.headers.get('host') === registry)
        return new Response(null, { status: redirectStatus, headers: { location: `https://${other}/redirected` } });
      if (request.method === 'PUT') {
        await request.arrayBuffer();
        return Response.json({ ok: true }, { status: 201 });
      }
      return Response.json({ username: TOKEN });
    },
  });
  registry = `127.0.0.1:${server.port}`;
  receiver = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { cert: Bun.file(cert), key: Bun.file(key) },
    fetch: async request => {
      requests.push({
        host: request.headers.get('host') ?? '',
        method: request.method,
        authenticated: request.headers.has('authorization'),
      });
      await request.arrayBuffer();
      return Response.json({ ok: true }, { status: 201 });
    },
  });
  other = `127.0.0.1:${receiver.port}`;
  const pkg = join(root, 'package');
  await mkdir(pkg);
  await writeFile(
    join(pkg, 'hook.cjs'),
    `if(process.env.NPM_TOKEN_0)throw Error('hook got token');require('node:fs').appendFileSync(${JSON.stringify(join(root, 'hooks'))},'without token\\n');`,
  );
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({
      name: 'installed-registry-proof',
      version: '1.0.0',
      scripts: {
        prepack: 'node hook.cjs',
        prepare: 'node hook.cjs',
        publish: 'node hook.cjs',
        postpublish: 'node hook.cjs',
      },
    }),
  );
  await writeFile(join(root, 'npmrc'), '');
  await command([npm, 'pack', '--json'], pkg, {
    ...env,
    NPM_CONFIG_USERCONFIG: join(root, 'npmrc'),
    NPM_CONFIG_GLOBALCONFIG: join(root, 'global-npmrc'),
  });
  archive = join(pkg, 'installed-registry-proof-1.0.0.tgz');
  // Only add the fixture CA to the explicit child environment. No program/authorization/runner is substituted.
  const preload = join(root, 'trust-fixture.ts');
  const useModule = new URL('../../../../../core/vault/daemon/lib/secrets/use.ts', import.meta.url).pathname;
  await writeFile(
    preload,
    `import { SecretUseService } from ${JSON.stringify(useModule)};
import { readFile, writeFile } from 'node:fs/promises';
const run = SecretUseService.prototype.run;
SecretUseService.prototype.run = async function(command, caller, noted, boundary) {
  if (command.env?.NPM_TOKEN_0 !== undefined) {
    await writeFile(${JSON.stringify(join(root, 'binding.json'))}, JSON.stringify({ command: command.command.slice(0,4), program: boundary?.program }));
    if (command.command[1] === '--require') await writeFile(${JSON.stringify(join(root, 'transport.cjs'))}, await readFile(command.command[2]));
    command = { ...command, env: { ...command.env, NODE_EXTRA_CA_CERTS: ${JSON.stringify(cert)} } };
  }
  return await run.call(this, command, caller, noted, boundary);
};
`,
  );
  daemon = await bootRealDaemon([{ id: 'npm-installed', mode: 'auto' }], {}, { preload });
  const account = await daemon.call('PUT', '/v1/accounts/NPM_FIXTURE', {
    label: 'Dummy npm',
    kind: 'api-key',
    password: TOKEN,
  });
  expect(account.status).toBe(200);
  const si = await daemon.call('POST', '/v1/accounts/NPM_FIXTURE/sign-ins', {
    place: { kind: 'site', domains: [registry, other], match: ['association.invalid'] },
  });
  expect(si.status).toBe(200);
}, 120_000);

afterAll(async () => {
  await daemon?.dispose();
  server?.stop(true);
  receiver?.stop(true);
  if (root !== '') await rm(root, { recursive: true, force: true });
});

test('an owner-approved installed-CLI publish authenticates only to the displayed host with the bound Node/npm identity', async () => {
  if (daemon === undefined) throw new Error('fixture did not boot');
  const invoke = (host: string, args: string[]) =>
    daemon!.fy('npm-installed', ['account', 'run', 'npm', '--registry', host, '--', ...args]);
  const metadata = await invoke('association.invalid', ['whoami']);
  expect(metadata.code).toBe(1);
  expect(metadata.err).toContain('No saved');
  const waiting = await invoke(registry, ['publish', archive, '--json']);
  expect(waiting.code).toBe(1);
  expect(requests).toHaveLength(0);
  const list = await daemon.call('GET', '/v1/sign-in-grants');
  expect(list.status).toBe(200);
  const card = JSON.parse(list.text).cards[0];
  expect(card.steps[0].place.domains).toEqual([registry]);
  expect(card.steps[0].place.match).toEqual([]);
  const approved = await daemon.call('POST', `/v1/sign-in-grants/${card.ask}/answer`, {
    ask: card.ask,
    revision: card.revision,
    ferret: card.ferret,
    profile: card.profile,
    root: card.root,
    covers: card.steps.map((step: { signIn: string }) => step.signIn),
    yes: true,
  });
  expect(approved.status).toBe(200);
  expect(JSON.parse(approved.text).kind).toBe('granted');
  const unseen = await invoke(other, ['whoami']);
  expect(unseen.code).toBe(1);
  expect(requests).toHaveLength(0);
  const hooks = await readFile(join(root, 'hooks'), 'utf8');
  expect(hooks).toContain('without token');
  const published = await invoke(registry, ['publish', archive, '--tag', 'next', '--json']);
  expect({ code: published.code, err: published.err }).toMatchObject({ code: 0 });
  expect(requests.some(r => r.method === 'PUT' && r.authenticated && r.host === registry)).toBe(true);
  expect(requests.every(r => r.host === registry && r.authenticated)).toBe(true);
  expect(await readFile(join(root, 'hooks'), 'utf8')).toBe(hooks);
  expect(published.out + published.err).not.toContain(TOKEN);
  const binding = JSON.parse(await readFile(join(root, 'binding.json'), 'utf8'));
  expect(binding.program).toBe(binding.command[0]);
  expect(binding.command[0]).toEndWith('/bin/node');
  expect(binding.command.some((arg: string) => arg.endsWith('/lib/node_modules/npm/bin/npm-cli.js'))).toBe(true);
  const reflected = await invoke(registry, ['whoami']);
  expect(reflected.code).toBe(0);
  expect(reflected.out).toContain('redacted');
  expect(reflected.out + reflected.err).not.toContain(TOKEN);
}, 120_000);

test('installed npm refuses every redirect before a dummy credential can reach another HTTPS origin', async () => {
  if (daemon === undefined) throw new Error('fixture did not boot');
  try {
    for (const status of [307, 300, 301, 302, 303, 304, 305, 306, 308, 399]) {
      redirectStatus = status;
      const before = requests.length;
      const published = await daemon.fy('npm-installed', [
        'account',
        'run',
        'npm',
        '--registry',
        registry,
        '--',
        'publish',
        archive,
        '--json',
      ]);
      expect({ status, code: published.code }).toEqual({ status, code: 1 });
      expect(published.out + published.err).toContain('Registry redirects are refused');
      expect(requests.slice(before).some(r => r.host === registry && r.authenticated)).toBe(true);
      expect(requests.slice(before).filter(r => r.host === other && r.authenticated)).toEqual([]);
      expect(requests.slice(before).every(r => r.host === registry)).toBe(true);
      expect(published.out + published.err).not.toContain(TOKEN);
    }
  } finally {
    redirectStatus = undefined;
  }
}, 120_000);

test('the installed npm preload refuses direct second-origin and plaintext credential-phase requests', async () => {
  const binding = JSON.parse(await readFile(join(root, 'binding.json'), 'utf8'));
  expect(binding.command[1]).toBe('--require');
  for (const destination of [`https://${other}/`, `https://localhost:${server?.port}/`, `http://${registry}/`]) {
    const before = requests.length;
    const child = Bun.spawn({
      cmd: [
        binding.program,
        '--require',
        join(root, 'transport.cjs'),
        '--eval',
        `const u = new URL(${JSON.stringify(destination)}); require(u.protocol === 'https:' ? 'node:https' : 'node:http').get(u, {headers:{authorization:${JSON.stringify(`Bearer ${TOKEN}`)}}});`,
      ],
      env: { NODE_EXTRA_CA_CERTS: join(root, 'cert.pem') },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, err] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(code).toBe(1);
    expect(err).toContain('Registry requests must stay on the approved HTTPS origin');
    expect(requests).toHaveLength(before);
  }
});

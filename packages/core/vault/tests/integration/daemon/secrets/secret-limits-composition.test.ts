import { afterEach, describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import type {
  ChildEnvironment,
  ChildEnvironmentOpener,
  ChildHandle,
  ConfigPort,
  PathsPort,
} from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { owner, standInAdmission, type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  ChildEnvironmentPort,
  type OutboundHttpRequest,
  type SecretName,
  SecretUseRequestSchema,
  VaultPort,
} from '../../../../contract/index.ts';
import vault from '../../../../daemon/index.ts';

/**
 * PER-SECRET LIMITS THROUGH THE REAL DAEMON COMPOSITION (docs/secrets.md › Per-secret limits). The Vault is built whole,
 * with the kernel's own config service holding `config/vault-limits/<NAME>.yaml` and the kernel's own `paths` proving a
 * program, so what is exercised is `ConfigSecretLimits` and `KernelProgramProof` as the daemon wires them: a send refused
 * or allowed by the host list, a run refused or allowed by the program list and the environment allowlist, a file that
 * does not check refusing closed, and the owner's route writing a limit and holding a widening.
 */

const NAME: SecretName = 'GROQ_API_KEY';
const OTHER: SecretName = 'UNLIMITED_KEY';
const VALUE = 'gsk-test-0123456789abcdef';
const CURL = '/nix/store/0abc123def456ghi789jkl012mno345p-curl-8.9.1-bin/bin/curl';
const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

const stream = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });

const request = (url: string): OutboundHttpRequest => ({
  method: 'POST',
  url,
  headers: {},
  body: '{}',
  timeoutMs: 1_000,
  maxResponseBytes: 4_096,
});

type Bound = Awaited<ReturnType<PathsPort['bindProgram']>>;

/**
 * The programs the kernel binds, by the absolute path asked: `/nix/store/...` names a root-owned store file (the bound
 * canonical path), any other path is one the kernel refuses (a user-writable file, a link, a worktree). `verify` answers
 * what a recheck right before exec would.
 */
function binder(verifies: () => boolean = () => true) {
  const asked: string[] = [];
  const bindProgram = async (path: string): Promise<Bound> => {
    // The vault key looks for a keychain program through this same port; that is not a secret's program.
    if (!/^\/(usr|run|opt)\/.*\/(security|gjs)$/u.test(path)) asked.push(path);
    return path.startsWith('/nix/store/')
      ? ({ program: path, verify: async () => verifies() } as unknown as Bound)
      : undefined;
  };
  return { asked, bindProgram };
}

async function world(
  config: Readonly<Record<string, unknown>>,
  options: {
    readonly bind?: ReturnType<typeof binder>;
    readonly executables?: readonly string[];
    readonly searchPath?: string;
    /** Stands between the Vault and the kernel's config service, as a service that misbehaves would. */
    readonly config?: (real: ConfigPort) => ConfigPort;
  } = {},
) {
  let opener: ChildEnvironmentOpener | undefined;
  const started: { program: string; args: readonly string[]; env: Readonly<Record<string, string>> }[] = [];
  const reached: string[] = [];
  const gate = new FakeGate();
  const bind = options.bind ?? binder();
  const wrap = options.config;
  const composed =
    wrap === undefined
      ? vault
      : implementDaemon(vault.manifest, {
          build: ctx => {
            if (vault.build === undefined) throw new Error('Vault must have a daemon half');
            return vault.build({ ...ctx, kernel: { ...ctx.kernel, config: wrap(ctx.kernel.config) } });
          },
        });
  const host = await testHost({
    plugins: [composed],
    fakes: { asks: new StubAsksV2(), gate },
    gate: standInAdmission(() => owner()),
    config,
    bindProgram: bind.bindProgram,
    executables: options.executables ?? [CURL, '/nix/store/0abc123def456ghi789jkl012mno345p-wget-1.24-bin/bin/wget'],
    searchPath: options.searchPath ?? '/nix/store/0abc123def456ghi789jkl012mno345p-curl-8.9.1-bin/bin',
    fetch: url => {
      reached.push(url.host);
      return Response.json({ ok: true });
    },
    start: (program, args, spawnOptions): ChildHandle => {
      const env = opener?.open(spawnOptions?.env as ChildEnvironment) ?? {};
      started.push({ program, args, env });
      return {
        pid: 1,
        stdout: stream(JSON.stringify(env)),
        stderr: stream(''),
        write: () => {},
        kill: () => {},
        pipes: [],
        closePipes: () => {},
        exited: Promise.resolve(0),
      };
    },
  });
  hosts.push(host);
  opener = host.provided(ChildEnvironmentPort);
  await host.runJob('inputs-restore');
  const api = host.provided(VaultPort);
  for (const name of [NAME, OTHER]) await api.put(name, VALUE);
  return { host, api, started, reached, gate, bind };
}

const use = (command: readonly string[], env: Record<string, string> = {}, secrets: readonly string[] = [NAME]) =>
  SecretUseRequestSchema.parse({ command, cwd: '/tmp', secrets, env });

const refusedAudits = (gate: FakeGate) =>
  gate.audits.filter(audit => audit.outcome === 'refused').map(audit => [audit.subject, audit.detail]);

describe('a secret limited to hosts, through the composed Vault', () => {
  test('the limits file is read from config: a listed host is sent to, any other is refused and recorded by name only', async () => {
    const { api, reached, gate } = await world({
      'vault-limits': { [NAME]: { hosts: ['api.groq.com'], programs: [] } },
    });
    const allow = ['api.groq.com', 'other.example'];

    expect(await api.authorizeFetch(NAME, allow, request('https://api.groq.com/v1'))).toEqual({
      kind: 'completion',
      payload: { ok: true },
    });
    const refused = await api.authorizeFetch(NAME, allow, request('https://other.example/v1'));

    expect(refused.kind).toBe('refused');
    expect(reached).toEqual(['api.groq.com']);
    await new Promise(done => setTimeout(done, 10));
    expect(refusedAudits(gate)).toEqual([[NAME, { limit: 'host', target: 'other.example' }]]);
    expect(JSON.stringify(gate.audits)).not.toContain(VALUE);
  });

  test('a secret with no limits file sends anywhere its caller allows (empty means any)', async () => {
    const { api, reached } = await world({ 'vault-limits': { [NAME]: { hosts: ['api.groq.com'], programs: [] } } });

    expect(await api.authorizeFetch(OTHER, ['other.example'], request('https://other.example/v1'))).toEqual({
      kind: 'completion',
      payload: { ok: true },
    });
    expect(reached).toEqual(['other.example']);
  });

  test('a limits file that does not check, with no earlier good version, refuses the send (fail closed)', async () => {
    const { api, reached, gate } = await world({ 'vault-limits': { [NAME]: { hosts: 'not-a-list' } } });

    const refused = await api.authorizeFetch(NAME, ['api.groq.com'], request('https://api.groq.com/v1'));

    expect(refused.kind).toBe('refused');
    expect(reached).toEqual([]);
    await new Promise(done => setTimeout(done, 10));
    expect(refusedAudits(gate)).toEqual([[NAME, { limit: 'unreadable', target: 'api.groq.com' }]]);
  });

  test('an edit to the file is the next send: loosening one in place is read live', async () => {
    const { api, host, reached } = await world({
      'vault-limits': { [NAME]: { hosts: ['api.groq.com'], programs: [] } },
    });
    const allow = ['api.groq.com', 'other.example'];
    expect((await api.authorizeFetch(NAME, allow, request('https://other.example/v1'))).kind).toBe('refused');

    host.setConfig('vault-limits', { [NAME]: { hosts: ['api.groq.com', 'other.example'], programs: [] } });

    expect((await api.authorizeFetch(NAME, allow, request('https://other.example/v1'))).kind).toBe('completion');
    expect(reached).toEqual(['other.example']);
  });
});

describe('a secret limited to programs, through the composed Vault', () => {
  test('an npm bundled-script proof cannot become a bare Node command under a matching Node secret rule', async () => {
    const node = '/nix/store/fixed-node/bin/node';
    const npm = '/nix/store/fixed-npm/bin/npm';
    const script = '/nix/store/fixed-npm/lib/node_modules/npm/bin/npm-cli.js';
    const asked: string[] = [];
    const { api, started } = await world(
      { 'vault-limits': { [NAME]: { hosts: [], programs: ['node'] } } },
      {
        executables: [npm, node],
        bind: {
          asked,
          bindProgram: async path => {
            // Keychain discovery shares this port after merge-up; this fixture proves only the npm binding.
            if (path !== npm) return undefined;
            asked.push(path);
            return { program: node, args: [script], check: { argv: [], expected: '' }, verify: async () => true };
          },
        },
      },
    );

    expect(await api.run(use([npm, '--eval', 'process.stdout.write(process.env.GROQ_API_KEY)']))).toEqual({
      ok: false,
      error: 'secret_limited',
    });
    expect(asked).toEqual([npm]);
    expect(started).toEqual([]);
  });

  test('a listed program is proven by the kernel (a bare name on the daemon PATH) and the PROVEN store path is what runs', async () => {
    const { api, started, bind } = await world({ 'vault-limits': { [NAME]: { hosts: [], programs: [CURL] } } });

    const ran = await api.run(use(['curl', '-s', 'https://api.groq.com']));

    expect(ran.ok).toBe(true);
    expect(bind.asked).toEqual([CURL]);
    expect(started.map(item => [item.program, item.args])).toEqual([[CURL, ['-s', 'https://api.groq.com']]]);
  });

  test('an absolute listed path is bound as given, and a bare-name limit matches the proven file’s name', async () => {
    const { api, started } = await world({ 'vault-limits': { [NAME]: { hosts: [], programs: ['curl'] } } });

    expect((await api.run(use([CURL]))).ok).toBe(true);
    expect(started.map(item => item.program)).toEqual([CURL]);
  });

  test('a program that is not listed is refused as secret_limited, recorded by name, and nothing runs', async () => {
    const wget = '/nix/store/0abc123def456ghi789jkl012mno345p-wget-1.24-bin/bin/wget';
    const { api, started, gate } = await world({ 'vault-limits': { [NAME]: { hosts: [], programs: ['curl'] } } });

    const ran = await api.run(use([wget, 'https://x']));

    expect(ran).toEqual({ ok: false, error: 'secret_limited' });
    expect(started).toEqual([]);
    await new Promise(done => setTimeout(done, 10));
    expect(refusedAudits(gate)).toEqual([[NAME, { limit: 'program', target: wget }]]);
  });

  test('a file the kernel will not bind (user-writable, a link, a temporary folder) is unproven, so the run is refused', async () => {
    const { api, started, bind } = await world({ 'vault-limits': { [NAME]: { hosts: [], programs: ['curl'] } } });

    expect(await api.run(use(['/tmp/evil/curl']))).toEqual({ ok: false, error: 'secret_limited' });
    expect(bind.asked).toEqual(['/tmp/evil/curl']);
    // A bare name nothing on the daemon's PATH is has no file to prove at all.
    expect(await api.run(use(['nothing-on-the-path']))).toEqual({ ok: false, error: 'secret_limited' });
    expect(bind.asked).toEqual(['/tmp/evil/curl']);
    expect(started).toEqual([]);
  });

  test('a binding that fails to answer is unproven, never a crash', async () => {
    const { api, started } = await world(
      { 'vault-limits': { [NAME]: { hosts: [], programs: ['curl'] } } },
      {
        bind: {
          asked: [],
          bindProgram: async (path: string) => {
            if (/^\/(usr|run|opt)\/.*\/(security|gjs)$/u.test(path)) return undefined;
            throw new Error('disk unreadable');
          },
        },
      },
    );

    expect(await api.run(use([CURL]))).toEqual({ ok: false, error: 'secret_limited' });
    expect(started).toEqual([]);
  });

  test('a file that changed between the proof and the exec is refused', async () => {
    let intact = true;
    const { api, started } = await world(
      { 'vault-limits': { [NAME]: { hosts: [], programs: [CURL] } } },
      { bind: binder(() => intact) },
    );
    expect((await api.run(use([CURL]))).ok).toBe(true);

    intact = false;

    expect(await api.run(use([CURL]))).toEqual({ ok: false, error: 'secret_limited' });
    expect(started).toHaveLength(1);
  });

  test('the run’s environment is only the allowlist: a loader variable is refused by name, a locale variable is kept', async () => {
    const { api, started } = await world({ 'vault-limits': { [NAME]: { hosts: [], programs: [CURL] } } });

    expect(await api.run(use([CURL], { LD_PRELOAD: '/x.so', PATH: '/evil' }))).toEqual({
      ok: false,
      error: 'secret_limited',
    });
    expect(started).toEqual([]);

    const ran = await api.run(use([CURL], { LANG: 'en_US.UTF-8', COLUMNS: '80' }));
    if (!ran.ok) throw new Error('expected the allowlisted environment to run');
    expect(started).toHaveLength(1);
    expect(started[0]?.env.LANG).toBe('en_US.UTF-8');
    expect(ran.value.stdout).not.toContain(VALUE);
  });

  test('a secret reached through an env reference is limited as much as one listed', async () => {
    const wget = '/nix/store/0abc123def456ghi789jkl012mno345p-wget-1.24-bin/bin/wget';
    const { api, started } = await world({ 'vault-limits': { [NAME]: { hosts: [], programs: ['curl'] } } });

    expect(await api.run(use([wget], { AUTH: `\${secret:${NAME}}` }, []))).toEqual({
      ok: false,
      error: 'secret_limited',
    });
    expect(started).toEqual([]);
  });

  test('a secret with no program limit proves nothing and runs the argv as given (empty means any)', async () => {
    const { api, started, bind } = await world({
      'vault-limits': { [NAME]: { hosts: ['api.groq.com'], programs: [] } },
    });

    expect((await api.run(use(['/opt/anything/tool'], { LD_LIBRARY_PATH: '/opt/lib' }))).ok).toBe(true);
    expect(bind.asked).toEqual([]);
    expect(started.map(item => item.program)).toEqual(['/opt/anything/tool']);
  });

  test('a limits file that does not check refuses the run (fail closed), proving nothing', async () => {
    const { api, started, bind } = await world({ 'vault-limits': { [NAME]: { programs: 'curl' } } });

    expect(await api.run(use([CURL]))).toEqual({ ok: false, error: 'secret_limited' });
    expect(bind.asked).toEqual([]);
    expect(started).toEqual([]);
  });
});

describe('the owner’s limits route, through the composed Vault', () => {
  const route = (name: string) => `/v1/secrets/${name}/limits`;

  test('a narrowing is written and in effect at once; the listing shows it with names only', async () => {
    const { host, api, reached } = await world({});

    const set = await host.request('PUT', route(NAME), { body: { hosts: ['api.groq.com'], programs: [CURL] } });

    expect(set.status).toBe(200);
    expect(set.json()).toEqual({ name: NAME, hosts: ['api.groq.com'], programs: [CURL], held: [] });
    expect((await api.authorizeFetch(NAME, ['other.example'], request('https://other.example/'))).kind).toBe('refused');
    expect(reached).toEqual([]);
    const listing = await host.request('GET', '/v1/secrets');
    expect(listing.status).toBe(200);
    expect(JSON.stringify(listing.json())).toContain('api.groq.com');
    expect(set.body + JSON.stringify(listing.json())).not.toContain(VALUE);
  });

  test('a patch changes only the list it names, and a widening is held while the tighter limits stay in effect', async () => {
    const { host, api } = await world({ 'vault-limits': { [NAME]: { hosts: ['api.groq.com'], programs: ['curl'] } } });

    const programs = await host.request('PUT', route(NAME), { body: { programs: ['curl', 'jq'] } });
    expect(programs.status).toBe(200);
    expect(programs.json<{ held: string[]; hosts: string[] }>().held).toHaveLength(1);
    expect(programs.json<{ hosts: string[] }>().hosts).toEqual(['api.groq.com']);

    const widened = await host.request('PUT', route(NAME), { body: { hosts: [] } });
    expect(widened.json<{ hosts: string[]; held: string[] }>().hosts).toEqual(['api.groq.com']);
    expect(widened.json<{ held: string[] }>().held.length).toBeGreaterThan(0);
    expect((await api.authorizeFetch(NAME, ['other.example'], request('https://other.example/'))).kind).toBe('refused');
  });

  test('a limits file that does not check is not overwritten from the route: the owner is told to fix or remove it', async () => {
    const { host } = await world({ 'vault-limits': { [NAME]: { hosts: 'not-a-list' } } });

    const set = await host.request('PUT', route(NAME), { body: { hosts: ['api.groq.com'] } });

    expect(set.status).toBeGreaterThanOrEqual(400);
    expect(set.body).toContain('does not check');
    const listing = await host.request('GET', '/v1/secrets');
    expect(JSON.stringify(listing.json())).toContain('"unreadable":true');
  });

  test('a body the schema refuses is answered 400 and writes nothing', async () => {
    const { host, api } = await world({});

    const set = await host.request('PUT', route(NAME), { body: { hosts: ['https://x/y'] } });

    expect(set.status).toBe(400);
    expect((await api.authorizeFetch(NAME, ['other.example'], request('https://other.example/'))).kind).toBe(
      'completion',
    );
  });
});

describe('the limits adapter when the kernel’s config service misbehaves, through the composed Vault', () => {
  const limited = { 'vault-limits': { [NAME]: { hosts: ['api.groq.com'], programs: [] } } };

  test('a config service that throws on read refuses the send, and the listing marks the secret unreadable', async () => {
    const { api, host, reached } = await world(limited, {
      config: real => ({
        ...real,
        fileState: () => {
          throw new Error('config unavailable');
        },
      }),
    });

    expect((await api.authorizeFetch(NAME, ['api.groq.com'], request('https://api.groq.com/v1'))).kind).toBe('refused');
    expect(reached).toEqual([]);
    const listing = (await host.request('GET', '/v1/secrets')).json<{
      limits: { name: string; hosts: string[]; unreadable?: true }[];
    }>().limits;
    expect(listing.find(row => row.name === NAME)).toMatchObject({ hosts: [], unreadable: true });
  });

  test('a write that loses a race with another edit is refused with a sentence to read the limits again', async () => {
    const { host } = await world(limited, {
      config: real => ({ ...real, writeAsOwner: async () => ({ kind: 'conflict', etag: 'newer' }) as never }),
    });

    const set = await host.request('PUT', '/v1/secrets/' + NAME + '/limits', { body: { hosts: ['api.groq.com'] } });

    expect(set.status).toBeGreaterThanOrEqual(400);
    expect(set.body).toContain('changed while you were editing');
  });

  test('a write the config service does not accept is refused with its own reasons', async () => {
    const { host } = await world(limited, {
      config: real => ({
        ...real,
        writeAsOwner: async () =>
          ({ kind: 'refused', reason: 'schema', issues: [{ path: 'hosts', message: 'hosts must be names' }] }) as never,
      }),
    });

    const set = await host.request('PUT', '/v1/secrets/' + NAME + '/limits', { body: { hosts: ['api.groq.com'] } });

    expect(set.status).toBeGreaterThanOrEqual(400);
    expect(set.body).toContain('the limits were not accepted: hosts must be names');
  });
});

import { describe, expect, test } from 'bun:test';
import type { SecretUseBoundary, SecretUseCommand } from '@ferretry/core-vault/contract';
import type { HelperChannel, HelperChannelSpec, HelperRefusal, HelperSeal } from '@ferretry/kernel/contract';
import { type DockerSignInState, DOCKER_SIGN_IN_WORDS } from '../../../contract/docker-sign-in.ts';
import { AccountListSchema } from '../../../contract/routes/index.ts';
import { RegistryRunRequestSchema } from '../../../contract/registry-run.ts';
import {
  dockerConfigText,
  dockerCredential,
  dockerServerKey,
} from '../../../daemon/features/registry-run/lib/docker-files.ts';
import { agentToolDetail } from '../../../daemon/features/registry-run/lib/audit-detail.ts';
import { imageRegistry, refusedArgument } from '../../../daemon/features/registry-run/lib/guard.ts';
import {
  RegistryRunService,
  type RegistryRunDeps,
  type RunFolder,
} from '../../../daemon/features/registry-run/lib/service.ts';

const TOKEN = 'DUMMY-DOCKER-TOKEN-77c1e0';
const AT = '2026-12-22T09:00:00.000Z';
const ANCHOR = '/proc/4242/fd/9';
const PROGRAM = '/proc/4242/fd/11';
const HUB = 'https://index.docker.io/v1/';
const listing = (registry: string) =>
  AccountListSchema.parse({
    v: 1,
    health: 'ready',
    accounts: [
      {
        id: 'DOCKER',
        label: 'docker hub',
        kind: 'api-key',
        fields: { password: true },
        factors: [],
        signIns: ['si_0000000000000002'],
        createdAt: AT,
        updatedAt: AT,
      },
    ],
    signIns: [
      {
        id: 'si_0000000000000002',
        account: 'DOCKER',
        place: { kind: 'site', domains: [registry], match: [] },
        method: { kind: 'password' },
        createdAt: AT,
        updatedAt: AT,
      },
    ],
  });

type Answer = (request: { verb: 'get'; server: string }) => Promise<Uint8Array | undefined>;
function world(
  options: {
    registry?: string;
    overrides?: Partial<RegistryRunDeps>;
    username?: string;
    noUsername?: true;
    sealFails?: true;
    closeFails?: true;
    noHelper?: true;
  } = {},
) {
  const registry = options.registry ?? 'index.docker.io';
  const files: Record<string, string> = {};
  const links: Record<string, string> = {};
  const directories: string[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const commands: SecretUseCommand[] = [];
  const boundaries: SecretUseBoundary[] = [];
  const specs: HelperChannelSpec[] = [];
  const events: string[] = [];
  const seals: HelperSeal[] = [];
  let answer: Answer | undefined;
  let parent: number | undefined;
  let closedChannel = 0;
  let closedFolder = 0;
  let signIn: DockerSignInState = 'on';
  let enabledReads = 0;
  let live = true;
  const folder: RunFolder = {
    path: '/scratch/run7',
    makeDirectory: async rel => void directories.push(rel),
    writeFile: async (rel, data) => {
      files[rel] = String(data);
    },
    symlink: async (rel, target) => {
      events.push('link');
      links[rel] = target;
    },
    readFile: async rel => {
      const text = files[rel];
      if (text === undefined) throw new Error('absent');
      return new TextEncoder().encode(text);
    },
    anchored: (rel = '') => `${ANCHOR}${rel === '' ? '' : `/${rel}`}`,
    close: async () => {
      closedFolder += 1;
    },
  };
  const channel: HelperChannel = {
    path: `${ANCHOR}/h.sock` as HelperChannel['path'],
    program: PROGRAM as HelperChannel['program'],
    seal: async sealed => {
      events.push('seal');
      seals.push(sealed);
      if (options.sealFails === true) throw new Error('the folder differs');
    },
    parent: child => {
      parent = child.pid;
      events.push('parent');
    },
    serve: callback => {
      answer = callback;
    },
    close: async () => {
      closedChannel += 1;
      if (options.closeFails === true) throw new Error('the socket file could not be removed: /scratch/run7/h.sock');
    },
  };
  const logged: string[] = [];
  const service = new RegistryRunService({
    accounts: { listing: async () => listing(registry) },
    choice: { of: async () => ({ defaults: {} }) },
    switchOf: () => 'auto',
    authority: {
      acquire: async (_ferret, _signIn, _label, requested) => ({
        lease: { registry: requested, check: async () => live, holds: () => live, claim: () => live },
      }),
    },
    token: async () => TOKEN,
    program: async () => ({ path: '/usr/bin/docker', args: [], searchPath: '', verify: async () => true }),
    archive: async () => undefined,
    transport: () => '',
    folder: async () => folder,
    use: async (_ferret, command, boundary) => {
      if (!(await boundary.verify()) || !boundary.holds()) return undefined;
      commands.push(command);
      boundaries.push(boundary);
      events.push('spawn');
      boundary.started?.({ pid: 4242 });
      return { outcome: 'exited', exitCode: 0, stdout: 'pushed', stderr: '', truncated: false, used: [] };
    },
    audit: async entry => void audits.push(entry),
    docker: {
      engine: 'unix:///var/run/docker.sock',
      client: 'fy',
      helper: async () =>
        options.noHelper === true
          ? undefined
          : { program: '/home/u/.local/bin/fy', check: { argv: [], expected: '' }, verify: async () => true },
      enabled: () => {
        enabledReads += 1;
        return signIn;
      },
      log: code => void logged.push(code),
      username: async () => {
        if (options.noUsername === true) throw new Error('none');
        return options.username ?? 'octocat';
      },
      channel: async (_folder, spec) => {
        events.push('open');
        specs.push(spec);
        return channel;
      },
    },
    ...options.overrides,
  });
  return {
    service,
    folder,
    files,
    links,
    directories,
    audits,
    commands,
    boundaries,
    specs,
    events,
    seals,
    logged,
    ask: async () => await answer?.({ verb: 'get', server: HUB }),
    parent: () => parent,
    closed: () => ({ channel: closedChannel, folder: closedFolder }),
    revoke: () => {
      live = false;
    },
    setSignIn: (state: DockerSignInState) => {
      signIn = state;
    },
    enabledReads: () => enabledReads,
  };
}
const run = (args: string[], registry?: string) =>
  RegistryRunRequestSchema.parse({ tool: 'docker', args, ...(registry === undefined ? {} : { registry }) });

describe('the docker argument allowlist', () => {
  const refused = (...args: string[]) => refusedArgument('docker', args, 'index.docker.io');
  test('push and pull of an image on the approved registry are accepted', () => {
    for (const args of [
      ['push', 'alice/app:1'],
      ['push', '--quiet', 'alice/app'],
      ['pull', '-q', 'docker.io/library/alpine:3.20'],
      ['pull', '--platform', 'linux/arm64', `index.docker.io/alice/app@sha256:${'a'.repeat(64)}`],
      ['pull', 'alpine'],
    ])
      expect(refused(...args)).toBeUndefined();
  });
  test('every host, context, config, TLS and plugin spelling, login, and all-tags are refused', () => {
    for (const args of [
      [],
      ['login'],
      ['logout'],
      ['run', 'alpine'],
      ['buildx', 'build'],
      ['compose', 'up'],
      ['push', '--all-tags', 'alice/app'],
      ['-H', 'tcp://evil:2375', 'push', 'alice/app'],
      ['--host=tcp://evil', 'push', 'alice/app'],
      ['push', '--host', 'tcp://evil', 'alice/app'],
      ['--context', 'remote', 'pull', 'alpine'],
      ['--config', '/x', 'pull', 'alpine'],
      ['--tls', 'pull', 'alpine'],
      ['--tlsverify', 'pull', 'alpine'],
      ['push', '--platform', 'linux/amd64', 'alice/app'],
      ['pull', '--platform', 'not a platform', 'alpine'],
      ['pull', '--platform'],
      ['pull', '--quiet', '--quiet', 'alpine'],
      ['pull', '--platform', 'linux/amd64', '--platform', 'linux/arm64', 'alpine'],
      ['pull', 'alpine', 'busybox'],
      ['pull', '--disable-content-trust=false', 'alpine'],
      ['push'],
      ['pull', ''],
    ])
      expect(refused(...args), JSON.stringify(args)).toBeDefined();
  });
  test('an image on another registry, or a malformed one, is refused', () => {
    for (const ref of [
      'ghcr.io/alice/app',
      'localhost:5000/app',
      'evil.example/alice/app',
      'Alice/App',
      '-x',
      'a/../b',
      `x/${'a'.repeat(300)}`,
    ])
      expect(refused('push', ref), ref).toBeDefined();
  });
  test('a ghcr run accepts only ghcr references', () => {
    expect(refusedArgument('docker', ['push', 'ghcr.io/alice/app:1'], 'ghcr.io')).toBeUndefined();
    expect(refusedArgument('docker', ['push', 'alice/app'], 'ghcr.io')).toBe('alice/app');
  });
  test('the registry of a reference is its first part when that looks like a host, else Docker Hub', () => {
    expect(imageRegistry('alice/app')).toBe('docker.io');
    expect(imageRegistry('alpine')).toBe('docker.io');
    expect(imageRegistry('ghcr.io/a/b')).toBe('ghcr.io');
    expect(imageRegistry('localhost/a')).toBe('localhost');
    expect(imageRegistry('host:5000/a')).toBe('host:5000');
  });
});

describe('what docker is given', () => {
  test('a config naming one helper for one registry and nothing else', () => {
    expect(JSON.parse(dockerConfigText('index.docker.io', 'fy'))).toEqual({ credHelpers: { [HUB]: 'fy' } });
    expect(JSON.parse(dockerConfigText('ghcr.io', 'fy'))).toEqual({ credHelpers: { 'ghcr.io': 'fy' } });
    expect(dockerServerKey('index.docker.io')).toBe(HUB);
    for (const forbidden of ['auths', 'credsStore', 'currentContext', 'proxies', 'cliPluginsExtraDirs'])
      expect(dockerConfigText('index.docker.io', 'fy')).not.toContain(forbidden);
  });
  test('the credential docker is answered with', () => {
    expect(JSON.parse(dockerCredential('index.docker.io', 'octocat', 's3cret'))).toEqual({
      ServerURL: HUB,
      Username: 'octocat',
      Secret: 's3cret',
    });
  });
});

describe('a docker run', () => {
  test('runs docker with no token anywhere in its environment, and answers its helper over the channel', async () => {
    const w = world();
    const answer = await w.service.run('f1', run(['push', 'alice/app:1']));
    expect(answer).toMatchObject({
      status: 'ran',
      outcome: 'exited',
      exitCode: 0,
      stdout: 'pushed',
      account: 'docker hub',
    });
    expect(w.commands[0]).toMatchObject({
      command: ['/usr/bin/docker', 'push', 'alice/app:1'],
      cwd: ANCHOR,
      secrets: [],
      env: {
        PATH: `${ANCHOR}/bin`,
        HOME: `${ANCHOR}/home`,
        DOCKER_CONFIG: `${ANCHOR}/docker-config`,
        DOCKER_HOST: 'unix:///var/run/docker.sock',
        FY_HELPER_SOCKET: `${ANCHOR}/h.sock`,
      },
    });
    expect(JSON.stringify([w.commands, w.files, w.audits])).not.toContain(TOKEN);
    expect(Object.keys(w.commands[0]?.env ?? {}).sort()).toEqual([
      'DOCKER_CONFIG',
      'DOCKER_HOST',
      'FY_HELPER_SOCKET',
      'HOME',
      'PATH',
    ]);
    expect(w.directories).toEqual(['home', 'bin', 'docker-config']);
    // The entry is a link to the channel's own descriptor of the bound client; the caller writes no config: the seal makes it.
    expect(w.links).toEqual({ 'bin/docker-credential-fy': PROGRAM });
    expect(w.files).toEqual({});
    expect(JSON.parse(new TextDecoder().decode(w.seals[0]?.files[0]?.bytes))).toEqual({ credHelpers: { [HUB]: 'fy' } });
    expect(w.specs[0]).toMatchObject({ server: HUB, maxDeliveries: 4, deadlineMs: 245_000 });
    expect(w.specs[0]?.arguments).toEqual(['docker-credential-fy', 'get']);
    expect(w.specs[0]?.environment).toEqual([
      { name: 'PATH', value: `${ANCHOR}/bin` },
      { name: 'HOME', value: `${ANCHOR}/home` },
      { name: 'DOCKER_CONFIG', value: `${ANCHOR}/docker-config` },
      { name: 'DOCKER_HOST', value: 'unix:///var/run/docker.sock' },
      { name: 'FY_HELPER_SOCKET', value: `${ANCHOR}/h.sock` },
    ]);
    // Every name carries an exact value: none may accept anything.
    for (const each of w.specs[0]?.environment ?? []) expect(typeof each.value).toBe('string');
    // Docker is given the daemon's descriptor path for everything, never the folder's own name.
    expect(JSON.stringify([w.commands, w.specs[0]?.environment])).not.toContain('/scratch/run7');
    expect(w.seals).toMatchObject([
      { directories: ['bin', 'docker-config', 'home'], helper: 'bin/docker-credential-fy' },
    ]);
    expect(w.seals[0]?.files.map(each => each.rel)).toEqual(['docker-config/config.json']);
    // open, then the entry link, then the seal, then docker; the daemon's own descriptor is what the entry names.
    expect(w.events.filter(each => ['open', 'link', 'seal', 'spawn'].includes(each))).toEqual([
      'open',
      'link',
      'seal',
      'spawn',
    ]);
    expect(w.boundaries[0]).toMatchObject({ program: '/usr/bin/docker', secretVariables: [], masks: [TOKEN] });
    expect(w.parent()).toBe(4242);
    expect(w.closed()).toEqual({ channel: 1, folder: 1 });
    expect(w.audits).toEqual([
      {
        ferret: 'f1',
        account: 'DOCKER',
        tool: 'docker',
        registry: 'index.docker.io',
        outcome: 'succeeded',
        deliveries: 0,
      },
    ]);
  });

  test('a refused delivery is "not found" the moment the approval is revoked, and the run is audited by count', async () => {
    let first: Uint8Array | undefined;
    let second: Uint8Array | undefined;
    const probe = world({
      overrides: {
        use: async (_ferret, _command, boundary) => {
          boundary.started?.({ pid: 1 });
          first = await probe.ask();
          probe.revoke();
          second = await probe.ask();
          return { outcome: 'exited', exitCode: 1, stdout: '', stderr: 'denied', truncated: false, used: [] };
        },
      },
    });
    const answer = await probe.service.run('f1', run(['push', 'alice/app']));
    expect(JSON.parse(new TextDecoder().decode(first))).toEqual({ ServerURL: HUB, Username: 'octocat', Secret: TOKEN });
    expect(second).toBeUndefined();
    expect(answer).toMatchObject({ status: 'ran', exitCode: 1 });
    expect(probe.audits[0]).toMatchObject({ outcome: 'failed', deliveries: 1 });
  });

  test('refused connections are audited by reason code only', async () => {
    const refusals: HelperRefusal[] = ['parent', 'executable'];
    const w = world({
      overrides: {
        use: async () => {
          for (const reason of refusals) w.specs[0]?.refused(reason, 1);
          return { outcome: 'exited', exitCode: 0, stdout: '', stderr: '', truncated: false, used: [] };
        },
      },
    });
    await w.service.run('f1', run(['pull', 'alpine']));
    expect(w.audits[0]).toMatchObject({ deliveries: 0, helperRefusals: 'parent:1,executable:1' });
  });

  test('docker that adds settings of its own (the kernel refused "environment"): the answer says so in plain words, and no other refusal does', async () => {
    const run1 = async (reasons: HelperRefusal[]) => {
      const w = world({
        overrides: {
          use: async () => {
            for (const reason of reasons) w.specs[0]?.refused(reason, 1);
            return {
              outcome: 'exited',
              exitCode: 1,
              stdout: '',
              stderr: 'credentials not found',
              truncated: false,
              used: [],
            };
          },
        },
      });
      return await w.service.run('f1', run(['pull', 'alpine']));
    };
    const said = await run1(['environment']);
    expect(said).toMatchObject({ status: 'ran', exitCode: 1 });
    if (said.status !== 'ran') throw new Error('did not run');
    expect(said.stderr).toBe(`credentials not found\n${DOCKER_SIGN_IN_WORDS.refusedAddsSettings}\n`);
    expect(said.stderr).toContain('adds settings of its own');
    expect(said.stderr).toContain('Nix');
    expect(said.stderr).toContain('no login');
    expect(said.stderr).toContain('docker.io');
    expect(said.stderr).toContain('first on Ferretry’s path');
    expect(said.stderr).toContain("docker's own login");
    for (const other of [[], ['parent'], ['folder', 'executable']] as HelperRefusal[][]) {
      const quiet = await run1(other);
      if (quiet.status !== 'ran') throw new Error('did not run');
      expect(quiet.stderr).toBe('credentials not found');
    }
  });

  test('a program the lookup refused (a plain client that cannot be bound) means nothing was made, and the sentence is the answer', async () => {
    const w = world({
      overrides: {
        program: async () => ({
          refusal: 'The plain docker client in this Nix package cannot be trusted, so nothing ran.',
        }),
      },
    });
    const answer = await w.service.run('f1', run(['pull', 'alpine']));
    expect(answer).toEqual({
      status: 'refused',
      why: 'The plain docker client in this Nix package cannot be trusted, so nothing ran.',
    });
    expect(w.commands).toEqual([]);
    expect(w.events).toEqual([]);
    expect(w.directories).toEqual([]);
  });

  test('a channel whose close() rejects (the socket file stayed) changes nothing: docker’s own result is the answer, the folder is closed, the login is not in the answer or the audit, and the code is logged', async () => {
    const w = world({ closeFails: true });
    const answer = await w.service.run('f1', run(['push', 'alice/app']));
    expect(answer).toMatchObject({ status: 'ran', outcome: 'exited', exitCode: 0, stdout: 'pushed' });
    expect(w.closed()).toEqual({ channel: 1, folder: 1 });
    expect(w.audits).toHaveLength(1);
    expect(w.audits[0]).toMatchObject({ outcome: 'succeeded' });
    // By code only: never the path the error carried, the registry or any value.
    expect(w.logged).toEqual(['channel_close_failed']);
    expect(JSON.stringify([answer, w.audits, w.logged])).not.toContain(TOKEN);
    expect(JSON.stringify([answer, w.audits, w.logged])).not.toContain('h.sock');
  });
  test('a close() that rejects after a run that failed still leaves the failure as the answer', async () => {
    const w = world({
      closeFails: true,
      overrides: {
        use: async () => ({ outcome: 'exited', exitCode: 1, stdout: '', stderr: 'denied', truncated: false, used: [] }),
      },
    });
    const answer = await w.service.run('f1', run(['pull', 'alpine']));
    expect(answer).toMatchObject({ status: 'ran', exitCode: 1, stderr: 'denied' });
    expect(w.audits[0]).toMatchObject({ outcome: 'failed' });
    expect(w.closed()).toEqual({ channel: 1, folder: 1 });
  });

  test('the largest accepted timeoutMs gives docker that long and a channel deadline the kernel accepts; no timeoutMs gives docker the cap and npm its 120 s', async () => {
    const w = world();
    await w.service.run(
      'f1',
      RegistryRunRequestSchema.parse({ tool: 'docker', args: ['pull', 'alpine'], timeoutMs: 240_000 }),
    );
    expect(w.commands).toHaveLength(1);
    expect(w.specs[0]?.deadlineMs).toBe(245_000);
    // The kernel's channel refuses a deadline over 600 000 ms: the cap plus its 5 s is far inside that.
    expect(w.specs[0]?.deadlineMs ?? 0).toBeLessThanOrEqual(600_000);
    const dflt = world();
    await dflt.service.run('f1', run(['pull', 'alpine']));
    expect(dflt.specs[0]?.deadlineMs).toBe(245_000);
  });

  test('a run that times out answers timeout; the channel and the folder are closed, no later ask is answered, and no login is in the answer', async () => {
    const w = world({
      overrides: {
        use: async () => ({ outcome: 'timeout', stdout: '', stderr: '', truncated: true, used: [] }),
      },
    });
    const answer = await w.service.run('f1', run(['push', 'alice/app']));
    expect(answer).toMatchObject({ status: 'ran', outcome: 'timeout' });
    expect(w.closed()).toEqual({ channel: 1, folder: 1 });
    // The kernel's channel could still be asked by a late peer: nothing is delivered once the run is over.
    expect(await w.ask()).toBeUndefined();
    expect(JSON.stringify([answer, w.audits])).not.toContain(TOKEN);
    expect(w.audits[0]).toMatchObject({ outcome: 'failed', deliveries: 0 });
  });

  test('a seal that fails means docker is never started, and the channel and the folder are closed', async () => {
    const w = world({ sealFails: true });
    const answer = await w.service.run('f1', run(['pull', 'alpine']));
    expect(answer.status).toBe('refused');
    expect(w.commands).toEqual([]);
    expect(w.events).not.toContain('spawn');
    expect(w.closed()).toEqual({ channel: 1, folder: 1 });
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
  });

  test('a revoke between opening the channel and the spawn means nothing ran', async () => {
    const w: ReturnType<typeof world> = world({
      overrides: {
        use: async (_ferret, _command, boundary) => {
          w.revoke();
          // The Vault asks the boundary last: a revoked approval is "nothing ran".
          return (await boundary.verify())
            ? { outcome: 'exited', stdout: '', stderr: '', truncated: false, used: [] }
            : undefined;
        },
      },
    });
    expect(await w.service.run('f1', run(['push', 'alice/app']))).toMatchObject({ status: 'refused' });
    expect(w.closed()).toEqual({ channel: 1, folder: 1 });
  });

  test('a failure inside the run is one sentence, closes the channel and the folder, and is audited as failed', async () => {
    const w = world({
      overrides: {
        use: async () => {
          throw new Error('boom /internal/path');
        },
      },
    });
    const answer = await w.service.run('f1', run(['pull', 'alpine']));
    expect(answer).toMatchObject({ status: 'refused', why: expect.stringContaining('could not be completed') });
    expect(JSON.stringify(answer)).not.toContain('boom');
    expect(w.closed()).toEqual({ channel: 1, folder: 1 });
    expect(w.audits[0]).toMatchObject({ outcome: 'failed' });
  });

  test('the caller writes no config.json: the kernel makes the sealed one, and the entry names exactly the channel descriptor of the client', async () => {
    const w = world();
    await w.service.run('f1', run(['pull', 'alpine']));
    expect(Object.keys(w.files)).toEqual([]);
    expect(w.links['bin/docker-credential-fy']).toBe(PROGRAM);
    expect(w.links['bin/docker-credential-fy']).not.toContain('/home/u');
  });

  test('a lease that ended before the token was read refuses without opening it', async () => {
    const w = world();
    w.revoke();
    expect(await w.service.run('f1', run(['push', 'alice/app']))).toMatchObject({
      status: 'refused',
      why: expect.stringContaining('approval changed or ended'),
    });
    expect(w.specs).toEqual([]);
    expect(w.commands).toEqual([]);
  });

  test('a missing helper, docker, token or username means nothing ran', async () => {
    expect(await world({ noHelper: true }).service.run('f1', run(['push', 'alice/app']))).toMatchObject({
      status: 'refused',
      why: expect.stringContaining('product client was not found'),
    });
    expect(
      await world({ overrides: { program: async () => undefined } }).service.run('f1', run(['push', 'alice/app'])),
    ).toMatchObject({ status: 'refused', why: expect.stringContaining('docker was not found') });
    expect(await world({ noUsername: true }).service.run('f1', run(['push', 'alice/app']))).toMatchObject({
      status: 'refused',
      why: expect.stringContaining('no username'),
    });
    expect(await world({ username: '' }).service.run('f1', run(['push', 'alice/app']))).toMatchObject({
      status: 'refused',
      why: expect.stringContaining('no username'),
    });
    for (const token of ['', ['$', '{secret:X}'].join('')])
      expect(
        await world({ overrides: { token: async () => token } }).service.run('f1', run(['push', 'alice/app'])),
      ).toMatchObject({ status: 'refused', why: expect.stringContaining('no usable registry token') });
  });

  test('a ref on another registry is refused before an account is chosen', async () => {
    const w = world({
      overrides: {
        accounts: {
          listing: async () => {
            throw new Error('must not list');
          },
        },
      },
    });
    expect(await w.service.run('f1', run(['push', 'ghcr.io/alice/app']))).toMatchObject({
      status: 'refused',
      why: expect.stringContaining('push <image> or pull <image>'),
    });
  });

  test('a registry other than Docker Hub is asked for under its host', async () => {
    const w = world({ registry: 'ghcr.io' });
    await w.service.run('f1', run(['push', 'ghcr.io/alice/app'], 'ghcr.io'));
    expect(w.specs[0]?.server).toBe('ghcr.io');
    expect(JSON.parse(new TextDecoder().decode(w.seals[0]?.files[0]?.bytes))).toEqual({
      credHelpers: { 'ghcr.io': 'fy' },
    });
  });
});

describe('every refusal code reaches the agent.tool record', () => {
  // A record per code: adding a code to the kernel's union fails to compile here until it is listed.
  const CODES: Record<HelperRefusal, true> = {
    uid: true,
    unreadable: true,
    early: true,
    parent: true,
    reused: true,
    executable: true,
    arguments: true,
    environment: true,
    folder: true,
    request: true,
    server: true,
    deliveries: true,
    closed: true,
    busy: true,
    timeout: true,
    unserved: true,
  };
  for (const code of Object.keys(CODES) as HelperRefusal[])
    test(`${code}: the run's audit entry names it and the record detail carries it`, async () => {
      const w = world({
        overrides: {
          use: async () => {
            w.specs[0]?.refused(code, 1);
            return { outcome: 'exited', exitCode: 0, stdout: '', stderr: '', truncated: false, used: [] };
          },
        },
      });
      await w.service.run('f1', run(['pull', 'alpine']));
      expect(w.audits[0]).toMatchObject({ helperRefusals: `${code}:1` });
      const detail = agentToolDetail(w.audits[0] as never);
      expect(detail).toMatchObject({ helperRefusals: `${code}:1`, deliveries: 0 });
      expect(JSON.stringify(detail)).not.toContain(TOKEN);
    });

  test('a code is recorded once with the running count of the kernel, in first-seen order', async () => {
    const w = world({
      overrides: {
        use: async () => {
          for (const [code, count] of [
            ['parent', 1],
            ['uid', 1],
            ['parent', 2],
            ['parent', 4],
          ] as const)
            w.specs[0]?.refused(code, count);
          return { outcome: 'exited', exitCode: 0, stdout: '', stderr: '', truncated: false, used: [] };
        },
      },
    });
    await w.service.run('f1', run(['pull', 'alpine']));
    expect(w.audits[0]).toMatchObject({ helperRefusals: 'parent:4,uid:1' });
  });

  test('a record without a docker run carries neither field', () => {
    expect(agentToolDetail({ ferret: 'f', account: 'a', tool: 'npm', registry: 'r' })).toEqual({
      session: 'f',
      account: 'a',
      tool: 'npm',
      registry: 'r',
    });
  });
});

describe('docker sign-in is off unless the owner turned it on', () => {
  test('off: refused before an account is picked, with nothing made: no folder, no channel, no helper', async () => {
    const w = world();
    w.setSignIn('off');
    const answer = await w.service.run('f1', run(['pull', 'alpine']));
    expect(answer).toEqual({ status: 'refused', why: DOCKER_SIGN_IN_WORDS.refusedOff });
    expect([w.directories.length, w.specs.length, w.commands.length, Object.keys(w.links).length]).toEqual([
      0, 0, 0, 0,
    ]);
    expect(w.closed()).toEqual({ channel: 0, folder: 0 });
    expect(w.audits).toEqual([]);
  });
  test('off on a machine that is not Linux says so, and still makes nothing', async () => {
    const w = world();
    w.setSignIn('linux-only');
    expect(await w.service.run('f1', run(['push', 'alice/app']))).toEqual({
      status: 'refused',
      why: DOCKER_SIGN_IN_WORDS.refusedLinuxOnly,
    });
    expect(w.directories).toEqual([]);
    expect(w.specs).toEqual([]);
  });
  test('turned off after the run began but before docker starts: nothing is spawned', async () => {
    const w = world({
      overrides: {
        folder: async () => {
          w.setSignIn('off');
          return w.folder;
        },
      },
    });
    const answer = await w.service.run('f1', run(['pull', 'alpine']));
    expect(answer.status).toBe('refused');
    expect(w.commands).toEqual([]);
  });
  test('turned off between the boundary check and a delivery: the helper is told not found', async () => {
    const w = world({
      overrides: {
        use: async (_ferret, _command, boundary) => {
          boundary.started?.({ pid: 4242 });
          w.setSignIn('off');
          return { outcome: 'exited', exitCode: 1, stdout: '', stderr: 'denied', truncated: false, used: [] };
        },
      },
    });
    await w.service.run('f1', run(['pull', 'alpine']));
    expect(await w.ask()).toBeUndefined();
    expect(w.audits[0]).toMatchObject({ deliveries: 0 });
  });
  test('on: runs as before, and the setting is read before the folder and again before docker starts', async () => {
    const w = world();
    const answer = await w.service.run('f1', run(['pull', 'alpine']));
    expect(answer).toMatchObject({ status: 'ran', exitCode: 0 });
    expect(w.enabledReads()).toBeGreaterThanOrEqual(2);
  });
  test('npm is untouched by the switch', async () => {
    const w = world();
    w.setSignIn('off');
    const answer = await w.service.run('f1', RegistryRunRequestSchema.parse({ tool: 'npm', args: ['whoami'] }));
    expect(answer).not.toEqual({ status: 'refused', why: DOCKER_SIGN_IN_WORDS.refusedOff });
  });
});

describe('what docker is given: exact values, the anchored folder, never a terminal', () => {
  test('every environment name the channel allows carries an exact value, and the child gets those same values', async () => {
    const w = world();
    await w.service.run('f1', run(['pull', 'alpine']));
    const allowed = w.specs[0]?.environment ?? [];
    expect(allowed.map(each => each.name).sort()).toEqual(
      ['DOCKER_CONFIG', 'DOCKER_HOST', 'FY_HELPER_SOCKET', 'HOME', 'PATH'].sort(),
    );
    for (const each of allowed) {
      expect(each.value).toBeDefined();
      expect(w.commands[0]?.env?.[each.name]).toBe(each.value as string);
    }
  });
  test('docker starts in the anchored run folder, so a helper name with a slash is resolved from it and nowhere else', async () => {
    const w = world();
    await w.service.run('f1', run(['push', 'alice/app']));
    expect(w.commands[0]?.cwd).toBe(ANCHOR);
    expect(w.commands[0]?.cwd).not.toContain('/scratch/run7');
  });
  test('a channel that is not at the folder’s own socket means nothing ran', async () => {
    const w = world({
      overrides: {
        docker: {
          engine: 'unix:///var/run/docker.sock',
          client: 'fy',
          helper: async () => ({
            program: '/home/u/.local/bin/fy',
            check: { argv: [], expected: '' },
            verify: async () => true,
          }),
          username: async () => 'octocat',
          enabled: () => 'on' as const,
          channel: async () => ({
            path: '/elsewhere/h.sock' as never,
            program: PROGRAM as never,
            seal: async () => {},
            parent: () => {},
            serve: () => {},
            close: async () => {},
          }),
        },
      },
    });
    expect((await w.service.run('f1', run(['pull', 'alpine']))).status).toBe('refused');
    expect(w.commands).toEqual([]);
  });
  test('no spelling that would give docker a terminal is accepted: a tty, interactive input, plain progress or a raw log', () => {
    for (const option of [
      '-t',
      '--tty',
      '-i',
      '--interactive',
      '-it',
      '--progress=tty',
      '--progress',
      '--log-level=debug',
      '-D',
      '--debug',
    ])
      expect(refusedArgument('docker', ['pull', option, 'alpine'], 'index.docker.io')).toBeDefined();
  });
});

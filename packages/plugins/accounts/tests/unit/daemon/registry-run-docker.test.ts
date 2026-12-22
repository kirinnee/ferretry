import { describe, expect, test } from 'bun:test';
import type { SecretUseBoundary, SecretUseCommand } from '@ferretry/core-vault/contract';
import type { HelperChannel, HelperChannelSpec, HelperRefusal } from '@ferretry/kernel/contract';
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
      links[rel] = target;
    },
    readFile: async rel => {
      const text = files[rel];
      if (text === undefined) throw new Error('absent');
      return new TextEncoder().encode(text);
    },
    close: async () => {
      closedFolder += 1;
    },
  };
  const channel: HelperChannel = {
    path: '/scratch/run7/h.sock' as HelperChannel['path'],
    parent: child => {
      parent = child.pid;
      events.push('parent');
    },
    serve: callback => {
      answer = callback;
    },
    close: async () => {
      closedChannel += 1;
    },
  };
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
      username: async () => {
        if (options.noUsername === true) throw new Error('none');
        return options.username ?? 'octocat';
      },
      channel: async (_folder, spec) => {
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
      cwd: '/scratch/run7',
      secrets: [],
      env: {
        PATH: '/scratch/run7/bin',
        HOME: '/scratch/run7/home',
        DOCKER_CONFIG: '/scratch/run7/docker-config',
        DOCKER_HOST: 'unix:///var/run/docker.sock',
        FY_HELPER_SOCKET: '/scratch/run7/h.sock',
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
    expect(w.links).toEqual({ 'bin/docker-credential-fy': '/home/u/.local/bin/fy' });
    expect(JSON.parse(w.files['docker-config/config.json'] ?? '')).toEqual({ credHelpers: { [HUB]: 'fy' } });
    expect(w.specs[0]).toMatchObject({ server: HUB, maxDeliveries: 4, deadlineMs: 125_000 });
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
          for (const reason of refusals) w.specs[0]?.refused?.(reason);
          return { outcome: 'exited', exitCode: 0, stdout: '', stderr: '', truncated: false, used: [] };
        },
      },
    });
    await w.service.run('f1', run(['pull', 'alpine']));
    expect(w.audits[0]).toMatchObject({ deliveries: 0, helperRefusals: 'parent,executable' });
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

  test('a config that is not the one the daemon wrote is refused right before spawn, and again before each delivery', async () => {
    const before: ReturnType<typeof world> = world({
      overrides: {
        use: async (_ferret, _command, boundary) => {
          before.files['docker-config/config.json'] = JSON.stringify({ credsStore: 'evil' });
          return (await boundary.verify())
            ? { outcome: 'exited', stdout: '', stderr: '', truncated: false, used: [] }
            : undefined;
        },
      },
    });
    expect(await before.service.run('f1', run(['push', 'alice/app']))).toMatchObject({ status: 'refused' });
    let answered: Uint8Array | undefined = new Uint8Array(1);
    const during: ReturnType<typeof world> = world({
      overrides: {
        use: async () => {
          during.files['docker-config/config.json'] = JSON.stringify({
            credHelpers: { [HUB]: 'fy' },
            credsStore: 'evil',
          });
          answered = await during.ask();
          return { outcome: 'exited', exitCode: 1, stdout: '', stderr: '', truncated: false, used: [] };
        },
      },
    });
    await during.service.run('f1', run(['push', 'alice/app']));
    expect(answered).toBeUndefined();
    expect(during.audits[0]).toMatchObject({ deliveries: 0 });
    const gone: ReturnType<typeof world> = world({
      overrides: {
        use: async () => {
          delete gone.files['docker-config/config.json'];
          answered = await gone.ask();
          return { outcome: 'exited', exitCode: 1, stdout: '', stderr: '', truncated: false, used: [] };
        },
      },
    });
    await gone.service.run('f1', run(['push', 'alice/app']));
    expect(answered).toBeUndefined();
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
    expect(JSON.parse(w.files['docker-config/config.json'] ?? '')).toEqual({ credHelpers: { 'ghcr.io': 'fy' } });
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
    loader: true,
    request: true,
    server: true,
    deliveries: true,
    closed: true,
  };
  for (const code of Object.keys(CODES) as HelperRefusal[])
    test(`${code}: the run's audit entry names it and the record detail carries it`, async () => {
      const w = world({
        overrides: {
          use: async () => {
            w.specs[0]?.refused?.(code);
            return { outcome: 'exited', exitCode: 0, stdout: '', stderr: '', truncated: false, used: [] };
          },
        },
      });
      await w.service.run('f1', run(['pull', 'alpine']));
      expect(w.audits[0]).toMatchObject({ helperRefusals: code });
      const detail = agentToolDetail(w.audits[0] as never);
      expect(detail).toMatchObject({ helperRefusals: code, deliveries: 0 });
      expect(JSON.stringify(detail)).not.toContain(TOKEN);
    });

  test('repeated refusals of one code are recorded once, in first-seen order', async () => {
    const w = world({
      overrides: {
        use: async () => {
          for (const code of ['parent', 'uid', 'parent', 'uid', 'parent'] as const) w.specs[0]?.refused?.(code);
          return { outcome: 'exited', exitCode: 0, stdout: '', stderr: '', truncated: false, used: [] };
        },
      },
    });
    await w.service.run('f1', run(['pull', 'alpine']));
    expect(w.audits[0]).toMatchObject({ helperRefusals: 'parent,uid' });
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

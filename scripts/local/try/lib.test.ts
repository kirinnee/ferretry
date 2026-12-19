import { describe, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  linkSync,
  readFileSync,
  existsSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { copyBuiltFile } from './safe-copy.ts';
import { TRY_PAIRING_CODE_TTL_SECONDS } from '../../../packages/plugins/access/contract/pairing.ts';
import { localOnlyNotice } from '../../../packages/plugins/access/cli/shell.ts';
import {
  FORBIDDEN_DOCKER_FLAGS,
  FORBIDDEN_ENV_NAMES,
  INSTANCE_ENV_NAMES,
  REAL_LOGINS_WARNING,
  SIGN_IN_FIRST,
  loginArgs,
  loginChildEnv,
  loginDoneText,
  loginState,
  loginStateText,
  loginTerminalProblem,
  loginsLabel,
  credentialFiles,
  mountSourceProblems,
  parseLoginHarness,
  rollbackLogins,
  slotLogins,
  slotLoginsLabel,
  stagingRoot,
  tamperedText,
  touchesRealLogins,
  tryClaudeJson,
  tryCodexAuth,
  tryLoginDirs,
  tryLoginsRefusal,
  accountProblem,
  appLink,
  builtFileProblem,
  bunCacheVolume,
  exposesNixVar,
  homeProblem,
  isBunCacheVolumeName,
  mountSyntaxProblem,
  pairTerminalProblem,
  passwdHome,
  appOrigin,
  appRunTitle,
  buildContainerName,
  buildEnv,
  buildMounts,
  buildRunArgs,
  buildsAsTry,
  TRY_LINK_MINUTES,
  chooseSlot,
  claudeAccount,
  codexAccount,
  configStates,
  containerName,
  containerProblems,
  envNames,
  envProblem,
  environNames,
  execFyArgs,
  findAppRun,
  instanceEnv,
  instanceMounts,
  instanceRunArgs,
  isTryContainerName,
  applyProofFailure,
  loginIsPlainHost,
  loginPlainHostProblem,
  proofFailurePlan,
  seedsToWrite,
  mountKey,
  nixStoreDirs,
  pairHeader,
  parseAllowedAccounts,
  parseInspect,
  parsePr,
  parsePull,
  parseRuntimes,
  parseSlotFlag,
  parseSlots,
  plainText,
  printable,
  rebuildVerdict,
  refusePull,
  relayDiscovered,
  reportedHome,
  serializeSlots,
  slotBinNew,
  slotBinOld,
  slotHome,
  slotPort,
  upsertSlot,
  wasInterrupted,
  workflowUrl,
} from './lib.ts';

const paths = { userHome: '/home/u', root: '/home/u/.fy-try', slot: 2 };
const record = (pr: number, slot: number) => ({ pr, slot, created: '2026-12-10T00:00:00Z' });

describe('slot choice', () => {
  test('a PR with a slot keeps it, so its home and identity stay', () => {
    expect(chooseSlot([record(5, 0), record(9, 2)], 9)).toEqual({ kind: 'reuse', slot: 2 });
  });
  test('a new PR takes the lowest free slot', () => {
    expect(chooseSlot([record(5, 0), record(9, 2)], 7)).toEqual({ kind: 'new', slot: 1 });
    expect(chooseSlot([], 7)).toEqual({ kind: 'new', slot: 0 });
  });
  test('a fourth PR is refused and the three are named', () => {
    expect(chooseSlot([record(5, 2), record(6, 0), record(7, 1)], 8)).toEqual({
      kind: 'full',
      taken: [
        { slot: 0, pr: 6 },
        { slot: 1, pr: 7 },
        { slot: 2, pr: 5 },
      ],
    });
  });
  test('the slot table survives a round trip and drops malformed rows', () => {
    const text = serializeSlots(upsertSlot([record(5, 1)], { ...record(6, 0), sha: 'abc', appRunId: 3 }));
    expect(parseSlots(text).map(item => item.pr)).toEqual([6, 5]);
    expect(parseSlots('{"slots":[{"pr":"x","slot":0,"created":"t"},{"pr":1,"slot":9,"created":"t"}]}')).toEqual([]);
    expect(parseSlots('not json')).toEqual([]);
    expect(parseSlots(undefined)).toEqual([]);
  });
});

describe('origin, port and names', () => {
  test('one slot, one port, a home inside the slot folder', () => {
    expect(slotPort(2)).toBe(7602);
    expect(slotHome(paths.root, 2)).toBe('/home/u/.fy-try/2/home');
  });
  test('the bare link is the per-PR Pages alias and carries no secret', () => {
    expect(appOrigin(3100)).toBe('https://try-pr-3100.ferretry-try.pages.dev');
    expect(appLink(3100)).toBe('https://try-pr-3100.ferretry-try.pages.dev/');
  });
  test('a PR number is whole and positive', () => {
    expect(parsePr('3100')).toBe(3100);
    for (const bad of ['0', '-1', '1.5', '12a', '', ' 3', undefined]) expect(parsePr(bad)).toBeUndefined();
  });
});

const profile = '/nix/store/p-profile/bin';
const baseMounts = [
  '/nix/store -> /nix/store ro',
  '/home/u/.fy-try/2/bin -> /fy/bin ro',
  '/home/u/.fy-try/2/home -> /home/u/.ferretry rw',
];
// the default: the dedicated try logins, same destinations as the real ones
const exactMounts = [
  ...baseMounts,
  '/home/u/.fy-try/logins/claude/.claude -> /home/u/.claude rw',
  '/home/u/.fy-try/logins/codex -> /home/u/.codex rw',
  '/home/u/.fy-try/logins/claude/.claude.json -> /home/u/.claude.json rw',
];
// `--real-logins`: the owner's own homes, as before
const realMounts = [
  ...baseMounts,
  '/home/u/.claude -> /home/u/.claude rw',
  '/home/u/.codex -> /home/u/.codex rw',
  '/home/u/.claude.json -> /home/u/.claude.json rw',
];

describe('the instance container', () => {
  const args = instanceRunArgs(paths, profile);
  test('it holds exactly six environment names, none from the caller', () => {
    const env = instanceEnv(paths, profile);
    expect(Object.keys(env).sort()).toEqual([...INSTANCE_ENV_NAMES].sort());
    expect(env.PATH).toBe('/fy/bin:/nix/store/p-profile/bin:/usr/bin:/bin');
    expect(env.HOME).toBe('/home/u');
    expect(env.FY_HOME).toBe('/home/u/.ferretry');
    expect(env.FY_PORT).toBe('7602');
    expect(env.FY_TRY_SLOT).toBe('2');
    const passed = args.filter(arg => arg.startsWith('--env=')).map(arg => arg.slice(6).split('=')[0]);
    expect(passed.sort()).toEqual([...INSTANCE_ENV_NAMES].sort());
  });
  test('the mount list is exactly the allowed set and nothing else of the home', () => {
    expect(instanceMounts(paths).map(mountKey).sort()).toEqual([...exactMounts].sort());
    const mounted = args.filter(arg => arg.startsWith('--mount=')).length;
    expect(mounted).toBe(exactMounts.length);
    // the user's home itself, ssh, the allowlist and the other slots are never a source
    for (const mount of instanceMounts(paths)) {
      expect(mount.src).not.toBe('/home/u');
      expect(mount.src).not.toContain('.ssh');
      expect(mount.src).not.toBe('/home/u/.fy-try');
      expect(mount.src).not.toContain('docker.sock');
    }
    // only the tools, and the slot's binaries, are read-only; the three logins and the home are not
    expect(
      instanceMounts(paths)
        .filter(mount => mount.readOnly)
        .map(mount => mount.dst),
    ).toEqual(['/nix/store', '/fy/bin']);
  });
  test('the forbidden flags never appear in any argv', () => {
    const everything = [
      ...args,
      ...buildRunArgs(2, 3100, '/t', ['/nix/store/x/bin'], '1765000000'),
      ...execFyArgs(2, ['pair'], { stdin: true, tty: true }),
    ];
    for (const flag of FORBIDDEN_DOCKER_FLAGS) {
      expect(everything.some(arg => arg === flag || arg.startsWith(`${flag}=`))).toBe(false);
    }
    expect(everything.some(arg => arg.includes('docker.sock'))).toBe(false);
    expect(everything.some(arg => arg.startsWith('--publish') || arg.startsWith('--privileged'))).toBe(false);
  });
  test('it carries the limits, the user, the init and the bridge network', () => {
    for (const wanted of [
      '--init',
      '--user=1000:1000',
      '--restart=no',
      '--network=bridge',
      '--memory=8g',
      '--memory-swap=8g',
      '--pids-limit=4096',
      '--cpu-shares=256',
      '--name=fy-try-2',
      '--detach',
    ]) {
      expect(args).toContain(wanted);
    }
    expect(args.slice(-2)).toEqual(['fy-try-base', '/fy/bin/fyd']);
  });
  test('an fy call is a docker exec by exact name with only FY_URL added', () => {
    const exec = execFyArgs(2, ['config', 'status', '--json'], { stdin: false, tty: false });
    expect(exec).toEqual([
      'exec',
      '--env=FY_URL=http://127.0.0.1:7602',
      'fy-try-2',
      '/fy/bin/fy',
      'config',
      'status',
      '--json',
    ]);
    expect(execFyArgs(2, ['pair'], { stdin: true, tty: true }).slice(0, 3)).toEqual(['exec', '--interactive', '--tty']);
  });
  test('only our two container names may be acted on', () => {
    for (const ok of ['fy-try-0', 'fy-try-2', 'fy-try-build-1']) expect(isTryContainerName(ok)).toBe(true);
    for (const bad of [
      'fy-try-3',
      'fy-try-',
      'fy-try-*',
      'fy-try-10',
      'xfy-try-1',
      'fy-try-1 ',
      'fy-try-build-',
      'other',
      '',
    ])
      expect(isTryContainerName(bad)).toBe(false);
    expect(isTryContainerName(containerName(1))).toBe(true);
    expect(isTryContainerName(buildContainerName(1))).toBe(true);
  });
});

describe('the build container', () => {
  const tools = ['/nix/store/a-bun/bin', '/nix/store/b-jq/bin'];
  const args = buildRunArgs(2, 3100, '/home/u/.fy-try/build/pr-3100', tools, '1765000000');
  test('the compile gets the origin, one target and the toolchain, with nothing of the caller', () => {
    expect(buildEnv(3100, tools, '1765000000')).toEqual({
      HOME: '/tmp/home',
      LANG: 'C.UTF-8',
      PATH: '/nix/store/a-bun/bin:/nix/store/b-jq/bin:/usr/bin:/bin',
      FY_HOSTED_APP_ORIGIN: 'https://try-pr-3100.ferretry-try.pages.dev',
      COMPILE_TARGETS: 'linux-x64-baseline',
      FY_CI_SETUP_DONE: '1',
      FY_BUILD_TIME: '1765000000',
      BUN_INSTALL_CACHE_DIR: '/cache',
    });
  });
  test('it sees the toolchain read-only, the one tree and the cache volume, and nothing of the home', () => {
    expect(buildMounts('/t').map(mountKey)).toEqual(['/nix/store -> /nix/store ro', '/t -> /src rw']);
    expect(args).toContain('--mount=type=volume,src=fy-try-bun-cache-3100,dst=/cache');
    expect(args.filter(arg => arg.startsWith('--mount=')).length).toBe(3);
    expect(args.join(' ')).not.toContain('.claude');
    expect(args.join(' ')).not.toContain('.fy-try/allowed');
  });
  test('it is throwaway, capped and on the bridge network, named by its exact name', () => {
    for (const wanted of [
      '--rm',
      '--init',
      '--user=1000:1000',
      '--network=bridge',
      '--memory=8g',
      '--memory-swap=8g',
      '--pids-limit=4096',
      '--name=fy-try-build-2',
      '--workdir=/src',
    ]) {
      expect(args).toContain(wanted);
    }
    expect(args).not.toContain('--detach');
    expect(args.slice(-4)).toEqual([
      'fy-try-base',
      'bash',
      '-c',
      'mkdir -p "$HOME" && exec bash scripts/release/compile.sh',
    ]);
  });
  test('the toolchain is the /nix/store entries of the trusted shell PATH, once each', () => {
    expect(
      nixStoreDirs('/nix/store/a/bin:/usr/bin:/nix/store/b/bin:/nix/store/a/bin:/home/u/bin:/nix/storeX/bin\n'),
    ).toEqual(['/nix/store/a/bin', '/nix/store/b/bin']);
    expect(nixStoreDirs('')).toEqual([]);
  });
});

describe('what docker says about a container', () => {
  const inspect = (patch: Record<string, unknown> = {}, host: Record<string, unknown> = {}, mounts?: unknown[]) => [
    {
      State: { Running: true },
      Config: {
        User: '1000:1000',
        Env: Object.entries(instanceEnv(paths, profile)).map(([name, value]) => `${name}=${value}`),
      },
      HostConfig: {
        Privileged: false,
        NetworkMode: 'bridge',
        PortBindings: {},
        PublishAllPorts: false,
        CapAdd: null,
        SecurityOpt: null,
        Devices: [],
        Init: true,
        RestartPolicy: { Name: 'no' },
        Memory: 8 * 1024 ** 3,
        MemorySwap: 8 * 1024 ** 3,
        PidsLimit: 4096,
        CpuShares: 256,
        ...host,
      },
      Mounts:
        mounts ??
        instanceMounts(paths).map(mount => ({
          Type: 'bind',
          Source: mount.src,
          Destination: mount.dst,
          RW: !mount.readOnly,
        })),
      ...patch,
    },
  ];
  const problems = (value: unknown) => {
    const facts = parseInspect(value);
    return facts === undefined ? ['unparsed'] : containerProblems(facts, paths, profile);
  };
  test('the container we start passes', () => {
    expect(problems(inspect())).toEqual([]);
  });
  test('each way it could be wider is named', () => {
    expect(problems(inspect({}, { Privileged: true }))[0]).toContain('privileged');
    expect(problems(inspect({}, { NetworkMode: 'host' }))[0]).toContain('host');
    expect(problems(inspect({}, { PortBindings: { '80/tcp': [{ HostPort: '80' }] } }))[0]).toContain('publishes');
    expect(problems(inspect({}, { CapAdd: ['SYS_ADMIN'] }))[0]).toContain('capabilities');
    expect(problems(inspect({ Config: { User: 'root', Env: [] } })).some(text => text.includes('root'))).toBe(true);
    expect(problems(inspect({}, { Memory: 0 })).some(text => text.includes('memory'))).toBe(true);
    expect(problems(inspect({ State: { Running: false } }))[0]).toContain('not running');
  });
  test('a docker socket or any extra mount is refused', () => {
    const extra = [
      ...instanceMounts(paths).map(mount => ({ Source: mount.src, Destination: mount.dst, RW: !mount.readOnly })),
      { Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock', RW: true },
    ];
    const found = problems(inspect({}, {}, extra));
    expect(found.some(text => text.includes('docker socket'))).toBe(true);
    expect(found.some(text => text.includes('exactly the allowed set'))).toBe(true);
    const home = instanceMounts(paths).map(mount => ({
      Source: mount.src,
      Destination: mount.dst,
      RW: !mount.readOnly,
    }));
    home.push({ Source: '/home/u', Destination: '/home/u', RW: true });
    expect(problems(inspect({}, {}, home)).some(text => text.includes('exactly the allowed set'))).toBe(true);
    // a mount that is rw where it must be ro is not the allowed set either
    const rw = instanceMounts(paths).map(mount => ({ Source: mount.src, Destination: mount.dst, RW: true }));
    expect(problems(inspect({}, {}, rw)).some(text => text.includes('exactly the allowed set'))).toBe(true);
  });
  test('a login variable in the environment is a problem, and so is a missing name', () => {
    const names = ['HOME', 'LANG', 'PATH', 'FY_HOME', 'FY_PORT', 'FY_TRY_SLOT'];
    expect(envProblem(names)).toBeUndefined();
    expect(envProblem([...names, 'CLAUDE_CONFIG_DIR'])).toContain('CLAUDE_CONFIG_DIR');
    expect(envProblem([...names, 'FY_SESSION_TOKEN'])).toContain('FY_SESSION_TOKEN');
    expect(envProblem(['HOME'])).toContain('not');
    expect(envNames(['A=1', 'B=x=y', ''])).toEqual(['A', 'B']);
    expect(environNames('HOME=/h\0PATH=/p\0')).toEqual(['HOME', 'PATH']);
    for (const name of FORBIDDEN_ENV_NAMES) expect(names).not.toContain(name);
  });
  test('an answer that is not one container parses to nothing', () => {
    expect(parseInspect([])).toBeUndefined();
    expect(parseInspect({})).toBeUndefined();
    expect(parseInspect(undefined)).toBeUndefined();
  });
});

describe('the pull request', () => {
  const open = {
    state: 'open',
    title: 't',
    base: { ref: 'rebuild/5.0-after' },
    head: { sha: 'h1', repo: { full_name: 'kirinnee/ferretry' } },
    merge_commit_sha: 'm1',
    mergeable: true,
  };
  test('an open PR into the base with a merge commit builds', () => {
    const pull = parsePull(open);
    expect(pull && refusePull(7, pull)).toBeUndefined();
  });
  test('each way it cannot build says why', () => {
    const say = (patch: object) => {
      const pull = parsePull({ ...open, ...patch });
      return pull === undefined ? 'unparsed' : refusePull(7, pull);
    };
    expect(say({ state: 'closed' })).toContain('closed');
    expect(say({ base: { ref: 'main' } })).toContain('main');
    expect(say({ merge_commit_sha: null, mergeable: false })).toContain('conflicts');
    expect(say({ merge_commit_sha: null, mergeable: null })).toContain('computing');
    expect(parsePull({ nothing: true })).toBeUndefined();
  });
  test('a fork PR is never built, and the sentence says why', () => {
    const say = (head: unknown) => {
      const pull = parsePull({ ...open, head });
      return pull === undefined ? 'unparsed' : refusePull(7, pull);
    };
    expect(say({ sha: 'h1', repo: { full_name: 'stranger/ferretry' } })).toContain(
      'a fork PR is never built on this box',
    );
    // a lookalike name is another repository
    expect(say({ sha: 'h1', repo: { full_name: 'kirinnee/ferretry-evil' } })).toContain('never built');
    expect(say({ sha: 'h1', repo: { full_name: 'Kirinnee/Ferretry' } })).toContain('never built');
    // a deleted fork has no head repository: refused, not waved through
    expect(say({ sha: 'h1', repo: null })).toContain('never built');
    expect(say({ sha: 'h1' })).toContain('never built');
    expect(say({ sha: 'h1', repo: { full_name: 'kirinnee/ferretry' } })).toBeUndefined();
  });
  test('the fork check comes before every other sentence', () => {
    const pull = parsePull({ ...open, state: 'closed', head: { sha: 'h1', repo: { full_name: 'x/y' } } });
    expect(pull && refusePull(7, pull)).toContain('never built');
  });
});

describe('the personal-login proof', () => {
  const allowed = parseAllowedAccounts('Me@Example.com\n# note\n\nother@example.com\n');
  test('the allowlist is compared without case and without comments', () => {
    expect(allowed.has('me@example.com')).toBe(true);
    expect(allowed.has('# note')).toBe(false);
  });
  test('an allowed personal account passes', () => {
    expect(accountProblem({ email: 'ME@example.com', organization: "Me's Org" }, allowed)).toBeUndefined();
  });
  test('each refusal has its own code, and none carries the address', () => {
    expect(accountProblem({ email: undefined }, allowed)).toBe('unreadable');
    expect(accountProblem({ email: 'stranger@example.com' }, allowed)).toBe('not-allowed');
    expect(accountProblem({ email: 'x@liftoff.ai' }, new Set(['x@liftoff.ai']))).toBe('liftoff-address');
    expect(accountProblem({ email: 'x@liftoff.io' }, new Set(['x@liftoff.io']))).toBe('liftoff-address');
    expect(accountProblem({ email: 'X@Eng.Liftoff.io' }, new Set(['x@eng.liftoff.io']))).toBe('liftoff-address');
    expect(accountProblem({ email: 'liftoff@example.com' }, new Set(['liftoff@example.com']))).toBeUndefined();
    expect(accountProblem({ email: 'me@example.com', organization: 'LiftOff Inc' }, allowed)).toBe(
      'liftoff-organization',
    );
  });
  test('claude reads oauthAccount; codex reads only the id_token email claim', () => {
    expect(claudeAccount({ oauthAccount: { emailAddress: 'a@b.c', organizationName: 'o' } })).toEqual({
      email: 'a@b.c',
      organization: 'o',
    });
    expect(claudeAccount({})).toEqual({ email: undefined, organization: undefined });
    const payload = Buffer.from(JSON.stringify({ email: 'c@d.e', other: 1 })).toString('base64url');
    expect(codexAccount({ tokens: { id_token: `h.${payload}.s` } })).toEqual({ email: 'c@d.e' });
    expect(codexAccount({ tokens: { id_token: 'garbage' } })).toEqual({ email: undefined });
    expect(codexAccount({})).toEqual({ email: undefined });
  });
  test('a login is plain host only when it says nothing but the harness and store: host', () => {
    expect(loginIsPlainHost('# yaml-language-server: $schema=x\n\nharness: codex\nstore: host\n')).toBe(true);
    expect(loginIsPlainHost('harness: codex\nstore: host\nhome: /elsewhere\n')).toBe(false);
    expect(loginIsPlainHost('harness: codex\nstore: ferretry\n')).toBe(false);
    expect(loginIsPlainHost('harness: codex\nstore: host\nenv:\n  CODEX_HOME: /x\n')).toBe(false);
  });
  test("the owner's own host logins still pass: pool and label do not change where the credential comes from", () => {
    expect(loginIsPlainHost('harness: claude-code\nstore: host\npool: work\n')).toBe(true);
    expect(loginIsPlainHost('harness: codex\nstore: host\nlabel: Me\npool: work\n')).toBe(true);
    expect(loginPlainHostProblem('harness: codex\nstore: host\npool: work\n')).toBeUndefined();
  });
  test('what can change the credential source is refused, and the sentence names the key and what is allowed', () => {
    for (const bad of [
      'home: /x',
      'path: /x',
      'env:\n  CODEX_HOME: /x',
      'budget:\n  daily: 1',
      'disabled:\n  reason: x',
      'disabled: false',
    ]) {
      expect(loginIsPlainHost(`harness: codex\nstore: host\npool: work\n${bad}\n`)).toBe(false);
    }
    const sentence = loginPlainHostProblem('harness: codex\nstore: host\nhome: /x\n') ?? '';
    expect(sentence).toContain('home');
    expect(sentence).toContain('allowed: harness, store, pool, label');
    expect(loginPlainHostProblem('harness: codex\nstore: ferretry\npool: work\n')).toContain('store: host');
    expect(loginIsPlainHost('harness: codex\nstore: host\nstore: host\n')).toBe(false);
    expect(loginIsPlainHost('')).toBe(false);
  });
  test('a rebuild seeds only the config that is not already in effect', () => {
    const files = ['gate.yaml', 'limits.yaml'];
    expect(seedsToWrite(false, () => true, files)).toEqual(files);
    expect(seedsToWrite(true, () => true, files)).toEqual([]);
    expect(seedsToWrite(true, file => file === 'gate.yaml', files)).toEqual(['limits.yaml']);
    expect(seedsToWrite(true, () => false, files)).toEqual(files);
  });
  test('a rebuild with config files already on disk leaves them byte-identical, whatever the status said', () => {
    const home = mkdtempSync(join(tmpdir(), 'fy-try-seed-'));
    try {
      mkdirSync(join(home, 'config'));
      const gate = 'owner: edited\n# held, broken, garbled: it does not matter\n';
      const limits = '\u0000not yaml at all';
      writeFileSync(join(home, 'config', 'gate.yaml'), gate);
      writeFileSync(join(home, 'config', 'limits.yaml'), limits);
      const wanted = seedsToWrite(true, file => existsSync(join(home, 'config', file)), ['gate.yaml', 'limits.yaml']);
      expect(wanted).toEqual([]);
      expect(readFileSync(join(home, 'config', 'gate.yaml'), 'utf8')).toBe(gate);
      expect(readFileSync(join(home, 'config', 'limits.yaml'), 'utf8')).toBe(limits);
      // Only a missing one is written, and the other is still the owner's.
      rmSync(join(home, 'config', 'limits.yaml'));
      expect(seedsToWrite(true, file => existsSync(join(home, 'config', file)), ['gate.yaml', 'limits.yaml'])).toEqual([
        'limits.yaml',
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  test('runtimes are read down to the login they use', () => {
    const list = parseRuntimes({
      runtimes: [
        {
          name: 'claude-default',
          harness: 'claude-code',
          credential: { id: 'claude-you', store: 'host' },
          launch: { available: true },
        },
      ],
    });
    expect(list).toEqual([
      { name: 'claude-default', harness: 'claude-code', loginId: 'claude-you', store: 'host', launchable: true },
    ]);
    expect(parseRuntimes({})).toEqual([]);
  });
});

describe('what the daemon says', () => {
  test("the home is the config folder's parent", () => {
    expect(reportedHome({ directory: '/h/home/config' })).toBe('/h/home');
    expect(reportedHome({ directory: '/h/home' })).toBeUndefined();
  });
  test('config states are keyed by file', () => {
    expect(
      configStates({
        files: [
          { path: 'gate.yaml', state: 'ok' },
          { path: 'limits.yaml', state: 'held' },
        ],
      }),
    ).toEqual({
      'gate.yaml': 'ok',
      'limits.yaml': 'held',
    });
  });
  test('a pairing screen names the rendezvous only when the relay was discovered', () => {
    expect(
      relayDiscovered('it can redeem this link through the rendezvous at https://r.example.dev, which observes'),
    ).toBe(true);
    expect(relayDiscovered('this link works on this machine only')).toBe(false);
  });
});

describe('the relay gate is pinned to the real pairing screen', () => {
  const RELAY = 'https://relay.example.dev';
  test('the access CLI names the rendezvous only when it discovered one', () => {
    expect(relayDiscovered(localOnlyNotice('http://127.0.0.1:7601', RELAY).audience)).toBe(true);
    expect(relayDiscovered(localOnlyNotice('http://127.0.0.1:7601').audience)).toBe(false);
    expect(relayDiscovered(localOnlyNotice('http://127.0.0.1:7601').remedy)).toBe(false);
  });
});

describe('the app run', () => {
  const run = (id: number, title: string, at: string) => ({
    databaseId: id,
    displayTitle: title,
    createdAt: at,
    url: `https://github.com/x/actions/runs/${id}`,
  });
  const started = Date.parse('2026-12-10T10:00:00Z');
  test('only a run titled exactly "try PR <n>" is taken', () => {
    const listed = [
      run(1, 'try PR 12', '2026-12-10T10:00:05Z'),
      run(2, 'try PR 120', '2026-12-10T10:00:06Z'),
      run(3, 'pwa-pages-try', '2026-12-10T10:00:07Z'),
    ];
    expect(findAppRun(listed, 12, started)?.databaseId).toBe(1);
    expect(findAppRun(listed, 1, started)).toBeUndefined();
    expect(appRunTitle(12)).toBe('try PR 12');
  });
  test("another PR's fresh run, or an older run of this PR, is never adopted", () => {
    expect(findAppRun([run(5, 'try PR 99', '2026-12-10T10:00:05Z')], 12, started)).toBeUndefined();
    expect(findAppRun([run(6, 'try PR 12', '2026-12-10T09:00:00Z')], 12, started)).toBeUndefined();
    expect(findAppRun([], 12, started)).toBeUndefined();
  });
  test('the newest matching run wins', () => {
    const listed = [run(7, 'try PR 12', '2026-12-10T10:00:05Z'), run(8, 'try PR 12', '2026-12-10T10:00:30Z')];
    expect(findAppRun(listed, 12, started)?.databaseId).toBe(8);
  });
  test('the failure sentence points at the workflow', () => {
    expect(workflowUrl()).toBe('https://github.com/kirinnee/ferretry/actions/workflows/pwa-pages-try.yaml');
  });
});

describe('command-line and terminal hygiene', () => {
  test('--slot takes 0 to 2 only', () => {
    expect(['--slot=0', '--slot=1', '--slot=2'].map(parseSlotFlag)).toEqual([0, 1, 2]);
    expect(['--slot=3', '--slot=9', '--slot=', '--slot=10', '--slot=-1', '--slot=a'].map(parseSlotFlag)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
  test('a title loses C0 and C1 control characters, escape sequences included', () => {
    expect(printable('fix \u001b[2J\u001b[3Jthe \u0007bell\u0085 \u009b31m \u007fok\r\n')).toBe(
      'fix [2J[3Jthe bell 31m ok',
    );
    expect(printable('plain title ünïcode')).toBe('plain title ünïcode');
  });
  test('the pairing header prints a title without controls', () => {
    const header = pairHeader(7, 'evil \u001b]0;x\u0007 title', 'a'.repeat(40));
    expect(header).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u);
    expect(header).toContain('PR 7 · evil ]0;x title');
  });
  test('a rebuild is made beside the live bin, never over it', () => {
    expect(slotBinNew('/r', 1)).toBe('/r/1/bin.new');
    expect(slotBinOld('/r', 1)).toBe('/r/1/bin.old');
  });
});

describe('status', () => {
  test('a rebuild is needed exactly when the commits differ', () => {
    expect(rebuildVerdict('aaaaaaaa1', 'aaaaaaaa1')).toBe('built aaaaaaa (current)');
    expect(rebuildVerdict('aaaaaaaa1', 'bbbbbbbb2')).toContain('rebuild needed');
    expect(rebuildVerdict(undefined, 'b')).toBe('not built yet');
  });
  test('a pairing screen ended by Ctrl-C is told from a refusal', () => {
    expect(wasInterrupted(130, undefined)).toBe(true);
    expect(wasInterrupted(143, undefined)).toBe(true);
    expect(wasInterrupted(1, 'SIGINT')).toBe(true);
    expect(wasInterrupted(1, undefined)).toBe(false);
    expect(wasInterrupted(0, undefined)).toBe(false);
  });
});

describe('r2: the nix-daemon socket, steered paths, links in the build tree, the pairing terminal', () => {
  test('no container mounts /nix itself: only /nix/store, so /nix/var (the daemon socket) is not there', () => {
    for (const mount of [...instanceMounts(paths), ...buildMounts('/t')]) {
      expect(exposesNixVar(mount)).toBe(false);
      expect(mount.src === '/nix' || mount.dst === '/nix').toBe(false);
    }
    expect(instanceMounts(paths)[0]).toEqual({ src: '/nix/store', dst: '/nix/store', readOnly: true });
    expect(buildMounts('/t')[0]).toEqual({ src: '/nix/store', dst: '/nix/store', readOnly: true });
  });
  test('a mount that exposes /nix/var, /nix or / is a problem of the container', () => {
    for (const src of ['/nix', '/nix/', '/nix/var', '/nix/var/nix/daemon-socket', '/']) {
      expect(exposesNixVar({ src, dst: '/x', readOnly: true })).toBe(true);
      expect(exposesNixVar({ src: '/x', dst: src, readOnly: true })).toBe(true);
    }
    expect(exposesNixVar({ src: '/nix/store', dst: '/nix/store', readOnly: true })).toBe(false);
    const wide = [...instanceMounts(paths).slice(1), { src: '/nix', dst: '/nix', readOnly: true }].map(mount => ({
      Source: mount.src,
      Destination: mount.dst,
      RW: !mount.readOnly,
    }));
    const facts = parseInspect([
      {
        State: { Running: true },
        Config: { User: '1000:1000', Env: [] },
        HostConfig: { Init: true, NetworkMode: 'bridge', RestartPolicy: { Name: 'no' } },
        Mounts: wide,
      },
    ]);
    expect(facts).toBeDefined();
    expect(containerProblems(facts!, paths, profile).some(text => text.includes('/nix/var'))).toBe(true);
  });
  test('the bun cache volume is one per PR, and only that shape may be removed', () => {
    expect(bunCacheVolume(3109)).toBe('fy-try-bun-cache-3109');
    expect(bunCacheVolume(1)).not.toBe(bunCacheVolume(2));
    expect(isBunCacheVolumeName('fy-try-bun-cache-3109')).toBe(true);
    for (const bad of [
      'fy-try-bun-cache',
      'fy-try-bun-cache-',
      'fy-try-bun-cache-0',
      'fy-try-bun-cache-1 2',
      'other',
      'fy-try-bun-cache-*',
    ])
      expect(isBunCacheVolumeName(bad)).toBe(false);
  });
  test('a path with a comma or an equals sign cannot become a mount key', () => {
    const bad = { src: '/home/u,x/.claude', dst: '/home/u/.claude', readOnly: false };
    expect(mountSyntaxProblem(bad)).toContain('comma');
    expect(mountSyntaxProblem({ src: '/a=b', dst: '/c', readOnly: false })).toBeDefined();
    expect(mountSyntaxProblem({ src: '/a', dst: '/c,readonly=false', readOnly: false })).toBeDefined();
    expect(mountSyntaxProblem({ src: '/a/b', dst: '/c', readOnly: false })).toBeUndefined();
    expect(() => instanceRunArgs({ ...paths, userHome: '/home/u,x' }, profile)).toThrow('comma');
    expect(() => buildRunArgs(2, 3100, '/t,u', ['/nix/store/x/bin'], '1')).toThrow('comma');
  });
  test('the home must be uid 1000 passwd home', () => {
    const passwd = 'root:x:0:0::/root:/bin/sh\nkirin:x:1000:1000::/home/kirin:/usr/bin/zsh\n';
    expect(passwdHome(passwd, 1000)).toBe('/home/kirin');
    expect(passwdHome(passwd, 5)).toBeUndefined();
    expect(homeProblem('/home/kirin', passwd)).toBeUndefined();
    expect(homeProblem('/tmp/evil', passwd)).toContain('HOME');
    expect(homeProblem('/home/kirin', 'root:x:0:0::/root:/bin/sh\n')).toContain('no line');
  });
  test('only a plain file with one name may be copied', () => {
    expect(builtFileProblem({ regular: true, symlink: false, nlink: 1 }, 'f')).toBeUndefined();
    expect(builtFileProblem({ regular: false, symlink: true, nlink: 1 }, 'f')).toContain('symbolic link');
    expect(builtFileProblem({ regular: false, symlink: false, nlink: 1 }, 'f')).toContain('regular file');
    expect(builtFileProblem({ regular: true, symlink: false, nlink: 2 }, 'f')).toContain('hard links');
  });
  test('pair needs a terminal on both ends', () => {
    expect(pairTerminalProblem(true, true)).toBeUndefined();
    expect(pairTerminalProblem(true, false)).toContain("owner's terminal");
    expect(pairTerminalProblem(false, true)).toContain("owner's terminal");
    expect(pairTerminalProblem(false, false)).toBeDefined();
  });
});

describe('r2: copying what the PR build wrote', () => {
  const made = (): { tree: string; bin: string; out: string; clean: () => void } => {
    const tree = mkdtempSync(join(tmpdir(), 'fy-try-copy-'));
    const bin = join(tree, 'dist', 'bin');
    mkdirSync(bin, { recursive: true });
    const out = mkdtempSync(join(tmpdir(), 'fy-try-out-'));
    return {
      tree,
      bin,
      out,
      clean: () => {
        rmSync(tree, { recursive: true, force: true });
        rmSync(out, { recursive: true, force: true });
      },
    };
  };
  test('a regular file is copied, executable', () => {
    const t = made();
    try {
      writeFileSync(join(t.bin, 'fy-linux-x64-baseline'), 'BYTES');
      expect(copyBuiltFile(t.tree, join(t.bin, 'fy-linux-x64-baseline'), join(t.out, 'fy'))).toBeUndefined();
      expect(readFileSync(join(t.out, 'fy'), 'utf8')).toBe('BYTES');
    } finally {
      t.clean();
    }
  });
  test('a symlinked output is refused and its target never copied', () => {
    const t = made();
    try {
      const secret = join(t.out, 'secret');
      writeFileSync(secret, 'SECRET');
      symlinkSync(secret, join(t.bin, 'fy-linux-x64-baseline'));
      const refused = copyBuiltFile(t.tree, join(t.bin, 'fy-linux-x64-baseline'), join(t.out, 'fy'));
      expect(refused).toContain('symbolic link');
      expect(existsSync(join(t.out, 'fy'))).toBe(false);
    } finally {
      t.clean();
    }
  });
  test('a FIFO output is refused without hanging', () => {
    const t = made();
    try {
      const fifo = join(t.bin, 'fy-linux-x64-baseline');
      expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
      const refused = copyBuiltFile(t.tree, fifo, join(t.out, 'fy'));
      expect(refused).toContain('regular file');
      expect(existsSync(join(t.out, 'fy'))).toBe(false);
    } finally {
      t.clean();
    }
  });
  test('a hard link to a file outside the build is refused', () => {
    const t = made();
    try {
      const other = join(t.out, 'theirs');
      writeFileSync(other, 'THEIRS');
      linkSync(other, join(t.bin, 'fy-linux-x64-baseline'));
      const refused = copyBuiltFile(t.tree, join(t.bin, 'fy-linux-x64-baseline'), join(t.out, 'fy'));
      expect(refused).toContain('hard links');
      expect(existsSync(join(t.out, 'fy'))).toBe(false);
    } finally {
      t.clean();
    }
  });
  test('a dist folder that is a link out of the tree is refused, and a missing file is said', () => {
    const t = made();
    try {
      rmSync(join(t.tree, 'dist'), { recursive: true, force: true });
      mkdirSync(join(t.out, 'elsewhere', 'bin'), { recursive: true });
      writeFileSync(join(t.out, 'elsewhere', 'bin', 'fy-linux-x64-baseline'), 'X');
      symlinkSync(join(t.out, 'elsewhere'), join(t.tree, 'dist'));
      const refused = copyBuiltFile(t.tree, join(t.tree, 'dist', 'bin', 'fy-linux-x64-baseline'), join(t.out, 'fy'));
      expect(refused).toContain('dist/bin');
      expect(copyBuiltFile(t.tree, join(t.tree, 'nope'), join(t.out, 'fy'))).toContain('did not produce');
    } finally {
      t.clean();
    }
  });
});

describe('try logins: the mounts, the slot record, the login child', () => {
  const home = '/home/u';
  test('default mounts hold no real home, and nothing under or around one', () => {
    for (const mount of instanceMounts(paths)) expect(touchesRealLogins(mount.src, home)).toBe(false);
    expect(instanceMounts(paths).map(mountKey).sort()).toEqual([...exactMounts].sort());
    const sources = instanceMounts(paths).map(mount => mount.src);
    for (const real of ['/home/u/.claude', '/home/u/.codex', '/home/u/.claude.json'])
      expect(sources).not.toContain(real);
    // the argv follows the same set
    const args = instanceRunArgs(paths, profile);
    expect(args.filter(arg => arg.startsWith('--mount=')).length).toBe(exactMounts.length);
    expect(args.some(arg => arg.includes('src=/home/u/.claude'))).toBe(false);
  });
  test("real mode has the owner's homes exactly as before", () => {
    expect(instanceMounts(paths, 'real').map(mountKey).sort()).toEqual([...realMounts].sort());
    const args = instanceRunArgs(paths, profile, 'real');
    expect(args).toContain('--mount=type=bind,src=/home/u/.claude,dst=/home/u/.claude');
    expect(args).toContain('--mount=type=bind,src=/home/u/.codex,dst=/home/u/.codex');
    expect(args).toContain('--mount=type=bind,src=/home/u/.claude.json,dst=/home/u/.claude.json');
  });
  test('what counts as touching a real home', () => {
    for (const src of [
      '/home/u/.claude',
      '/home/u/.claude/',
      '/home/u/.codex/sessions',
      '/home/u/.claude.json',
      '/home/u',
      '/home/u/',
      '/',
    ])
      expect(touchesRealLogins(src, home)).toBe(true);
    for (const src of ['/home/u/.claude-other', '/home/u/.fy-try/logins/codex', '/home/u/.fy-try/2/home', '/nix/store'])
      expect(touchesRealLogins(src, home)).toBe(false);
  });
  test('containerProblems refuses a real-home mount in try mode, and accepts it in real mode', () => {
    const facts = (mounts: readonly { src: string; dst: string; readOnly: boolean }[]) =>
      parseInspect([
        {
          State: { Running: true },
          Config: { User: '1000:1000', Env: Object.entries(instanceEnv(paths, profile)).map(([n, v]) => `${n}=${v}`) },
          HostConfig: {
            Init: true,
            NetworkMode: 'bridge',
            RestartPolicy: { Name: 'no' },
            Memory: 8 * 1024 ** 3,
            MemorySwap: 8 * 1024 ** 3,
            PidsLimit: 4096,
            CpuShares: 256,
          },
          Mounts: mounts.map(mount => ({
            Type: 'bind',
            Source: mount.src,
            Destination: mount.dst,
            RW: !mount.readOnly,
          })),
        },
      ])!;
    expect(containerProblems(facts(instanceMounts(paths)), paths, profile)).toEqual([]);
    expect(containerProblems(facts(instanceMounts(paths, 'real')), paths, profile, 'real')).toEqual([]);
    const realInTry = containerProblems(facts(instanceMounts(paths, 'real')), paths, profile);
    expect(realInTry.some(text => text.includes('real ~/.claude'))).toBe(true);
    // a try-mode container whose try home was swapped for the real one is refused by the exact set too
    const swapped = instanceMounts(paths).map(mount =>
      mount.dst === '/home/u/.claude' ? { ...mount, src: '/home/u/.claude' } : mount,
    );
    expect(containerProblems(facts(swapped), paths, profile).some(text => text.includes('real ~/.claude'))).toBe(true);
    // and the other way: a real-mode flag cannot hide a container that holds the try set
    expect(
      containerProblems(facts(instanceMounts(paths)), paths, profile, 'real').some(text => text.includes('exactly')),
    ).toBe(true);
  });
  test('the slot record round-trips the mode; a record without it is a real-login slot', () => {
    const text = serializeSlots(
      upsertSlot([{ ...record(5, 1), logins: 'real' }], { ...record(6, 0), logins: 'try', sha: 'a' }),
    );
    const read = parseSlots(text);
    expect(read.map(item => [item.pr, item.logins])).toEqual([
      [6, 'try'],
      [5, 'real'],
    ]);
    expect(parseSlots('{"slots":[{"pr":1,"slot":0,"created":"t","logins":"bogus"}]}')[0]?.logins).toBeUndefined();
    expect(slotLogins(undefined)).toBe('real');
    expect(slotLogins('try')).toBe('try');
    expect(loginsLabel('try')).toBe('logins: try');
    expect(loginsLabel('real')).toBe("logins: REAL (owner's)");
  });
  test('the login child env is minimal: nothing of the caller steers it to the real login', () => {
    const caller = {
      PATH: '/p/bin',
      TERM: 'xterm',
      LANG: 'en_US.UTF-8',
      HOME: '/home/u',
      CLAUDE_CONFIG_DIR: '/home/u/.claude',
      CODEX_HOME: '/home/u/.codex',
      ANTHROPIC_API_KEY: 'k',
      ANTHROPIC_BASE_URL: 'u',
      FY_TOKEN: 't',
    };
    const claude = loginChildEnv('claude', '/home/u/.fy-try/staging/claude-x1', caller);
    expect(claude).toEqual({
      HOME: '/home/u/.fy-try/staging/claude-x1',
      PATH: '/p/bin',
      TERM: 'xterm',
      LANG: 'en_US.UTF-8',
    });
    const codex = loginChildEnv('codex', '/home/u/.fy-try/staging/codex-x1', caller);
    expect(codex.CODEX_HOME).toBe('/home/u/.fy-try/staging/codex-x1/codex');
    expect(codex.HOME).toBe('/home/u/.fy-try/staging/codex-x1');
    expect(Object.keys(codex).sort()).toEqual(['CODEX_HOME', 'HOME', 'LANG', 'PATH', 'TERM']);
    for (const env of [claude, codex]) {
      expect(env.HOME).not.toBe('/home/u');
      expect(
        Object.keys(env).some(
          name => name === 'CLAUDE_CONFIG_DIR' || name.startsWith('ANTHROPIC_') || name === 'FY_TOKEN',
        ),
      ).toBe(false);
    }
    expect(loginChildEnv('claude', '/r', {}).PATH).toBe('/usr/bin:/bin');
  });
  test('the login commands, and where the try logins live', () => {
    expect(loginArgs('claude')).toEqual(['auth', 'login']);
    expect(loginArgs('codex')).toEqual(['login', '--device-auth']);
    expect(parseLoginHarness('claude')).toBe('claude');
    expect(parseLoginHarness('status')).toBeUndefined();
    expect(tryLoginDirs('/r')).toEqual([
      '/r/logins',
      '/r/logins/claude',
      '/r/logins/claude/.claude',
      '/r/logins/codex',
    ]);
    expect(tryClaudeJson('/r')).toBe('/r/logins/claude/.claude.json');
    expect(tryCodexAuth('/r')).toBe('/r/logins/codex/auth.json');
    expect(loginTerminalProblem(true, true)).toBeUndefined();
    expect(loginTerminalProblem(true, false)).toContain('terminal');
  });
  test('login state: missing, allowed, refused by a named rule; no address in any sentence', () => {
    const allowed = new Set(['me@example.com']);
    expect(loginState({ email: undefined }, allowed)).toEqual({ kind: 'missing' });
    expect(loginState({ email: 'me@example.com' }, allowed)).toEqual({ kind: 'allowed' });
    expect(loginState({ email: 'me@example.com' }, undefined)).toEqual({ kind: 'refused', problem: 'not-allowed' });
    const liftoff = loginState({ email: 'a@liftoff.io' }, new Set(['a@liftoff.io']));
    expect(liftoff).toEqual({ kind: 'refused', problem: 'liftoff-address' });
    expect(loginStateText({ kind: 'missing' })).toBe('not signed in');
    expect(loginStateText({ kind: 'allowed' })).toBe('signed in (allowed)');
    expect(loginStateText(liftoff)).toContain('NOT allowed');
    for (const text of [loginStateText(liftoff), loginDoneText('claude', liftoff)])
      expect(text).not.toContain('liftoff.io');
  });
  test('up refuses before building when a try login is missing or refused', () => {
    const ok = { kind: 'allowed' } as const;
    const missing = { kind: 'missing' } as const;
    expect(tryLoginsRefusal({ claude: ok, codex: ok })).toBeUndefined();
    expect(tryLoginsRefusal({ claude: missing, codex: ok })).toBe(
      'Sign in the try logins first: fy-try login claude && fy-try login codex',
    );
    expect(tryLoginsRefusal({ claude: ok, codex: missing })).toBe(SIGN_IN_FIRST);
    expect(tryLoginsRefusal({ claude: ok, codex: { kind: 'refused', problem: 'not-allowed' } })).toContain(
      'codex: signed in (NOT allowed',
    );
  });
  test('the real-logins warning is loud and names both logins', () => {
    expect(REAL_LOGINS_WARNING).toContain('--real-logins');
    expect(REAL_LOGINS_WARNING).toContain('REAL Claude and Codex');
  });
});

describe('r1: staging, tampered files, rollback, mount sources', () => {
  test('a sign-in happens under staging/, which is not the logins folder and is never mounted', () => {
    expect(stagingRoot('/r')).toBe('/r/staging');
    for (const mount of instanceMounts(paths)) expect(mount.src.startsWith(stagingRoot(paths.root))).toBe(false);
    for (const mount of instanceMounts(paths, 'real'))
      expect(mount.src.startsWith(stagingRoot(paths.root))).toBe(false);
    const claude = loginChildEnv('claude', '/r/staging/claude-1', {});
    const codex = loginChildEnv('codex', '/r/staging/codex-1', {});
    for (const env of [claude, codex]) for (const value of Object.values(env)) expect(value).not.toContain('/logins');
  });
  test('only the credential files are placed, account file last', () => {
    expect(credentialFiles('claude', '/r/staging/c', '/r')).toEqual([
      { from: '/r/staging/c/.claude/.credentials.json', toDir: '/r/logins/claude/.claude', name: '.credentials.json' },
      { from: '/r/staging/c/.claude.json', toDir: '/r/logins/claude', name: '.claude.json' },
    ]);
    expect(credentialFiles('codex', '/r/staging/x', '/r')).toEqual([
      { from: '/r/staging/x/codex/auth.json', toDir: '/r/logins/codex', name: 'auth.json' },
    ]);
  });
  test('a tampered login reads as not allowed, names the path, and refuses up', () => {
    const tampered = { kind: 'tampered', path: '/r/logins/codex/auth.json' } as const;
    expect(loginStateText(tampered)).toBe(
      'tampered: /r/logins/codex/auth.json; delete the try-login folder and sign in again',
    );
    expect(tamperedText('/x')).toContain('delete the try-login folder and sign in again');
    const refusal = tryLoginsRefusal({ claude: { kind: 'allowed' }, codex: tampered });
    expect(refusal).toContain(SIGN_IN_FIRST);
    expect(refusal).toContain('codex: tampered: /r/logins/codex/auth.json');
    expect(loginDoneText('codex', tampered)).toContain('tampered');
  });
  test('a too-large login file says "too large", never "tampered", and still refuses up', () => {
    const big = { kind: 'tooLarge', path: '/r/logins/claude/.claude.json' } as const;
    expect(loginStateText(big)).toBe('too large: /r/logins/claude/.claude.json; it was not read');
    expect(loginStateText(big)).not.toContain('tampered');
    const refusal = tryLoginsRefusal({ claude: big, codex: { kind: 'allowed' } });
    expect(refusal).toContain('claude: too large: /r/logins/claude/.claude.json');
    expect(refusal).not.toContain('tampered');
    expect(loginDoneText('claude', big)).toContain('too large');
  });
  test('the rollback mode is decided by this call alone; a legacy record never brings back real homes', () => {
    // no flag on this call: try logins, whatever the old record says (legacy included)
    expect(rollbackLogins('try', undefined)).toBe('try');
    expect(rollbackLogins('try', 'real')).toBe('try');
    expect(rollbackLogins('try', 'try')).toBe('try');
    // --real-logins on this call, and the old container held the real ones (a legacy record did): real
    expect(rollbackLogins('real', 'real')).toBe('real');
    expect(rollbackLogins('real', undefined)).toBe('real');
    // --real-logins on this call moving a try slot: a failure puts the try container back
    expect(rollbackLogins('real', 'try')).toBe('try');
  });
  test("a legacy record is shown as the owner's, and still never mounts real by itself", () => {
    expect(slotLoginsLabel(undefined)).toBe("logins: REAL (owner's, legacy)");
    expect(slotLoginsLabel('real')).toBe("logins: REAL (owner's)");
    expect(slotLoginsLabel('try')).toBe('logins: try');
    // the mount set a restart uses follows the mode only: the default has no real home
    const mode = rollbackLogins('try', slotLogins(undefined));
    for (const mount of instanceMounts(paths, mode)) expect(touchesRealLogins(mount.src, '/home/u')).toBe(false);
  });
  test('a mount source whose real path is not itself (a link in its path) is refused', () => {
    const mounts = instanceMounts(paths);
    const same = (path: string) => path;
    expect(mountSourceProblems(mounts, paths.root, same)).toEqual([]);
    const linked = (path: string) => (path.startsWith('/home/u/.fy-try/logins/codex') ? '/home/u/.codex' : path);
    const problems = mountSourceProblems(mounts, paths.root, linked);
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain('/home/u/.fy-try/logins/codex');
    expect(problems[0]).toContain('resolves elsewhere');
    // a folder that cannot be resolved is refused too
    expect(mountSourceProblems(mounts, paths.root, () => undefined).length).toBe(3);
    // real mode mounts none of the try folders, so nothing here applies
    expect(mountSourceProblems(instanceMounts(paths, 'real'), paths.root, linked)).toEqual([]);
  });
});

describe('printing what a container wrote', () => {
  test('escape sequences, newlines, NUL and C1 controls cannot reach the terminal', () => {
    const hostile = 'host\x1b[2J\x1b]0;pwned\x07\nforged line\r\0\x9b31m';
    const text = plainText(hostile);
    expect(text).not.toMatch(/\p{Cc}/u);
    expect(text).toBe('host?[2J?]0;pwned??forged line???31m');
  });
  test('an ordinary string, accents and emoji included, is unchanged', () => {
    expect(plainText('host')).toBe('host');
    expect(plainText('café ✓ 🦡')).toBe('café ✓ 🦡');
  });
  test('a very long string is cut with an ellipsis, by characters', () => {
    expect(plainText('x'.repeat(500))).toBe(`${'x'.repeat(120)}…`);
    expect(plainText('🦡'.repeat(200), 10)).toBe(`${'🦡'.repeat(10)}…`);
  });
  test('a value that is not a string is shown, not thrown on', () => {
    expect(plainText(undefined)).toBe('undefined');
    expect(plainText(7)).toBe('7');
  });
  test('every container-written string in fy-try.ts that is printed goes through it', () => {
    const source = readFileSync(join(import.meta.dir, 'fy-try.ts'), 'utf8');
    expect(source).not.toMatch(/\$\{runtime\.(name|store)\}/u);
    expect(source).not.toMatch(/\$\{read\.sentence\}/u);
    expect(source).not.toMatch(/\$\{live\.join/u);
  });
});

describe('fy-try up seeds no project', () => {
  test('the sample folder is made, and nothing registers it: the person does the Project step themselves', () => {
    const source = readFileSync(new URL('./fy-try.ts', import.meta.url), 'utf8');
    expect(source).toContain('SAMPLE_SCRIPT');
    expect(source).not.toMatch(/'project',\s*'add'/u);
  });
});

describe('every fy-try build carries the try switch (no passkey), real logins or not', () => {
  const tools = ['/nix/store/a-bun/bin'];
  const switchFor = (): string | undefined => buildEnv(3100, tools, '1', buildsAsTry()).FY_TRY_INSTANCE;
  test('a try-login, a real-login and an old --owner-asked build all set it', () => {
    expect(switchFor()).toBe('1');
  });
  test("the link lifetime here is the daemon's own constant", () => {
    expect(TRY_LINK_MINUTES * 60).toBe(TRY_PAIRING_CODE_TTL_SECONDS);
  });
});

describe('a failed login check never removes what the call did not make', () => {
  /** A fake instance home: config files on disk and the runtimes the daemon would list, with the calls the ports saw. */
  const home = (): { dir: string; hash: () => string; runtimes: Set<string>; calls: string[]; removed: () => void } => {
    const dir = mkdtempSync(join(tmpdir(), 'fy-try-rebuild-'));
    mkdirSync(join(dir, 'config', 'logins'), { recursive: true });
    mkdirSync(join(dir, 'config', 'runtimes'), { recursive: true });
    writeFileSync(join(dir, 'config', 'logins', 'claude-you.yaml'), 'harness: claude-code\nstore: host\npool: work\n');
    writeFileSync(join(dir, 'config', 'logins', 'codex-you.yaml'), 'harness: codex\nstore: host\npool: work\n');
    writeFileSync(join(dir, 'config', 'runtimes', 'claude-default.yaml'), 'login: claude-you\n');
    writeFileSync(join(dir, 'config', 'runtimes', 'codex-default.yaml'), 'login: codex-you\n');
    writeFileSync(join(dir, 'config', 'gate.yaml'), 'passkey: false\n');
    const walk = (at: string): string[] =>
      readdirSync(at, { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory() ? walk(join(at, entry.name)) : [join(at, entry.name)],
      );
    const hash = (): string =>
      walk(join(dir, 'config'))
        .sort()
        .map(file => `${relative(dir, file)} ${createHash('sha256').update(readFileSync(file)).digest('hex')}`)
        .join('\n');
    const runtimes = new Set(['claude-default', 'codex-default']);
    const calls: string[] = [];
    return { dir, hash, runtimes, calls, removed: () => rmSync(dir, { recursive: true, force: true }) };
  };
  const portsOf = (h: ReturnType<typeof home>) => ({
    removeRuntime: (name: string) => {
      h.calls.push(`runtime rm ${name}`);
      h.runtimes.delete(name);
      rmSync(join(h.dir, 'config', 'runtimes', `${name}.yaml`), { force: true });
    },
    removeContainer: () => void h.calls.push('container rm'),
  });

  test('a rebuild over owner-made runtimes on pool: work host logins leaves every config file byte-identical', () => {
    const h = home();
    try {
      const before = h.hash();
      // The owner's logins are still the host's own sign-in, so the check itself passes; and even if it did not, nothing
      // here was linked by the call, so the plan removes no runtime.
      const text = readFileSync(join(h.dir, 'config', 'logins', 'claude-you.yaml'), 'utf8');
      expect(loginIsPlainHost(text)).toBe(true);
      const plan = proofFailurePlan({ rebuild: true, linkedThisCall: [], safetyProblem: false });
      expect(plan.removeRuntimes).toEqual([]);
      expect(plan.restartOld).toBe(true);
      applyProofFailure(plan, portsOf(h));
      expect(h.hash()).toBe(before);
      expect([...h.runtimes].sort()).toEqual(['claude-default', 'codex-default']);
      expect(h.calls).toEqual(['container rm']);
    } finally {
      h.removed();
    }
  });
  test('a failing check on a rebuild deletes nothing, even for a login the check refuses', () => {
    const h = home();
    try {
      writeFileSync(
        join(h.dir, 'config', 'logins', 'claude-you.yaml'),
        'harness: claude-code\nstore: host\nhome: /x\n',
      );
      const before = h.hash();
      expect(loginIsPlainHost(readFileSync(join(h.dir, 'config', 'logins', 'claude-you.yaml'), 'utf8'))).toBe(false);
      const plan = proofFailurePlan({ rebuild: true, linkedThisCall: [], safetyProblem: false });
      applyProofFailure(plan, portsOf(h));
      expect(h.hash()).toBe(before);
      expect(h.calls.some(call => call.startsWith('runtime rm'))).toBe(false);
      expect(plan.restartOld).toBe(true);
    } finally {
      h.removed();
    }
  });
  test('a rebuild removes at most a runtime this very call linked, and a safety failure never restarts the old instance', () => {
    const h = home();
    try {
      h.runtimes.add('codex-new');
      writeFileSync(join(h.dir, 'config', 'runtimes', 'codex-new.yaml'), 'login: codex-you\n');
      const plan = proofFailurePlan({ rebuild: true, linkedThisCall: ['codex-new'], safetyProblem: true });
      expect(plan.restartOld).toBe(false);
      applyProofFailure(plan, portsOf(h));
      expect(h.calls).toEqual(['runtime rm codex-new', 'container rm']);
      expect([...h.runtimes].sort()).toEqual(['claude-default', 'codex-default']);
      expect(existsSync(join(h.dir, 'config', 'runtimes', 'claude-default.yaml'))).toBe(true);
    } finally {
      h.removed();
    }
  });
  test('a new instance with a bad login is still refused, and only the runtimes it linked are removed', () => {
    const h = home();
    try {
      const plan = proofFailurePlan({
        rebuild: false,
        linkedThisCall: ['claude-default', 'codex-default'],
        safetyProblem: false,
      });
      expect(plan.restartOld).toBe(false);
      applyProofFailure(plan, portsOf(h));
      expect(h.calls).toEqual(['runtime rm claude-default', 'runtime rm codex-default', 'container rm']);
      expect(h.runtimes.size).toBe(0);
      expect(loginIsPlainHost('harness: claude-code\nstore: host\nenv:\n  CLAUDE_CONFIG_DIR: /x\n')).toBe(false);
    } finally {
      h.removed();
    }
  });
});

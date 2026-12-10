import { describe, expect, test } from 'bun:test';
import { localOnlyNotice } from '../../../packages/plugins/access/cli/shell.ts';
import {
  appRunTitle,
  findAppRun,
  pairHeader,
  parseSlotFlag,
  printable,
  slotBinNew,
  slotBinOld,
  workflowUrl,
  FORBIDDEN_ENV_NAMES,
  UNIT_ENV_NAMES,
  accountProblem,
  appLink,
  appOrigin,
  buildEnv,
  buildUnitArgs,
  chooseSlot,
  claudeAccount,
  codexAccount,
  configStates,
  daemonUnitArgs,
  descendantsRss,
  environmentNames,
  helperEnv,
  loginIsPlainHost,
  parseAllowedAccounts,
  parsePr,
  parsePull,
  parseRuntimes,
  parseSlots,
  refusePull,
  relayDiscovered,
  rebuildVerdict,
  reportedHome,
  serializeSlots,
  slotHome,
  slotPort,
  unitEnv,
  unitEnvProblem,
  upsertSlot,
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

describe('environments', () => {
  test('the unit holds exactly five names', () => {
    const env = unitEnv(paths);
    expect(Object.keys(env).sort()).toEqual([...UNIT_ENV_NAMES].sort());
    expect(env.PATH.startsWith('/home/u/.fy-try/2/bin:/home/u/.nix-profile/bin:')).toBe(true);
    expect(env.FY_PORT).toBe('7602');
  });
  test('the unit start passes each name once and nothing else', () => {
    const args = daemonUnitArgs(paths);
    const names = args.filter(arg => arg.startsWith('--setenv=')).map(arg => arg.slice(9).split('=')[0]);
    expect(names.sort()).toEqual([...UNIT_ENV_NAMES].sort());
    expect(args).toContain('--slice=fy_try.slice');
    expect(args).toContain('-pMemoryMax=8G');
    expect(args).toContain('-pRestart=no');
    expect(args.at(-1)).toBe('/home/u/.fy-try/2/bin/fyd');
  });
  test('every fy call has a pinned address and no credential name', () => {
    const env = helperEnv(paths);
    expect(env.FY_URL).toBe('http://127.0.0.1:7602');
    expect(env.FY_HOME).toBe('/home/u/.fy-try/2/home');
    for (const name of FORBIDDEN_ENV_NAMES.filter(forbidden => forbidden !== 'FY_URL')) expect(name in env).toBe(false);
  });
  test('the compile gets the origin and one target, and runs capped in the slice', () => {
    expect(buildEnv(paths, 3100, ['/nix/store/x-bun/bin'])).toEqual({
      HOME: '/home/u',
      LANG: 'C.UTF-8',
      PATH: '/nix/store/x-bun/bin:/home/u/.nix-profile/bin:/nix/var/nix/profiles/default/bin:/usr/local/bin:/usr/bin:/bin',
      FY_HOSTED_APP_ORIGIN: 'https://try-pr-3100.ferretry-try.pages.dev',
      COMPILE_TARGETS: 'linux-x64-baseline',
    });
    const args = buildUnitArgs(paths, 3100, '/t', []);
    expect(args).toContain('--slice=fy_try.slice');
    expect(args).toContain('-pMemoryMax=8G');
    expect(args.slice(-2)).toEqual(['bash', 'scripts/release/compile.sh']);
  });
  test('a unit environment with a login variable is a problem, and so is one with a missing name', () => {
    const good = 'Environment=HOME=/home/u LANG=C.UTF-8 PATH=/a:/b FY_HOME=/h FY_PORT=7602';
    expect(unitEnvProblem(environmentNames(good))).toBeUndefined();
    expect(unitEnvProblem(environmentNames(`${good} CLAUDE_CONFIG_DIR=/x`))).toContain('CLAUDE_CONFIG_DIR');
    expect(unitEnvProblem(environmentNames(`${good} FY_SESSION_TOKEN=t`))).toContain('FY_SESSION_TOKEN');
    expect(unitEnvProblem(environmentNames('Environment=HOME=/home/u'))).toContain('not');
    expect(environmentNames('Environment=')).toEqual([]);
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
  test('memory counts the daemon and everything below it, not other processes', () => {
    const rows = [
      { pid: 1, ppid: 0, rssKiB: 1000 },
      { pid: 10, ppid: 1, rssKiB: 300 },
      { pid: 11, ppid: 10, rssKiB: 200 },
      { pid: 20, ppid: 1, rssKiB: 50 },
    ];
    expect(descendantsRss(rows, [10])).toBe(500);
    expect(descendantsRss(rows, [999])).toBe(0);
  });
});

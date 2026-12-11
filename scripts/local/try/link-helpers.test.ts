import { describe, expect, test } from 'bun:test';
import {
  NORMAL_LINK_MINUTES,
  REAL_LOGIN_LINK_SENTENCE,
  TRY_LINK_MINUTES,
  buildEnv,
  buildRunArgs,
  containerProblems,
  deviceCount,
  expiresSecondsOf,
  instanceEnv,
  instanceMounts,
  linkLineOf,
  linkVerdict,
  linkWrittenSentence,
  parseLinkArgs,
  rollIntervalMs,
  type ContainerFacts,
  type SlotPaths,
} from './lib.ts';

// A FIXED FAKE code and link: no test here ever holds a real pairing code.
const FAKE_CODE = '2222-3333';
const FAKE_LINK =
  'https://try-pr-3100.ferretry-try.pages.dev/pair#v1;url=https%3A%2F%2Fexample.test%2F;code=2222-3333;fp=fy_daemon_x';
const screen = (expires: string, link = FAKE_LINK) =>
  [
    'Scan this with your phone’s camera — it opens Ferretry ready to pair.',
    '',
    'PAIRING CODE',
    `    ${FAKE_CODE}`,
    '    aloud: two two two two · three three three three',
    '',
    'Or open this link — copy the complete line below:',
    link,
    `Expires in ${expires}; the code works once.`,
  ].join('\n');

describe('the try build switch reaches only a try-login build', () => {
  const tools = ['/nix/store/a-bun/bin'];
  test('a try-login build sets FY_TRY_INSTANCE=1 for the compile; the default and a real-login build do not', () => {
    expect(buildEnv(3100, tools, '1', true).FY_TRY_INSTANCE).toBe('1');
    expect(buildEnv(3100, tools, '1').FY_TRY_INSTANCE).toBeUndefined();
    expect(buildEnv(3100, tools, '1', false).FY_TRY_INSTANCE).toBeUndefined();
    expect(buildRunArgs(2, 3100, '/t', tools, '1', true)).toContain('--env=FY_TRY_INSTANCE=1');
    expect(buildRunArgs(2, 3100, '/t', tools, '1', false).join(' ')).not.toContain('FY_TRY_INSTANCE');
    expect(buildRunArgs(2, 3100, '/t', tools, '1').join(' ')).not.toContain('FY_TRY_INSTANCE');
  });
  test('the running container always carries its slot, and proveContainer expects exactly that value', () => {
    const paths: SlotPaths = { userHome: '/home/u', root: '/home/u/.fy-try', slot: 1 };
    expect(instanceEnv(paths, '/p/bin').FY_TRY_SLOT).toBe('1');
    const facts = (env: readonly string[]): ContainerFacts => ({
      running: true,
      privileged: false,
      network: 'bridge',
      ports: [],
      capAdd: [],
      securityOpt: [],
      devices: 0,
      init: true,
      user: '1000:1000',
      restart: 'no',
      memory: 8 * 1024 ** 3,
      memorySwap: 8 * 1024 ** 3,
      pidsLimit: 4096,
      cpuShares: 256,
      mounts: instanceMounts(paths, 'try'),
      env,
    });
    const good = Object.entries(instanceEnv(paths, '/p/bin')).map(([name, value]) => `${name}=${value}`);
    expect(containerProblems(facts(good), paths, '/p/bin')).toEqual([]);
    const wrong = good.map(entry => (entry.startsWith('FY_TRY_SLOT=') ? 'FY_TRY_SLOT=2' : entry));
    expect(containerProblems(facts(wrong), paths, '/p/bin').join('\n')).toContain('FY_TRY_SLOT');
    expect(
      containerProblems(facts(good.filter(entry => !entry.startsWith('FY_TRY_SLOT='))), paths, '/p/bin').length,
    ).toBeGreaterThan(0);
  });
});

describe('link arguments', () => {
  test('--out is required, and the pull request must be a number', () => {
    expect(parseLinkArgs(['3100'])).toMatchObject({ kind: 'refused' });
    expect(parseLinkArgs([])).toMatchObject({ kind: 'refused' });
    expect(parseLinkArgs(['x', '--out', 'f'])).toMatchObject({ kind: 'refused' });
    expect(parseLinkArgs(['3100', '--out'])).toMatchObject({ kind: 'refused' });
  });
  test('a plain mint, with --replace and --roll, in either flag spelling', () => {
    expect(parseLinkArgs(['3100', '--out', '/d/l'])).toEqual({
      kind: 'mint',
      pr: 3100,
      out: '/d/l',
      replace: false,
      rollMinutes: undefined,
    });
    expect(parseLinkArgs(['3100', '--out=/d/l', '--replace', '--roll=15'])).toEqual({
      kind: 'mint',
      pr: 3100,
      out: '/d/l',
      replace: true,
      rollMinutes: 15,
    });
  });
  test('--roll takes whole minutes 1 to 60', () => {
    for (const bad of ['0', '61', '1.5', '-3', 'x', '']) {
      expect(parseLinkArgs(['3100', '--out', 'f', '--roll', bad])).toMatchObject({ kind: 'refused' });
    }
    expect(parseLinkArgs(['3100', '--out', 'f', '--roll', '60'])).toMatchObject({ kind: 'mint', rollMinutes: 60 });
  });
  test('--forget stands alone', () => {
    expect(parseLinkArgs(['3100', '--forget', 'f'])).toEqual({ kind: 'forget', pr: 3100, file: 'f' });
    expect(parseLinkArgs(['3100', '--forget', 'f', '--out', 'g'])).toMatchObject({ kind: 'refused' });
    expect(parseLinkArgs(['3100', '--forget'])).toMatchObject({ kind: 'refused' });
  });
  test('there is no flag that prints the link, and anything unknown is refused', () => {
    for (const flag of ['--print', '--stdout', '--json', '--show']) {
      expect(parseLinkArgs(['3100', '--out', 'f', flag])).toMatchObject({ kind: 'refused' });
    }
  });
});

describe('reading what `fy pair --no-wait` printed', () => {
  test('the link is the one line that is this PR’s pair link', () => {
    expect(linkLineOf(screen('59:58'), 3100)).toBe(FAKE_LINK);
  });
  test('another PR’s link, a lookalike origin, or two different links is none', () => {
    expect(linkLineOf(screen('59:58'), 3101)).toBeUndefined();
    expect(
      linkLineOf(
        screen(
          '59:58',
          FAKE_LINK.replace('try-pr-3100.ferretry-try.pages.dev', 'try-pr-3100.ferretry-try.pages.dev.evil.test'),
        ),
        3100,
      ),
    ).toBeUndefined();
    expect(linkLineOf(`${screen('59:58')}\n${FAKE_LINK.replace('2222', '4444')}`, 3100)).toBeUndefined();
    expect(linkLineOf('nothing here', 3100)).toBeUndefined();
  });
  test('the clock is read in seconds, one-hour codes included', () => {
    expect(expiresSecondsOf(screen('1:59'))).toBe(119);
    expect(expiresSecondsOf(screen('59:58'))).toBe(3598);
    expect(expiresSecondsOf(screen('60:00'))).toBe(3600);
    expect(expiresSecondsOf('no clock')).toBeUndefined();
  });
});

describe('what the daemon actually minted decides what is said', () => {
  test('a try-login instance whose daemon minted an hour writes a 60-minute link', () => {
    expect(linkVerdict('try', 3598)).toEqual({ kind: 'ok', minutes: TRY_LINK_MINUTES, note: undefined });
    expect(linkWrittenSentence(3100, '/d/l', TRY_LINK_MINUTES)).toBe(
      'wrote a 60-minute single-use link for PR 3100 to /d/l',
    );
  });
  test('a real-login instance (or a legacy record) writes the normal 2-minute link and says why', () => {
    for (const mode of ['real', undefined] as const) {
      expect(linkVerdict(mode, 119)).toEqual({
        kind: 'ok',
        minutes: NORMAL_LINK_MINUTES,
        note: REAL_LOGIN_LINK_SENTENCE,
      });
    }
    expect(REAL_LOGIN_LINK_SENTENCE).toBe(
      "this instance has the owner's real logins mounted, so its link lasts 2 minutes, not 60",
    );
    expect(linkWrittenSentence(3100, '/d/l', NORMAL_LINK_MINUTES)).toBe(
      'wrote a 2-minute single-use link for PR 3100 to /d/l',
    );
  });
  test('a real-login instance that minted anything long is refused and nothing is written', () => {
    for (const mode of ['real', undefined] as const) {
      expect(linkVerdict(mode, 3598)).toMatchObject({ kind: 'refused' });
      expect(linkVerdict(mode, 600)).toMatchObject({ kind: 'refused' });
    }
  });
  test('a try-login instance built before hour links writes a 2-minute link and says to rebuild', () => {
    const verdict = linkVerdict('try', 118);
    expect(verdict).toMatchObject({ kind: 'ok', minutes: 2 });
    expect(verdict.kind === 'ok' ? verdict.note : '').toContain('fy-try up');
  });
  test('a code of any other length, or no clock, is refused', () => {
    expect(linkVerdict('try', 900)).toMatchObject({ kind: 'refused' });
    expect(linkVerdict('try', 7200)).toMatchObject({ kind: 'refused' });
    expect(linkVerdict('try', undefined)).toMatchObject({ kind: 'refused' });
    expect(linkVerdict('real', undefined)).toMatchObject({ kind: 'refused' });
  });
});

describe('--roll', () => {
  test('a two-minute code is minted again every 100 s; an hour code only near its end, so the copy the owner took stays good', () => {
    expect(rollIntervalMs(2)).toBe(100_000);
    expect(rollIntervalMs(60)).toBe(3_300_000);
  });
  test('devices are counted from `fy device ls --json`', () => {
    expect(deviceCount({ devices: [{}, {}] })).toBe(2);
    expect(deviceCount({ devices: [] })).toBe(0);
    expect(deviceCount([])).toBeUndefined();
    expect(deviceCount(null)).toBeUndefined();
  });
});

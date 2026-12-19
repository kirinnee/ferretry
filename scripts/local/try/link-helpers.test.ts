import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safeReadFile } from './login-files.ts';
import {
  NORMAL_LINK_MINUTES,
  REAL_LOGIN_NOTE,
  buildsAsTry,
  parseSlots,
  shouldRemint,
  TRY_LINK_MINUTES,
  buildEnv,
  buildMounts,
  buildRunArgs,
  slotsUnreadableSentence,
  containerProblems,
  deviceCount,
  expiresSecondsOf,
  instanceEnv,
  instanceMounts,
  linkLineOf,
  linkVerdict,
  linkWrittenSentence,
  parseLinkArgs,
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

describe('the try build switch reaches every fy-try build', () => {
  const tools = ['/nix/store/a-bun/bin'];
  test('a build asked for as a try build sets FY_TRY_INSTANCE=1; the lower-level default does not', () => {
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

describe('which builds carry the try switch', () => {
  test('EVERY fy-try build is a try build: real logins or not, owner-asked or not', () => {
    expect(buildsAsTry()).toBe(true);
  });
  test('the slot record carries no ownerAsked any more: an old record that has one is read without it', () => {
    const text = JSON.stringify({
      slots: [{ pr: 1, slot: 0, created: 'c', logins: 'real', ownerAsked: true }],
    });
    const [real] = parseSlots(text);
    expect(real).toEqual({ pr: 1, slot: 0, created: 'c', logins: 'real' });
  });
});

describe('link arguments', () => {
  test('--out is required, and the pull request must be a number', () => {
    expect(parseLinkArgs(['3100'])).toMatchObject({ kind: 'refused' });
    expect(parseLinkArgs([])).toMatchObject({ kind: 'refused' });
    expect(parseLinkArgs(['x', '--out', 'f'])).toMatchObject({ kind: 'refused' });
    expect(parseLinkArgs(['3100', '--out'])).toMatchObject({ kind: 'refused' });
  });
  test('a plain mint, with --replace, --roll and the ignored --owner-asked, in either flag spelling', () => {
    expect(parseLinkArgs(['3100', '--out', '/d/l'])).toEqual({
      kind: 'mint',
      pr: 3100,
      out: '/d/l',
      replace: false,
      rollMinutes: undefined,
    });
    expect(parseLinkArgs(['3100', '--out=/d/l', '--replace', '--roll=15', '--owner-asked'])).toEqual({
      kind: 'mint',
      pr: 3100,
      out: '/d/l',
      replace: true,
      rollMinutes: 15,
    });
  });
  test('--roll takes whole minutes 1 to 720', () => {
    for (const bad of ['0', '721', '1000', '1.5', '-3', 'x', '']) {
      expect(parseLinkArgs(['3100', '--out', 'f', '--roll', bad])).toMatchObject({ kind: 'refused' });
    }
    expect(parseLinkArgs(['3100', '--out', 'f', '--roll', '720'])).toMatchObject({ kind: 'mint', rollMinutes: 720 });
    expect(parseLinkArgs(['3100', '--out', 'f', '--roll', '1'])).toMatchObject({ kind: 'mint', rollMinutes: 1 });
  });
  test('--forget stands alone', () => {
    expect(parseLinkArgs(['3100', '--forget', 'f'])).toEqual({ kind: 'forget', pr: 3100, file: 'f' });
    expect(parseLinkArgs(['3100', '--forget', 'f', '--out', 'g'])).toMatchObject({ kind: 'refused' });
    expect(parseLinkArgs(['3100', '--forget', 'f', '--owner-asked'])).toEqual({ kind: 'forget', pr: 3100, file: 'f' });
    expect(parseLinkArgs(['3100', '--forget'])).toMatchObject({ kind: 'refused' });
  });
  test('there is no flag that prints the link or shortens a code, and anything unknown is refused', () => {
    for (const flag of ['--print', '--stdout', '--json', '--show', '--short']) {
      expect(parseLinkArgs(['3100', '--out', 'f', flag])).toMatchObject({ kind: 'refused' });
    }
  });
});

describe('reading what `fy pair --no-wait` printed', () => {
  test('the link is the one line that is this PR’s pair link', () => {
    expect(linkLineOf(screen('119:58'), 3100)).toBe(FAKE_LINK);
  });
  test('another PR’s link, a lookalike origin, or two different links is none', () => {
    expect(linkLineOf(screen('119:58'), 3101)).toBeUndefined();
    expect(
      linkLineOf(
        screen(
          '119:58',
          FAKE_LINK.replace('try-pr-3100.ferretry-try.pages.dev', 'try-pr-3100.ferretry-try.pages.dev.evil.test'),
        ),
        3100,
      ),
    ).toBeUndefined();
    expect(linkLineOf(`${screen('119:58')}\n${FAKE_LINK.replace('2222', '4444')}`, 3100)).toBeUndefined();
    expect(linkLineOf('nothing here', 3100)).toBeUndefined();
  });
  test('the clock is read in seconds, two-hour codes included', () => {
    expect(expiresSecondsOf(screen('1:59'))).toBe(119);
    expect(expiresSecondsOf(screen('119:58'))).toBe(7198);
    expect(expiresSecondsOf(screen('120:00'))).toBe(7200);
    expect(expiresSecondsOf('no clock')).toBeUndefined();
  });
});

describe('what the daemon actually minted decides what is said', () => {
  test('two hours on a try-login instance: a 120-minute link, no extra line', () => {
    expect(linkVerdict('try', 7198)).toEqual({ kind: 'ok', minutes: TRY_LINK_MINUTES, seconds: 7198, note: undefined });
    expect(linkWrittenSentence(3100, '/d/l', TRY_LINK_MINUTES)).toBe(
      'wrote a 120-minute single-use link for PR 3100 to /d/l',
    );
  });
  test('two hours on a real-login instance adds the one line saying the real logins are mounted', () => {
    expect(linkVerdict('real', 7198)).toEqual({
      kind: 'ok',
      minutes: 120,
      seconds: 7198,
      note: REAL_LOGIN_NOTE,
    });
    expect(REAL_LOGIN_NOTE).toContain('real logins mounted');
  });
  test('a daemon built without the hour switch minted 2 minutes: the link is written and the line says to rebuild', () => {
    for (const mode of ['try', 'real', undefined] as const) {
      const verdict = linkVerdict(mode, 118);
      expect(verdict).toMatchObject({ kind: 'ok', minutes: NORMAL_LINK_MINUTES });
      expect(verdict.kind === 'ok' ? verdict.note : '').toContain('fy-try up');
    }
    expect(linkWrittenSentence(3100, '/d/l', NORMAL_LINK_MINUTES)).toBe(
      'wrote a 2-minute single-use link for PR 3100 to /d/l',
    );
  });
  test('a code of any other length, or no clock, is refused', () => {
    expect(linkVerdict('try', 900)).toMatchObject({ kind: 'refused' });
    expect(linkVerdict('try', 3600)).toMatchObject({ kind: 'refused' });
    expect(linkVerdict('try', undefined)).toMatchObject({ kind: 'refused' });
  });
});

describe('--roll mints again only after a pairing or just before expiry', () => {
  const base = { mintedAt: 0, expiresAt: 7_200_000, devicesAtMint: 0, devicesNow: 0 };
  test('never earlier: a fresh two-hour code is left alone for 115 minutes', () => {
    for (const now of [5_000, 60_000, 3_600_000, 6_899_000]) {
      expect(shouldRemint({ ...base, now })).toBeUndefined();
    }
  });
  test('within 5 minutes of expiry it mints again', () => {
    expect(shouldRemint({ ...base, now: 6_900_000 })).toBe('expiring');
    expect(shouldRemint({ ...base, now: 7_199_000 })).toBe('expiring');
  });
  test('a device that paired since the mint (the count grew) mints again at once', () => {
    expect(shouldRemint({ ...base, now: 60_000, devicesNow: 1 })).toBe('paired');
  });
  test('an unreadable device count never mints early; a count that did not grow never does', () => {
    expect(shouldRemint({ ...base, now: 60_000, devicesNow: undefined })).toBeUndefined();
    expect(shouldRemint({ ...base, now: 60_000, devicesNow: 0 })).toBeUndefined();
    expect(shouldRemint({ ...base, now: 60_000, devicesAtMint: undefined, devicesNow: 3 })).toBeUndefined();
  });
  test('a short (2-minute) code uses a quarter of its life as the window, not the whole code', () => {
    const short = { mintedAt: 0, expiresAt: 120_000, devicesAtMint: 0, devicesNow: 0 };
    expect(shouldRemint({ ...short, now: 60_000 })).toBeUndefined();
    expect(shouldRemint({ ...short, now: 90_000 })).toBe('expiring');
  });
  test('devices are counted from `fy device ls --json`', () => {
    expect(deviceCount({ devices: [{}, {}] })).toBe(2);
    expect(deviceCount({ devices: [] })).toBe(0);
    expect(deviceCount([])).toBeUndefined();
    expect(deviceCount(null)).toBeUndefined();
  });
});

describe('where the slot table lives', () => {
  const root = '/home/u/.fy-try';
  const slotsFile = `${root}/slots.json`;
  test('slots.json lives in ~/.fy-try and no container mount is it, holds it, or is the folder above it', () => {
    for (const slot of [0, 1, 2]) {
      for (const mode of ['try', 'real'] as const) {
        const paths: SlotPaths = { userHome: '/home/u', root, slot };
        for (const mount of instanceMounts(paths, mode)) {
          expect(mount.src).not.toBe(slotsFile);
          expect(slotsFile.startsWith(`${mount.src}/`)).toBe(false);
          expect(mount.src.startsWith(`${slotsFile}/`)).toBe(false);
        }
      }
      // the lock file and the build tree sit outside the mounts too: only `bin` and `home` of the slot are mounted
      const mounted = instanceMounts({ userHome: '/home/u', root, slot }, 'real').map(mount => mount.src);
      expect(mounted).toContain(`${root}/${slot}/bin`);
      expect(mounted).toContain(`${root}/${slot}/home`);
      expect(mounted).not.toContain(`${root}/${slot}`);
      expect(mounted).not.toContain(root);
    }
    // the build container sees only the exported tree and the nix store
    expect(buildMounts('/home/u/.fy-try/build/pr-1').map(mount => mount.src)).toEqual([
      '/nix/store',
      '/home/u/.fy-try/build/pr-1',
    ]);
  });

  test('a slot table that is a link, a FIFO or too large is refused with a sentence, never read', () => {
    expect(slotsUnreadableSentence(slotsFile, 'tampered')).toContain('not a plain file');
    expect(slotsUnreadableSentence(slotsFile, 'tooLarge')).toContain('too large');
  });

  test('the table is read through the same no-follow safe read as the try logins', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fy-slots-'));
    try {
      writeFileSync(join(dir, 'real.json'), '{"slots":[]}');
      symlinkSync(join(dir, 'real.json'), join(dir, 'slots.json'));
      expect(safeReadFile(join(dir, 'slots.json')).kind).toBe('tampered');
      expect(safeReadFile(join(dir, 'real.json')).kind).toBe('ok');
      expect(safeReadFile(join(dir, 'missing.json')).kind).toBe('missing');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('every build, real logins or not, carries the try switch', () => {
    const tools = ['/nix/store/a-bun/bin'];
    expect(buildRunArgs(0, 3100, '/t', tools, '1', buildsAsTry()).join(' ')).toContain('FY_TRY_INSTANCE=1');
  });
});

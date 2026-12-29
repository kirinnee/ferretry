/**
 * `scripts/release/update.sh`, run for real against a made-up home, a made-up release in a folder, and stub `fy`, `systemctl` and
 * `tar` programs that write every call into one log. PATH holds the stubs and the plain tools only: no case can reach a real
 * Ferretry of the machine it runs on, and nothing is asked of the network.
 */
import { afterEach, describe as describeAnywhere, expect, setDefaultTimeout, test as testAnywhere } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { insideFence } from '../../../packages/core/kernel/contract/home.ts';
import { ARCHIVE, BASH, type Machine, SCRIPT, STAMP, cleanUp, machine } from './update-machine.ts';

// The script refuses every other system before it does anything.
const describe = describeAnywhere.skipIf(process.platform !== 'linux');
const test = testAnywhere.skipIf(process.platform !== 'linux');

afterEach(cleanUp);
// A case runs the real script up to five times: on a busy computer more than the usual five seconds.
setDefaultTimeout(60_000);

const INSTALLED = 'installer v5-preview preview service=1 pair=0 yes=0';
const STILL = '❌ The new version is still being put up. Try again in a few minutes';

describe('a computer it must not touch', () => {
  for (const [name, made, words] of [
    ['no fy at all', { fy: 'none' }, 'there is no Ferretry on this computer'],
    ['Ferretry 4', { version: '4.297.4' }, 'this line is for Ferretry 5'],
    ['a fy from Homebrew or a package', { fy: 'elsewhere' }, 'I do not know how this Ferretry was installed'],
    ['not enough room on the disk', { freeKb: 1000 }, 'not enough free disk space'],
    ['the archive cannot be downloaded', { missing: ARCHIVE }, `${ARCHIVE} could not be downloaded`],
    ['the installer cannot be downloaded', { missing: 'install.sh' }, 'install.sh could not be downloaded'],
    ['a second one from Nix has the service', { nixService: true }, 'there are two Ferretrys here'],
    ['files of two builds at once', { brokenSum: 'preview.txt' }, STILL],
    ['an installer of another build', { brokenSum: 'install.sh' }, STILL],
  ] as const satisfies readonly (readonly [string, Machine, string])[])
    test(`${name}: nothing is stopped, copied or installed`, () => {
      const it = machine(made);
      const ran = it.run();
      expect(ran.code).toBe(1);
      expect(ran.said).toContain(words);
      expect(ran.last).toBe('❌ NOT done. Nothing was changed.');
      expect(ran.calls).toEqual([]);
      expect(it.beside()).toEqual([]);
      expect(it.running()).toBe(true);
    });
});

describe('while a new version is being put up', () => {
  const NAMES = ['checksums.txt', 'preview.txt'];
  const ALL = [...NAMES, 'install.sh', ARCHIVE];

  test('wrong once, then right: everything is downloaded again, and it is installed once', () => {
    // The checksums of the version before stand there for the first two downloads.
    const it = machine({
      duringDownload:
        '[ "$N" != 1 ] || echo old >"$D/checksums.txt"; [ "$N" != 3 ] || cp "$D/checksums.txt.right" "$D/checksums.txt"',
    });
    const ran = it.run();
    expect(ran.code).toBe(0);
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', INSTALLED]);
    expect(it.downloaded()).toEqual([...NAMES, ...NAMES, ...ALL]);
    expect(ran.said).toContain('Downloading everything again in 20 seconds (2 of 3)');
    expect(it.build()).toBe('fyd new');
  });

  test('a new version comes in after its number was read: the checksums come anew with the programs, never the programs alone', () => {
    const it = machine({
      duringDownload: `[ "$N" != 3 ] || echo old >"$D/${ARCHIVE}"; [ "$N" != 7 ] || cp "$D/${ARCHIVE}.right" "$D/${ARCHIVE}"`,
    });
    const ran = it.run();
    expect(ran.code).toBe(0);
    expect(it.downloaded()).toEqual([...NAMES, ...ALL, ...ALL]);
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', INSTALLED]);
  });

  test('three times at most in the whole update: then it says so, and the version that is there goes on running', () => {
    const it = machine({
      // Wrong for the number once, and for the programs ever after.
      duringDownload: `[ "$N" != 1 ] || echo old >"$D/checksums.txt"; [ "$N" != 3 ] || cp "$D/checksums.txt.right" "$D/checksums.txt"; [ "$N" != 5 ] || echo old >"$D/${ARCHIVE}"`,
    });
    const ran = it.run();
    expect(ran.code).toBe(1);
    expect(it.downloaded()).toEqual([...NAMES, ...NAMES, ...ALL, ...ALL]);
    expect(ran.said).toMatch(/again in 20 seconds \(2 of 3\)[^]*again in 60 seconds \(3 of 3\)/u);
    expect(ran.said).toContain(STILL);
    expect(ran.last).toBe('❌ NOT done. Nothing was changed.');
    expect([ran.calls, it.beside(), it.running(), it.build()]).toEqual([[], [], true, 'fyd old']);
  });

  test('a file is taken away for a moment before the new one comes: everything is downloaded again', () => {
    const it = machine({ duringDownload: '[ "$N" != 5 ] || exit 22' });
    const ran = it.run();
    expect(ran.code).toBe(0);
    expect(it.downloaded()).toEqual([...NAMES, ...ALL.slice(0, 3), ...ALL]);
    expect(ran.said).toContain('install.sh is not there. Downloading everything again');
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', INSTALLED]);
  });

  test('the line breaks in the middle: that is what it says, and it does not try on', () => {
    const it = machine({ duringDownload: '[ "$N" != 2 ]' });
    const ran = it.run();
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('❌ preview.txt could not be downloaded');
    expect(ran.said).not.toContain('being put up');
    expect(it.downloaded()).toEqual(NAMES);
    expect(ran.last).toBe('❌ NOT done. Nothing was changed.');
  });

  test('what stands there after the second look is older than this one: nothing is stopped', () => {
    const it = machine({
      duringDownload:
        '[ "$N" != 3 ] || { echo stamp=5 >"$D/preview.txt"; (cd "$D" && { grep -v preview.txt checksums.txt.right; sha256sum preview.txt; } >checksums.txt); }',
    });
    const ran = it.run({ FY_UPDATE_STAMP: String(STAMP - 1) });
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('❌ the version that is there now is older than the one you have');
    expect([ran.calls, it.running(), it.build()]).toEqual([[], true, 'fyd old']);
  });
});

describe('installed with the install line', () => {
  test('stops, copies, installs with every switch named, and the last line says where the copy is', () => {
    const it = machine();
    const ran = it.run({ FY_INSTALL_PAIR: '1', BIN_DIR: '/nowhere', VERSION: 'latest' });
    expect(ran.code).toBe(0);
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', INSTALLED]);
    expect(ran.last).toMatch(
      /^✅ Ferretry is updated\. The copy from before is at .*-before-\d{8}-\d{6}\. Now press Reload/u,
    );
    expect(it.build()).toBe('fyd new');
    expect(it.beside()).toHaveLength(1);
    expect(it.copied(it.beside()[0] ?? '')).toBe('old data');
  });

  test('a computer without tmux updates all the same: no ferret runs in it, so there is nothing to end, and nothing is asked for', () => {
    const it = machine({ noTmux: true });
    const ran = it.run();
    expect(ran.code).toBe(0);
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', INSTALLED]);
    expect(ran.last).toMatch(/^✅ Ferretry is updated\./u);
    expect(it.build()).toBe('fyd new');
  });

  test('a terminal that has FY_INSTALL_YES set does not change what the installer is told: it never asks for tmux or a password after the stop', () => {
    const it = machine({ noTmux: true });
    const ran = it.run({ FY_INSTALL_YES: '1', FY_INSTALL_PAIR: '1' });
    expect(ran.code).toBe(0);
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', INSTALLED]);
  });

  test('the newest version runs already: nothing is stopped or copied', () => {
    const ran = machine({ nothingNew: true }).run();
    expect(ran.last).toBe('✅ You already have the newest version. Nothing was changed.');
    expect(ran.calls).toEqual([]);
  });

  test('started by a fy that is newer than the preview: nothing is stopped, however different the programs are', () => {
    const it = machine();
    const ran = it.run({ FY_UPDATE_STAMP: String(STAMP + 1) });
    expect([ran.code, ran.calls, it.build()]).toEqual([0, [], 'fyd old']);
    expect(ran.last).toBe('✅ There is no newer version than the one you have. Nothing was changed.');
  });

  test('started by a fy that is this very build, and it runs: the programs are not even downloaded', () => {
    const ran = machine({ nothingNew: true, missing: ARCHIVE }).run({ FY_UPDATE_STAMP: String(STAMP) });
    expect(ran.last).toBe('✅ You already have the newest version. Nothing was changed.');
    expect(ran.calls).toEqual([]);
  });

  test('started by a fy that is older: it is updated', () => {
    const it = machine();
    expect(it.run({ FY_UPDATE_STAMP: String(STAMP - 1) }).calls).toEqual(['fy daemon stop', 'copy', INSTALLED]);
    expect(it.build()).toBe('fyd new');
  });

  test('the newest version is there and off: it is started, and no copy is made', () => {
    const it = machine({ nothingNew: true, running: false });
    const ran = it.run();
    expect(ran.code).toBe(0);
    expect(ran.last).toBe(
      '✅ You already have the newest version. Nothing was changed. Ferretry was off and runs now.',
    );
    expect(ran.calls).toEqual(['fy daemon restart']);
    expect(it.running()).toBe(true);
    expect(it.beside()).toEqual([]);
  });

  test('there is no newer version than this one, and it is off: it is started', () => {
    const it = machine({ running: false });
    const ran = it.run({ FY_UPDATE_STAMP: String(STAMP + 1) });
    expect([ran.code, ran.calls, it.build(), it.running()]).toEqual([0, ['fy daemon restart'], 'fyd old', true]);
    expect(ran.last).toEndWith('Nothing was changed. Ferretry was off and runs now.');
  });

  test('the installer fails after the stop: Ferretry runs again, and the copy is named', () => {
    const it = machine({ installer: 'exit 1' });
    const ran = it.run();
    expect(ran.code).toBe(1);
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', INSTALLED, 'fy daemon restart']);
    expect(ran.last).toMatch(
      /^❌ NOT done\. The installer did not finish, so the programs from before are back\. .*a copy of it is at .*-before-/u,
    );
    expect(it.running()).toBe(true);
  });

  test('the installer breaks off with half a program written: the programs from before are back and run', () => {
    const it = machine({ installer: 'echo half >"$BIN_DIR/fy"; echo half >"$BIN_DIR/fyd"; exit 1' });
    const ran = it.run();
    expect(ran.code).toBe(1);
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', INSTALLED, 'fy daemon restart']);
    expect(ran.last).toStartWith(
      '❌ NOT done. The installer did not finish, so the programs from before are back. Your data was not changed, and a copy of it is at ',
    );
    expect(it.build()).toBe('fyd old');
    expect(it.running()).toBe(true);
    expect(it.kept()).toEqual([]);
  });

  test('all the new programs are in but do not run: they stay, and the last line says where the old ones are', () => {
    const it = machine({
      installer: `tar -xzf "\${FY_INSTALL_RELEASES_URL#file://}/download/v5-preview/${ARCHIVE}" -C "$BIN_DIR"; printf '#!${BASH}\nexit 1\n' >"$BIN_DIR/fy"; cp "$BIN_DIR/fy" "$TMPDIR/programs/fy"; exit 1`,
    });
    const ran = it.run();
    expect(ran.code).toBe(1);
    expect(it.build()).toBe('fyd new');
    expect(it.kept()).toHaveLength(1);
    expect(ran.last).toContain(
      `The programs from before are at ${join(it.user, it.kept()[0] ?? '')}. How to go back: https://`,
    );
  });

  test('after a good update the programs from before stand beside the copy, and only those of this one', () => {
    const it = machine();
    const older = join(it.user, '.ferretry-before-20200101-000000');
    const mine = join(it.user, '.ferretry-before-my-own.programs');
    for (const dir of [older, `${older}.programs`, mine]) mkdirSync(dir);
    expect(it.run().code).toBe(0);
    const copy = it.beside().at(-1) ?? '';
    expect(it.kept()).toEqual([`${copy}.programs`, '.ferretry-before-my-own.programs']);
    expect(readFileSync(join(it.user, `${copy}.programs`, 'fyd'), 'utf8')).toBe('fyd old');
    // The older data stays: only its programs went.
    expect(existsSync(older)).toBe(true);
  });

  test('an update that fails keeps the programs of the last good one: the way back stays', () => {
    const it = machine({ installer: 'exit 1' });
    const older = join(it.user, '.ferretry-before-20200101-000000.programs');
    mkdirSync(older);
    expect(it.run().code).toBe(1);
    expect(it.kept()).toEqual(['.ferretry-before-20200101-000000.programs']);
  });

  test('the copy fails: no installer, Ferretry runs again, and a half copy never has a good name', () => {
    const it = machine({ before: { 'tar -C': 'exit 2' } });
    const ran = it.run();
    expect(ran.code).toBe(1);
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', 'fy daemon restart']);
    expect(ran.last).toContain('Your data was not changed. An unfinished copy is at');
    expect(it.beside().every(name => name.endsWith('.part'))).toBe(true);
    expect(it.build()).toBe('fyd old');
  });

  test('Ctrl-C while it copies: Ferretry runs again, and it is not called done', () => {
    const it = machine({ before: { 'tar -C': 'kill -INT "$PPID"' } });
    const ran = it.run();
    expect(ran.code).toBe(130);
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', 'fy daemon restart']);
    expect(ran.last).toStartWith('❌ NOT done. Your data was not changed.');
    expect(it.running()).toBe(true);
    expect(it.build()).toBe('fyd old');
  });

  test('Ctrl-C while it stops: it is started again, though it still answers at that moment', () => {
    const it = machine({ before: { 'fy daemon stop': 'kill -INT "$PPID"; exit 130' } });
    const ran = it.run();
    expect(ran.code).toBe(130);
    expect(ran.calls).toEqual(['fy daemon stop', 'fy daemon restart']);
    expect(ran.last).toStartWith('❌ NOT done.');
  });

  test('somebody starts Ferretry while it copies: that copy is not taken for a good one', () => {
    const it = machine({ before: { 'sync -f': ': >"$TMPDIR/running"' } });
    const ran = it.run();
    expect(ran.said).toContain('Ferretry was started meanwhile');
    expect(ran.calls).not.toContain(INSTALLED);
    expect(it.beside().every(name => name.endsWith('.part'))).toBe(true);
  });

  test('a daemon that is only starting while it copies, and says so nowhere yet: no good copy either', () => {
    const it = machine({ before: { 'tar -C': 'start-a-daemon' } });
    const ran = it.run();
    expect(ran.said).toContain('Ferretry was started meanwhile');
    expect(ran.calls).not.toContain(INSTALLED);
  });

  test('Ferretry was off before: it is updated, and it runs', () => {
    const it = machine({ running: false });
    const ran = it.run();
    expect(ran.code).toBe(0);
    expect(ran.calls).toEqual(['fy daemon stop', 'copy', INSTALLED]);
    expect(ran.last).toEndWith('Ferretry was off and runs now.');
    expect(it.running()).toBe(true);
  });

  test('Ferretry was off before and the installer fails: the version from before runs', () => {
    const it = machine({ running: false, installer: 'exit 1' });
    const ran = it.run();
    expect([ran.code, it.running(), it.build()]).toEqual([1, true, 'fyd old']);
    expect(ran.last).toEndWith('Ferretry was off and runs now.');
  });

  test('Ferretry was off before and nothing can be downloaded: nothing is changed, and it runs', () => {
    const it = machine({ running: false, missing: 'preview.txt' });
    const ran = it.run();
    expect([ran.code, ran.calls, it.running(), it.beside()]).toEqual([1, ['fy daemon restart'], true, []]);
    expect(ran.last).toBe('❌ NOT done. Nothing was changed. Ferretry was off and runs now.');
  });

  test('it does not start: the last line gives the reason that the start gave, without its colours', () => {
    const it = machine({
      running: false,
      nothingNew: true,
      before: {
        'fy daemon restart':
          "printf 'starting\\n\\033[31m✖ the port 7421 is taken by another program.\\033[0m\\n' >&2; exit 1",
      },
    });
    const ran = it.run();
    expect(ran.code).toBe(1);
    expect(ran.last).toContain(
      'But Ferretry does not run as it should yet: the port 7421 is taken by another program. Wait a minute',
    );
    expect(ran.last).not.toContain('runs now');
  });

  test('the folder is a link: the data itself is copied, and the installer gets the name the service knows', () => {
    const it = machine({ linked: true });
    expect(it.run().code).toBe(0);
    expect(it.named()).toBe(join(it.user, '.ferretry'));
    expect(it.copied(it.beside()[0] ?? '')).toBe('old data');
  });
});

describe('back', () => {
  const updated = (made: Machine = {}) => {
    const it = machine({ ferrets: {}, ...made });
    expect(it.run().code).toBe(0);
    expect(it.build()).toBe('fyd new');
    it.write('new data');
    it.clearCalls();
    return it;
  };
  const untouched = (it: ReturnType<typeof machine>): void => {
    expect([it.data(), it.build(), it.running()]).toEqual(['new data', 'fyd new', true]);
    expect(it.folders(/-newer-/u)).toEqual([]);
    expect(it.halves()).toEqual([]);
  };

  test('brings back the version and the data, ends the ferrets first, and keeps the newer data and the copy', () => {
    const it = updated();
    const ran = it.back();
    expect(ran.code).toBe(0);
    expect(ran.last).toStartWith('✅ You are back.');
    expect(ran.calls).toEqual(['copy', 'fy daemon stop', 'end the ferrets', 'fy daemon restart']);
    expect(ran.said).toContain('It ends the ferrets that run now (2) and closes the terminals open in the app.');
    expect([it.data(), it.build(), it.running()]).toEqual(['old data', 'fyd old', true]);
    expect(readFileSync(join(it.local, 'fy'), 'utf8')).toContain('# build old');
    expect(it.data(it.folders(/-newer-/u)[0])).toBe('new data');
    expect(it.copied(it.beside()[0] ?? '')).toBe('old data');
    expect(it.kept()).toHaveLength(1);
    expect(it.folders(/-back-/u)).toEqual([]);
    expect(it.halves()).toEqual([]);
    // Each of them holds logins and secrets, so Ferretry's file tools must refuse them as they refuse the home.
    for (const name of it.folders(/^\.ferretry-/u)) expect(insideFence(it.home, join(it.user, name)), name).toBe(true);
  });

  test('a bad start, then the same line again: the way back still leads to the version that ran, not to the new one', () => {
    // The new programs are in, the first start falls over and leaves its trace; the second run finds the same programs again.
    const it = machine({
      installer: `tar -xzf "\${FY_INSTALL_RELEASES_URL#file://}/download/v5-preview/${ARCHIVE}" -C "$BIN_DIR"; : >"$FY_HOME/run/daemon.json"; [ ! -e "$HOME/works" ] || : >"$HOME/../running"`,
      before: { 'fy daemon restart': '[ -e "$HOME/works" ] || exit 1' },
    });
    const bad = it.run();
    expect(bad.code).toBe(1);
    expect(bad.last).toContain(
      `The programs from before are at ${join(it.user, it.kept()[0] ?? '')}. How to go back: https://`,
    );
    const pair = it.kept();
    writeFileSync(join(it.user, 'works'), '');
    Bun.sleepSync(1_100);
    expect(it.run().code).toBe(0);
    expect(it.kept()).toEqual(pair);
    expect(it.back().code).toBe(0);
    expect([it.build(), it.data()]).toEqual(['fyd old', 'old data']);
  });

  test('an installer that the power cut off half way, then the line again: the half set is no version to go back to', () => {
    const it = updated();
    const pair = it.kept()[0] ?? '';
    // As the cut left it: the pair of that run with its mark, one new program and one old, and nothing runs.
    writeFileSync(join(it.user, `${pair}.open`), '');
    writeFileSync(join(it.local, 'fyd'), 'half');
    rmSync(join(it.root, 'running'));
    Bun.sleepSync(1_100);
    expect(it.run().code).toBe(0);
    expect(it.kept()).toEqual([pair]);
    expect(existsSync(join(it.user, `${pair}.open`))).toBe(false);
    expect(it.back().code).toBe(0);
    expect(it.build()).toBe('fyd old');
  });

  test('after an update by an older updater, which deletes the old programs at the end: the installer kept them, and back takes them', () => {
    const it = updated();
    const pair = join(it.user, it.kept()[0] ?? '');
    renameSync(pair, `${pair}.kept`);
    expect(it.back().code).toBe(0);
    expect([it.data(), it.build(), it.running()]).toEqual(['old data', 'fyd old', true]);
    expect(it.folders(/[.]kept$/u)).toEqual([]);
  });

  test('programs kept twice are kept once, and the installer hears that this updater keeps them itself', () => {
    const it = machine({
      installer: `[ "$FY_UPDATE_KEEPS_PROGRAMS" = 1 ] || exit 1; tar -xzf "\${FY_INSTALL_RELEASES_URL#file://}/download/v5-preview/${ARCHIVE}" -C "$BIN_DIR"; : >"$HOME/../running"`,
    });
    expect(it.run().code).toBe(0);
    mkdirSync(join(it.user, `${it.kept()[0]}.kept`));
    expect(it.back().code).toBe(0);
    expect([it.build(), it.folders(/[.]kept$/u), it.kept().length]).toEqual(['fyd old', [], 1]);
  });

  test('and forward again: the newest version, and one more copy with the version from before', () => {
    const it = updated();
    expect(it.back().code).toBe(0);
    // The names of the folders hold the second.
    Bun.sleepSync(1_100);
    const ran = it.run();
    expect([ran.code, it.build()]).toEqual([0, 'fyd new']);
    expect([it.beside().length, it.kept().length]).toEqual([2, 1]);
  });

  test('the data is back before the programs: a program that cannot be put back never leaves an older one on newer data', () => {
    const it = updated();
    it.wrapMove('.fy.back', `[ "$(cat '${it.home}/data')" = 'old data' ] && : >'${it.root}/in-order'; exit 1`);
    const ran = it.back();
    expect(ran.code).toBe(1);
    expect(existsSync(join(it.root, 'in-order'))).toBe(true);
    expect(ran.last).toStartWith(
      '❌ NOT done. The older data is in place, but not the whole older version: run this line again.',
    );
    expect([it.data(), it.copied(it.beside()[0] ?? ''), it.running()]).toEqual(['old data', 'old data', true]);
    expect(it.halves()).toEqual([]);
  });

  test('a copy whose version is gone is no way back, and neither is a version whose copy is gone', () => {
    const it = updated();
    const [copy = '', programs = ''] = [it.beside()[0], it.kept()[0]];
    renameSync(join(it.user, programs), join(it.user, 'elsewhere'));
    const without = it.back();
    expect(without.said).toContain('there is no copy with its version beside');
    renameSync(join(it.user, 'elsewhere'), join(it.user, programs));
    renameSync(join(it.user, copy), join(it.user, 'elsewhere'));
    expect(it.back().said).toContain('there is no copy with its version beside');
    expect(it.back().calls).toEqual([]);
    untouched(it);
  });

  test('nobody presses Enter: nothing is touched', () => {
    const it = updated();
    const ran = it.back({}, '');
    expect([ran.code, ran.calls, ran.last]).toEqual([1, [], '❌ NOT done. Nothing was changed.']);
    untouched(it);
  });

  test('says before it asks: the app may not work with the older version, and a removed device gets in again', () => {
    const { said } = updated().back();
    const asked = said.indexOf('Press Enter to go back');
    for (const word of ['The app in your browser stays new', 'fy device revoke']) {
      expect(said.indexOf(word)).toBeGreaterThan(-1);
      expect(said.indexOf(word)).toBeLessThan(asked);
    }
  });

  test('typed in a terminal of the app, or in a shell started from one: refused before the question', () => {
    const typed = updated({ ferrets: { tty: 'not a tty' } });
    const child = updated();
    for (const [it, env] of [
      [typed, {}],
      [child, { TMUX: `${join(child.home, 'state/terminals/tmux.sock')},1,0` }],
    ] as const) {
      const ran = it.back(env);
      expect(ran.said).toContain("this terminal is one of Ferretry's own");
      expect(ran.said).not.toContain('Press Enter');
      untouched(it);
    }
  });

  test('ferrets that do not end: nothing is renamed and the version stays', () => {
    const it = updated({ ferrets: { pane: process.pid } });
    const ran = it.back();
    expect(ran.said).toContain('did not end within 20 seconds');
    expect(ran.last).toStartWith('❌ NOT done. Your data was not changed, but your ferrets were ended.');
    untouched(it);
  });

  test('a daemon that starts before the folders are renamed: nothing is renamed', () => {
    const it = updated({ before: { 'tmux -S': 'case "$*" in *kill-server) start-a-daemon ;; esac' } });
    const ran = it.back();
    expect([ran.code, ran.said.includes('Ferretry was started meanwhile')]).toEqual([1, true]);
    untouched(it);
  });

  test('a new folder that appears between the two renames is never moved into, and nobody is told they are back', () => {
    const it = updated();
    it.wrapMove('-back-', `mkdir -p '${it.home}/state'`);
    const ran = it.back();
    expect(ran.code).not.toBe(0);
    expect(ran.said).not.toContain('You are back');
    expect(ran.last).toContain('rename one of them to');
    expect(it.build()).toBe('fyd new');
  });

  test('Ctrl-C while the folder is moved aside: the move is finished and the last line is true', () => {
    const it = updated();
    it.wrapMove('-newer-', 'kill -INT "$PPID"');
    const ran = it.back();
    expect([ran.code, it.data(), it.build(), it.running()]).toEqual([0, 'old data', 'fyd old', true]);
    expect(ran.last).toStartWith('✅ You are back.');
  });

  test('a run that was cut off between the two renames: the next one says where the data is and how to go on', () => {
    const it = updated();
    const moved = join(it.user, '.ferretry-newer-20990101-000000');
    renameSync(it.home, moved);
    const ran = it.back();
    expect(ran.said).toContain(`Run mv -T '${moved}' '${it.home}', then this line again`);
    expect(ran.calls).toEqual([]);
    renameSync(moved, it.home);
    expect(it.back().code).toBe(0);
    expect(it.data()).toBe('old data');
  });

  test('not enough room for one more copy: nothing is stopped', () => {
    const it = updated();
    it.fillDisk();
    const ran = it.back();
    expect(ran.said).toContain('not enough free disk space');
    expect(ran.calls).toEqual([]);
    untouched(it);
  });
});

test('installed by Nix: the Nix script gets the word back, and the name of the entry when one is given', () => {
  const it = machine({ fy: 'nix' });
  // The download is answered by a script that says what it was asked.
  rmSync(join(it.root, 'bin/curl'));
  writeFileSync(
    join(it.root, 'bin/curl'),
    `#!${BASH}\nwhile [ $# -gt 1 ]; do [ "$1" != -o ] || echo 'echo "asked: $*"' >"$2"; shift; done\n`,
  );
  chmodSync(join(it.root, 'bin/curl'), 0o755);
  expect(it.back().last).toBe('asked: back');
  expect(it.run().last).toBe('asked: update');
});

test('installed by Nix: the installer never runs, also when the Nix update cannot be downloaded', () => {
  const it = machine({ fy: 'nix' });
  const ran = it.run({ https_proxy: 'http://127.0.0.1:9' });
  expect(ran.code).toBe(1);
  expect(ran.said).toContain('the Nix update could not be downloaded');
  expect(ran.last).toBe('❌ NOT done. Nothing was changed.');
  expect(ran.calls).toEqual([]);
});

test('a download cut at any line does nothing and says so', () => {
  const it = machine();
  const lines = readFileSync(SCRIPT, 'utf8').split('\n');
  for (const at of [5, 40, Math.floor(lines.length / 2), lines.length - 3]) {
    const cut = join(it.root, 'cut.sh');
    writeFileSync(cut, lines.slice(0, at).join('\n'));
    const ran = Bun.spawnSync([BASH, cut], { env: { HOME: it.user, PATH: join(it.root, 'bin') } });
    expect(ran.exitCode, `${String(at)} lines`).not.toBe(0);
  }
  expect(it.running()).toBe(true);
  expect(it.beside()).toEqual([]);
});

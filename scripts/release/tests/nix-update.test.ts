/**
 * `scripts/release/nix-update.sh`, run for real against a made-up home and stub `fy`, `nix` and `tmux` programs. The stubs
 * write every call into one log, so a case can say what ran, in which order, and above all what did NOT run. PATH holds the
 * stubs and the plain tools only: no case can reach a real Ferretry or a real nix profile of the machine it runs on.
 */
import { afterEach, describe as describeAnywhere, expect, test as testAnywhere } from 'bun:test';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { BASH, type Machine, SCRIPT, TRACE_AFTER_THE_MARK, cleanUp, machine, touched } from './nix-update-machine.ts';

// The script refuses every other system before it does anything.
const describe = describeAnywhere.skipIf(process.platform !== 'linux');
const test = testAnywhere.skipIf(process.platform !== 'linux');

afterEach(cleanUp);

describe('refuses a machine that is not a Nix install of Ferretry 5, before anything is stopped', () => {
  const refused: readonly (readonly [string, Machine])[] = [
    ['a Ferretry 4 folder', { homeJson: false }],
    ['fy of version 4', { version: '4.297.4' }],
    ['a version whose second number is 5', { version: '4.5.0' }],
    ['no such entry in the nix profile', { entry: false }],
    ['fy on PATH is not the one of the nix entry', { otherFy: true }],
  ];
  for (const [name, made] of refused)
    for (const mode of ['update', 'back'])
      test(`${mode}: ${name}`, () => {
        const it = machine(made);
        const ran = it.run([mode], '\n');
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('this is not a Nix install of Ferretry 5');
        expect(ran.err).toContain('NOT done. Nothing was changed.');
        expect(touched(it.calls())).toEqual([]);
        expect(it.running()).toBe(true);
        expect(it.beside()).toEqual(['.ferretry']);
      });

  test('FY_DAEMON_BIN names another program: refused, because the restart would run that one', () => {
    const it = machine({ env: { FY_DAEMON_BIN: '/elsewhere/fyd' } });
    const ran = it.run(['update']);
    expect(ran.err).toContain('unset FY_DAEMON_BIN');
    expect(touched(it.calls())).toEqual([]);
  });

  for (const [name, code] of [
    ['a shell that cannot reach the service (su, sudo, cron): refused before anything is stopped', 1],
    ['a shell that reaches the service: goes on', 0],
  ] as const)
    test(name, () => {
      const it = machine({ before: { 'systemctl --user': `exit ${String(code)}` } });
      const units = join(it.home, '../.config/systemd/user');
      mkdirSync(units, { recursive: true });
      writeFileSync(join(units, 'fyd.service'), '');
      const ran = it.run(['update']);
      expect(ran.code).toBe(code);
      expect(ran.err.includes('cannot reach the service Ferretry runs in')).toBe(code === 1);
      expect(it.calls().includes('fy daemon stop')).toBe(code === 0);
    });

  test('FY_HOME in a folder that does not exist: the reason is said', () => {
    const ran = machine().run(['update'], '', { FY_HOME: '/nowhere/at/all' });
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('/nowhere/at/all is not a Ferretry 5 folder');
  });

  test('no word at the end of the line: nothing runs', () => {
    const it = machine();
    expect(it.run([]).code).toBe(1);
    expect(it.calls()).toEqual([]);
  });
});

describe('update', () => {
  test('builds, stops, copies, upgrades and starts again, in this order; the copy holds the old data', () => {
    const it = machine();
    const ran = it.run(['update']);
    expect(ran.err).toBe('');
    expect(ran.code).toBe(0);
    expect(touched(it.calls())).toEqual([
      'nix build --no-link --print-out-paths --refresh git+https://example.test/repo?ref=branch#packages.x.v5',
      'fy daemon stop',
      'nix profile upgrade --refresh v5',
      'fy daemon restart',
    ]);
    const [, copy = '', generation = ''] = it.beside();
    expect(copy).toMatch(/^\.ferretry-before-\d{8}-\d{6}$/u);
    expect(generation).toBe(`${copy}.nix-generation`);
    expect(it.data(copy)).toBe('old data');
    expect(it.program()).toBe('new');
    expect(ran.out.trimEnd().split('\n').at(-1)).toContain('Ferretry is updated. The copy from before is at ');
  });

  test('the settings a person gave Nix stay, and the switched-off commands come on top', () => {
    const it = machine({
      before: { 'nix profile upgrade': '[ "${NIX_CONFIG%%$\'\\n\'*}" = "access-tokens = none" ] || exit 1' },
      env: { NIX_CONFIG: 'access-tokens = none' },
    });
    expect(it.run(['update']).code).toBe(0);
    expect(it.program()).toBe('new');
  });

  test('says what it will do in four sentences before it does anything', () => {
    const out = machine().run(['update']).out;
    expect(out.match(/^📝 [1-4]\. /gmu)).toHaveLength(4);
  });

  test('nothing new: Ferretry is not stopped and no copy is made', () => {
    const it = machine({ newest: 'old' });
    const ran = it.run(['update']);
    expect(ran.code).toBe(0);
    expect(ran.out).toMatch(/✅ You already have the newest version of .*#packages\.x\.v5\. Nothing was changed\./u);
    expect(it.calls()).not.toContain('fy daemon stop');
    expect(it.beside()).toEqual(['.ferretry']);
  });

  test('nothing new and Ferretry is off, as after a run that was cut off: it is started', () => {
    const it = machine({ newest: 'old' });
    it.stopDaemon();
    const ran = it.run(['update']);
    expect([ran.code, it.running()]).toEqual([0, true]);
    expect(ran.out.trimEnd().split('\n').at(-1)).toMatch(/Nothing was changed\. Ferretry was off and runs now$/u);
  });

  // The first is nix's word for an entry installed from github:…, the second for one from git+https://….
  for (const word of ['using cached version', 'continuing with the most recent version'])
    test(`nothing new, but GitHub did not answer nix (${word}): it does not say that this is the newest version`, () => {
      const it = machine({
        newest: 'old',
        before: { 'nix flake metadata': `echo "warning: unable to download: HTTP error 403; ${word}" >&2` },
      });
      const ran = it.run(['update']);
      expect(ran.code).toBe(1);
      expect(ran.err).toContain('GitHub did not answer just now');
      expect(ran.err).toContain('❌ NOT done.');
      expect(ran.out + ran.err).not.toContain('You already have the newest version');
      expect(touched(it.calls()).filter(call => !call.startsWith('nix build'))).toEqual([]);
    });

  test('the build fails: nix says why, then its own line, then the verdict, and nothing was touched', () => {
    const it = machine({ before: { 'nix build': 'echo "error: builder for foo failed" >&2; exit 1' } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    const lines = ran.err.trimEnd().split('\n');
    const own = lines.indexOf('❌ the new version could not be built');
    expect(own).toBeGreaterThan(lines.findIndex(line => line.includes('builder for foo failed')));
    expect(lines.at(-1)).toBe('❌ NOT done. Nothing was changed.');
    expect(own).toBeLessThan(lines.length - 1);
    expect(it.calls()).not.toContain('fy daemon stop');
    expect(touched(it.calls()).filter(call => !call.startsWith('nix build'))).toEqual([]);
  });

  describe('never backwards: FY_UPDATE_STAMP is the time of the programs it comes from', () => {
    const STAMP = 1_800_000_000;
    const unchanged = (it: ReturnType<typeof machine>): void => {
      expect(touched(it.calls()).filter(call => !call.startsWith('nix build'))).toEqual([]);
      expect(it.calls()).not.toContain('fy daemon stop');
      expect(it.calls().some(call => call.startsWith('nix build'))).toBe(false);
      expect(it.beside()).toEqual(['.ferretry']);
    };

    for (const [name, made] of [
      ['the same time', STAMP],
      ['an older time', STAMP - 5],
    ] as const)
      test(`the newest version was made at ${name}: it says so, builds nothing and stops nothing`, () => {
        const it = machine({ made });
        const ran = it.run(['update'], '', { FY_UPDATE_STAMP: String(STAMP) });
        expect(ran.code).toBe(0);
        expect(ran.out).toMatch(/✅ You already have the newest version of .*Nothing was changed\./u);
        unchanged(it);
        expect(it.program()).toBe('old');
      });

    test('the newest version was made later: it updates as it always did', () => {
      const it = machine({ made: STAMP + 1 });
      const ran = it.run(['update'], '', { FY_UPDATE_STAMP: String(STAMP) });
      expect(ran.code).toBe(0);
      expect(ran.out.trimEnd().split('\n').at(-1)).toContain('Ferretry is updated');
      expect(it.program()).toBe('new');
    });

    test('the time of the newest version cannot be read: NOT done, and nothing was changed', () => {
      const it = machine({ made: 'none' });
      const ran = it.run(['update'], '', { FY_UPDATE_STAMP: String(STAMP) });
      expect(ran.code).toBe(1);
      expect(ran.err).toContain('❌ NOT done.');
      expect(ran.err).toContain('could not read when the newest version was made');
      unchanged(it);
    });

    test('GitHub did not answer and nix took what it knew: that old time is not read as "the newest"', () => {
      const it = machine({
        made: STAMP,
        before: {
          'nix flake metadata': 'echo "warning: unable to download: HTTP error 403; using cached version" >&2',
        },
      });
      const ran = it.run(['update'], '', { FY_UPDATE_STAMP: String(STAMP + 100) });
      expect(ran.code).toBe(1);
      expect(ran.err).toContain('❌ NOT done.');
      expect(ran.out + ran.err).not.toContain('You already have the newest version');
      unchanged(it);
    });

    test('nothing new and Ferretry is off: it is started', () => {
      const it = machine({ made: STAMP });
      it.stopDaemon();
      const ran = it.run(['update'], '', { FY_UPDATE_STAMP: String(STAMP) });
      expect([ran.code, it.running()]).toEqual([0, true]);
      expect(ran.out.trimEnd().split('\n').at(-1)).toMatch(/Nothing was changed\. Ferretry was off and runs now$/u);
    });

    for (const word of ['', 'abc', '12x', '-5', '1.5', '0123', '1234567890123', ' 5'])
      test(`the value ${JSON.stringify(word)} is refused before anything starts`, () => {
        const it = machine({ made: STAMP + 1 });
        const ran = it.run(['update'], '', { FY_UPDATE_STAMP: word });
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('FY_UPDATE_STAMP must be a time in seconds');
        unchanged(it);
      });

    test('without the variable it is exactly as before: a version the flake already holds is not looked up by time', () => {
      const it = machine({ made: 'none' });
      const ran = it.run(['update']);
      expect(ran.code).toBe(0);
      expect(ran.out.trimEnd().split('\n').at(-1)).toContain('Ferretry is updated');
    });
  });

  const untouched: readonly (readonly [string, Machine])[] = [
    ['the build fails', { before: { 'nix build': 'exit 1' } }],
    ['the disk is too full', { freeKb: 1 }],
  ];
  for (const [name, made] of untouched)
    test(`${name}: the running daemon is not touched`, () => {
      const it = machine(made);
      const ran = it.run(['update']);
      expect(ran.code).toBe(1);
      expect(ran.err).toContain('NOT done. Nothing was changed.');
      expect(it.calls().filter(call => /^fy daemon (stop|start|restart)/u.test(call))).toEqual([]);
      expect(it.beside()).toEqual(['.ferretry']);
    });

  test('a daemon that came while the data was copied and does not answer: seen by its traces in run/', () => {
    const it = machine({
      before: { 'tar -C': TRACE_AFTER_THE_MARK },
    });
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('Ferretry was started meanwhile');
    expect(it.program()).toBe('old');
  });

  test('a daemon that is only starting while the data is copied, with nothing in run/ yet: no update, no good copy', () => {
    const it = machine({ before: { 'tar -C': 'start-a-daemon' } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('Ferretry was started meanwhile');
    expect(it.program()).toBe('old');
    expect(it.beside().filter(name => /-before-.*\d$/u.test(name))).toEqual([]);
  });

  test('a daemon that took its lock and is gone again: seen by the change time of the lock file', () => {
    // Until the file's change time is past the mark of the stop: file times go in whole ticks, and both can fall into one.
    const lock = '"$HOME/.ferretry/run/daemon.lock"';
    const takesTheLock = `m=$(find "$TMPDIR" -maxdepth 2 -name stopped)
      [ -z "$m" ] || until [ -n "$(find ${lock} -newercm "$m")" ]; do chmod 600 ${lock}; done`;
    const it = machine({ before: { 'fy daemon status': takesTheLock } });
    writeFileSync(join(it.home, 'run/daemon.lock'), '');
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('Ferretry was started meanwhile');
    expect(it.program()).toBe('old');
  });

  test('a daemon of another folder that starts meanwhile does not stand in the way', () => {
    const it = machine({ before: { 'tar -C': 'start-a-daemon /somewhere/else' } });
    expect(it.run(['update']).code).toBe(0);
    expect(it.program()).toBe('new');
  });

  test('a helper of a daemon that lives on, with no word of its folder: it is no daemon, and the update goes on', () => {
    const it = machine({ before: { 'tar -C': "start-a-daemon '' tails" } });
    const ran = it.run(['update']);
    expect(ran.err).toBe('');
    expect(ran.code).toBe(0);
    expect(it.program()).toBe('new');
  });

  test('Ferretry was off before: it is updated and started', () => {
    const it = machine();
    it.stopDaemon();
    const ran = it.run(['update']);
    expect(ran.code).toBe(0);
    expect(ran.out.trimEnd().split('\n').at(-1)).toEndWith('Ferretry was off and runs now');
    expect(it.program()).toBe('new');
    expect(it.running()).toBe(true);
  });

  test('Ferretry was off before and the new version cannot be built: nothing is changed, and it runs', () => {
    const it = machine({ before: { 'nix build': 'exit 1' } });
    it.stopDaemon();
    const ran = it.run(['update']);
    expect([ran.code, it.program(), it.running()]).toEqual([1, 'old', true]);
    expect(ran.err.trimEnd().split('\n').at(-1)).toBe(
      '❌ NOT done. Nothing was changed. Ferretry was off and runs now',
    );
  });

  test('back, left at its question while Ferretry is off: it stays off, as everything stays as it is', () => {
    const it = machine();
    expect(it.run(['update']).code).toBe(0);
    it.stopDaemon();
    expect(it.run(['back']).code).toBe(1);
    expect(it.running()).toBe(false);
  });

  test('Ferretry was off and somebody starts it during the update: it is started again on the new version', () => {
    const it = machine({ before: { 'nix profile upgrade': ': >"$HOME/../running"' } });
    it.stopDaemon();
    const ran = it.run(['update']);
    expect(ran.code).toBe(0);
    expect(it.calls().filter(call => call === 'fy daemon restart')).toHaveLength(1);
  });

  test('a copy that fails: no update, Ferretry runs again, and the unfinished copy is named', () => {
    const it = machine({ before: { 'tar -C': 'case "$*" in *-xpf*) exit 2 ;; esac' } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    expect(it.program()).toBe('old');
    expect(it.running()).toBe(true);
    expect(ran.err).toMatch(
      /NOT done\. Your data was not changed\. An unfinished copy is at .*\.part: you may delete it/u,
    );
  });

  test('a file that changes under the copy (exit 1 of tar) is no failure', () => {
    const it = machine({
      before: { 'tar -C': `case "$*" in *-cf*) '${Bun.which('tar') ?? '/usr/bin/tar'}' "$@"; exit 1 ;; esac` },
    });
    expect(it.run(['update']).code).toBe(0);
    expect(it.data(it.beside()[1])).toBe('old data');
  });

  test('the copy keeps rights, links and hard links as they are', () => {
    const it = machine();
    writeFileSync(join(it.home, 'login'), 'made up', { mode: 0o600 });
    linkSync(join(it.home, 'login'), join(it.home, 'login-too'));
    symlinkSync('login', join(it.home, 'login-link'));
    chmodSync(join(it.home, 'state'), 0o700);
    expect(it.run(['update']).code).toBe(0);
    const copy = join(it.home, '..', it.beside()[1] ?? '');
    expect(statSync(copy).mode).toBe(statSync(it.home).mode);
    expect(statSync(join(copy, 'login')).mode & 0o777).toBe(0o600);
    expect(statSync(join(copy, 'state')).mode & 0o777).toBe(0o700);
    expect(statSync(join(copy, 'login-too')).ino).toBe(statSync(join(copy, 'login')).ino);
    expect(readlinkSync(join(copy, 'login-link'))).toBe('login');
  });

  test('a reader that copies nothing and answers 1: no copy, no update', () => {
    const it = machine({ before: { 'tar -C': 'case "$*" in *-cf*) exit 1 ;; *) exit 0 ;; esac' } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('the copy failed');
    expect(it.program()).toBe('old');
  });

  test('nix does not say what it holds after the upgrade: that is not called updated', () => {
    const it = machine({
      before: { 'nix profile upgrade': ': >"$HOME/silent"', 'nix eval': '[ -e "$HOME/silent" ] && exit 1' },
    });
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('nix does not say which version it holds now');
    expect(ran.out).not.toContain('Ferretry is updated');
  });

  test('two runs at once: the second does nothing', () => {
    const it = machine();
    const lock = Bun.spawn([Bun.which('flock') ?? 'flock', join(it.home, 'home.json'), 'sleep', '20']);
    Bun.sleepSync(300);
    const ran = it.run(['update']);
    lock.kill();
    expect(ran.err).toContain('❌ an update runs already');
    expect(ran.err).not.toContain('another terminal');
    expect(touched(it.calls())).toEqual([]);
  });

  test('a daemon started while the data was copied: no update, and the copy is never taken for a good one', () => {
    const it = machine({ before: { 'fy daemon status': 'exit 0' } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('Ferretry was started meanwhile');
    expect(it.program()).toBe('old');
    expect(it.beside().filter(name => /-before-.*\d$/u.test(name))).toEqual([]);
    expect(it.running()).toBe(true);
    expect(it.run(['back'], '\n').err).toContain('there is no copy');
  });

  test('the upgrade fails: Ferretry runs again on the old version and the last line does not say updated', () => {
    const it = machine({ before: { 'nix profile upgrade': 'exit 1' } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    expect(it.running()).toBe(true);
    expect(it.data()).toBe('old data');
    expect(ran.out).not.toContain('Ferretry is updated');
    expect(ran.err.trimEnd().split('\n').at(-1)).toContain(
      'NOT done. Your data was not changed, and a copy of it is at ',
    );
  });

  test('nix says it upgraded but still holds the old version: that is not called updated', () => {
    const ran = machine({ before: { 'nix profile upgrade': 'exit 0' } }).run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('nix still holds the old version');
    expect(ran.out).not.toContain('Ferretry is updated');
  });

  test('the first start meets one that another terminal began: asked again, and it runs', () => {
    const it = machine({ before: { 'fy daemon restart': `[ -e "$0.once" ] || { : >"$0.once"; exit 1; }` } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(0);
    expect(it.running()).toBe(true);
    expect(ran.out).toContain('Ferretry is updated');
  });

  test('no entry is named: the one that fy belongs to is updated, whatever it is called', () => {
    const it = machine({ entryName: 'ferretry' });
    expect(it.run(['update']).code).toBe(0);
    expect(it.calls()).toContain('nix profile upgrade --refresh ferretry');
  });

  test('Ferretry does not start again: that is the last thing said, with the reason and the way back', () => {
    const ran = machine({ before: { 'fy daemon restart': 'echo "✖ the port is taken." >&2; exit 1' } }).run(['update']);
    expect(ran.code).toBe(1);
    const last = ran.err.trimEnd().split('\n').at(-1);
    expect(last).toStartWith('❌ Ferretry is updated.');
    expect(last).toContain(
      'But Ferretry does not run as it should yet: the port is taken. Wait a minute and run fy daemon status',
    );
    expect(last).toContain('How to go back: https://');
  });

  test('the restart gives up but the service comes up by itself a little later: no second restart, a green tick', () => {
    const it = machine({ before: { 'fy daemon restart': `: >"${'$'}{0%/bin/fy}/running"; exit 1` } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(0);
    expect(it.calls().filter(call => call === 'fy daemon restart')).toHaveLength(1);
    expect(ran.out.trimEnd().split('\n').at(-1)).toStartWith('✅ Ferretry is updated.');
  });

  test('Ferretry answers, but outside its service: no green tick', () => {
    const ran = machine({
      before: { 'fy daemon status': 'echo "fyd is serving, but OUTSIDE systemd — nothing supervises it"' },
    }).run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('If it is off or outside its service');
  });

  test('an update that failed and a start that failed: both are said', () => {
    const ran = machine({ before: { 'nix profile upgrade': 'exit 1', 'fy daemon restart': 'exit 1' } }).run(['update']);
    expect(ran.err).toMatch(/❌ NOT done\. .*But Ferretry does not run as it should yet/u);
  });
});

test('a download cut at any line does nothing and says so', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  const lines = text.trimEnd().split('\n');
  for (const kept of [4, 40, lines.length - 1]) {
    const it = machine();
    const cut = join(it.home, '..', 'cut.sh');
    writeFileSync(cut, `${lines.slice(0, kept).join('\n')}\n`);
    const ran = Bun.spawnSync([BASH, cut, 'update'], {
      env: { HOME: join(it.home, '..'), PATH: '/nowhere' },
      stderr: 'pipe',
    });
    expect(ran.exitCode).not.toBe(0);
    expect(it.calls()).toEqual([]);
  }
});

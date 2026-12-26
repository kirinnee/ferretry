/**
 * `scripts/release/nix-update.sh`, run for real against a made-up home and stub `fy`, `nix` and `tmux` programs. The stubs
 * write every call into one log, so a case can say what ran, in which order, and above all what did NOT run. PATH holds the
 * stubs and the plain tools only: no case can reach a real Ferretry or a real nix profile of the machine it runs on.
 */
import { afterEach, describe as describeAnywhere, expect, test as testAnywhere } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { insideFence } from '../../../packages/core/kernel/contract/home.ts';
import { largeFileRows, type Ran } from './large-files.ts';

// The script refuses every other system before it does anything.
const describe = describeAnywhere.skipIf(process.platform !== 'linux');
const test = testAnywhere.skipIf(process.platform !== 'linux');

const SCRIPT = join(import.meta.dir, '..', 'nix-update.sh');
const BASH = Bun.which('bash') ?? '/bin/bash';

/**
 * The stand-in for `tar` in 'a daemon that came while the data was copied': it writes the daemon's trace into `run/` a minute AFTER the
 * script's `scratch/stopped` mark, and refuses (exit 2) when that mark is not there yet. The script finds a trace with `find -newer
 * scratch/stopped` (strictly newer) and the file clock ticks in whole kernel ticks, so a trace written a few ms after the mark can carry
 * the mark's own time and be no newer. The mark's time plus a minute is newer in any tick, and a script that copied before it marked
 * still goes red (the mark is missing when the trace is written).
 */
const TRACE_AFTER_THE_MARK = [
  'm=$(find "$TMPDIR" -maxdepth 2 -name stopped | tail -n 1)',
  '[ -n "$m" ] || exit 2',
  'echo x >"$HOME/.ferretry/run/daemon.json"',
  'touch -d "@$(( $(date -r "$m" +%s) + 60 ))" "$HOME/.ferretry/run/daemon.json"',
].join('; ');
const REAL_TOOLS =
  'awk basename cat chmod cmp cut date df dirname du find flock grep ln mkdir mktemp mountpoint mv readlink rm sed sort tail touch tty uname'.split(
    ' ',
  );

const dirs: string[] = [];
const sockets: { stop: () => void }[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Machine {
  readonly version?: string;
  readonly homeJson?: boolean;
  readonly entry?: boolean;
  /** What the entry is called; `v5` when absent. */
  readonly entryName?: string;
  /** Shell lines a stub runs before its own answer, by the call it stands in front of (`nix profile upgrade`, `fy daemon stop`). */
  readonly before?: Readonly<Record<string, string>>;
  /** Free space `df` reports in KiB; the real `df` when absent. */
  readonly freeKb?: number;
  /** The build the branch holds now; `old` is what the profile holds. */
  readonly newest?: string;
  /** The process of a ferret's terminal; one that never ran when absent. */
  readonly pane?: number;
  readonly paneTty?: string;
  /** The `fy` on PATH is another one than the profile's. */
  readonly otherFy?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  /** The time (seconds) the newest version of the flake was made, as `nix flake metadata --json` says; `none` = it cannot be read. */
  readonly made?: number | 'none';
}

const machine = (made: Machine = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'nix-update-'));
  dirs.push(root);
  const bin = join(root, 'bin');
  const user = join(root, 'user');
  const home = join(user, '.ferretry');
  const profiles = join(user, 'profiles');
  const log = join(root, 'calls.log');
  const store = join(root, 'store');
  for (const dir of [
    bin,
    profiles,
    join(home, 'state/terminals'),
    join(home, 'run'),
    join(store, 'old/bin'),
    join(store, 'new/bin'),
  ])
    mkdirSync(dir, { recursive: true });
  for (const build of ['old', 'new'])
    symlinkSync(made.otherFy === true ? '/nowhere/fy' : join(bin, 'fy'), join(store, build, 'bin/fy'));
  sockets.push(Bun.listen({ unix: join(home, 'state/terminals/tmux.sock'), socket: { data: () => undefined } }));
  writeFileSync(join(root, 'ferrets'), '');
  for (const tool of REAL_TOOLS) symlinkSync(Bun.which(tool) ?? `/usr/bin/${tool}`, join(bin, tool));
  if (made.homeJson !== false) writeFileSync(join(home, 'home.json'), '{}');
  writeFileSync(join(home, 'state/board'), 'old data');
  writeFileSync(join(root, 'running'), '');
  symlinkSync('profile-7-link', join(profiles, 'profile'));
  writeFileSync(join(profiles, 'profile-7-link'), 'old');
  symlinkSync(join(profiles, 'profile'), join(user, '.nix-profile'));
  writeFileSync(log, '');

  const stub = (name: string, body: string): void => {
    rmSync(join(bin, name), { force: true });
    const hooks = Object.entries(made.before ?? {})
      .filter(([call]) => call.startsWith(`${name} `))
      .map(([call, act]) => `case "$*" in "${call.slice(name.length + 1)}"*) ${act} ;; esac`);
    writeFileSync(join(bin, name), [`#!${BASH}`, `echo "${name} $*" >>'${log}'`, ...hooks, body, ''].join('\n'));
    chmodSync(join(bin, name), 0o755);
  };
  stub(
    'fy',
    `case "$*" in
      --version) echo '${made.version ?? '5.0.0'}' ;;
      'daemon stop') rm -f '${root}/running' ;;
      'daemon restart') : >'${root}/running' ;;
      'daemon status') [ -e '${root}/running' ] ;;
    esac`,
  );
  stub(
    'nix',
    `case "\${NIX_CONFIG:-}" in
      *'extra-experimental-features = nix-command flakes') ;;
      *) echo "error: experimental Nix feature 'nix-command' is disabled" >&2; exit 1 ;;
    esac
    held="$(cat '${profiles}/profile')"
    case "$*" in
      'profile list --json') echo '{}' ;;
      'flake metadata'*) ${made.made === 'none' ? 'exit 1' : `echo '{"lastModified": ${String(made.made ?? 1)}}'`} ;;
      *lastModified*) printf %s '${String(made.made ?? 1)}' ;;
      *attrNames*) printf '%s\n' "other /nowhere" "${made.entryName ?? 'v5'} ${store}/$held" ;;
      *storePaths*) ${made.entry === false ? 'exit 1' : `printf %s "${store}/$held"`} ;;
      *originalUrl*) printf %s 'git+https://example.test/repo?ref=branch' ;;
      *attrPath*) printf %s 'packages.x.v5' ;;
      build*) echo '${store}/${made.newest ?? 'new'}' ;;
      'profile upgrade'*) echo '${made.newest ?? 'new'}' >'${profiles}/profile-8-link'; ln -sfn profile-8-link '${profiles}/profile' ;;
      'profile rollback'*) ln -sfn "profile-\${*: -1}-link" '${profiles}/profile' ;;
    esac`,
  );
  stub('tar', `exec '${Bun.which('tar') ?? '/usr/bin/tar'}' "$@"`);
  stub('sleep', ':');
  stub('systemctl', ':');
  // The real one waits until the whole disk is written, whoever filled it: seconds on a busy server.
  stub('sync', ':');
  stub(
    'tmux',
    `[ -e '${root}/ferrets' ] || exit 1
    case "$*" in
      *list-sessions*) echo fy-one; echo fy-two; echo fy-webterm-one; echo other ;;
      *pane_pid*) echo ${String(made.pane ?? 999_999_999)} ;;
      *pane_tty*) echo '${made.paneTty ?? '/dev/pts/none'}' ;;
      *kill-server) rm -f '${root}/ferrets' ;;
    esac`,
  );
  // A daemon in its first seconds: its program runs, and nothing is in `run/` yet. The first word names another folder it serves.
  // It is a shell under the daemon's name that waits at an empty pipe, and ends by itself once this case's folder is gone. The second
  // word is the first word of its command line: a helper of a daemon runs the same program, as `fyd tails`.
  const daemon = join(root, 'fyd');
  const pipe = join(root, 'pipe');
  copyFileSync(BASH, daemon);
  chmodSync(daemon, 0o755);
  Bun.spawnSync(['mkfifo', pipe]);
  for (const word of ['daemon', 'tails'])
    writeFileSync(join(root, word), 'exec 3<>"$1"; while [ -e "$1" ]; do read -r -t 0.1 _ <&3; done');
  stub(
    'start-a-daemon',
    `[ -z "\${1:-}" ] || export FY_HOME="$1"
    cd '${root}'
    '${daemon}' "\${2:-daemon}" '${pipe}' </dev/null >/dev/null 2>&1 &
    until [ "$(readlink "/proc/$!/exe")" = '${daemon}' ]; do :; done`,
  );
  if (made.freeKb !== undefined) stub('df', `printf 'h\\nd 1 1 ${String(made.freeKb)} 1%% /\\n'`);

  const run = (args: readonly string[], stdin = '', env: Readonly<Record<string, string>> = {}) => {
    const ran = Bun.spawnSync([BASH, SCRIPT, ...args], {
      env: { HOME: user, PATH: bin, TMPDIR: root, ...made.env, ...env },
      stdin: Buffer.from(stdin),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: ran.exitCode, out: ran.stdout.toString(), err: ran.stderr.toString() };
  };
  return {
    home,
    run,
    calls: (): string[] => readFileSync(log, 'utf8').split('\n').filter(Boolean),
    clearCalls: (): void => writeFileSync(log, ''),
    beside: (): string[] =>
      readdirSync(user)
        .filter(name => name.startsWith('.ferretry'))
        .sort(),
    data: (folder = '.ferretry'): string => readFileSync(join(user, folder, 'state/board'), 'utf8'),
    write: (text: string): void => writeFileSync(join(home, 'state/board'), text),
    stopDaemon: (): void => rmSync(join(root, 'running')),
    removeTool: (name: string): void => rmSync(join(bin, name)),
    /** Run `act` right after the folder was moved aside. */
    wrapMove: (act: string): void =>
      stub('mv', `'${Bun.which('mv') ?? '/bin/mv'}' "$@" || exit 1; case "$*" in *-newer-*) ${act} ;; esac`),
    running: (): boolean => existsSync(join(root, 'running')),
    program: (): string => readFileSync(join(profiles, 'profile'), 'utf8').trim(),
    otherProfileChange: (): void => {
      writeFileSync(join(profiles, 'profile-9-link'), 'new');
      rmSync(join(profiles, 'profile'));
      symlinkSync('profile-9-link', join(profiles, 'profile'));
    },
    cleanOldGenerations: (): void => rmSync(join(profiles, 'profile-7-link')),
    failMove: (word: string): void =>
      stub('mv', `case "$*" in *${word}*) exit 1 ;; esac; exec '${Bun.which('mv') ?? '/bin/mv'}' "$@"`),
    restoreMove: (): void => {
      rmSync(join(bin, 'mv'), { force: true });
      symlinkSync(Bun.which('mv') ?? '/usr/bin/mv', join(bin, 'mv'));
    },
  };
};

const touched = (calls: readonly string[]): string[] =>
  calls.filter(call => /daemon (stop|restart|start)|profile (upgrade|rollback)|kill-server|^nix build/u.test(call));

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

describe('back', () => {
  const updated = (made: Machine = {}) => {
    const it = machine(made);
    expect(it.run(['update']).code).toBe(0);
    it.write('new data');
    it.clearCalls();
    return it;
  };

  test('brings back the program and the data, ends the ferrets first, and keeps the newer data and the copy', () => {
    const it = updated();
    const ran = it.run(['back'], '\n');
    expect(ran.err).toBe('');
    expect(ran.code).toBe(0);
    expect(touched(it.calls())).toEqual([
      'fy daemon stop',
      `tmux -S ${it.home}/state/terminals/tmux.sock kill-server`,
      'nix profile rollback --to 7',
      'fy daemon restart',
    ]);
    expect(ran.out).toContain('It ends the ferrets that run now (2) and closes the terminals open in the app.');
    expect(it.data()).toBe('old data');
    expect(it.program()).toBe('old');
    const newer = it.beside().find(name => name.includes('-newer-')) ?? '';
    expect(it.data(newer)).toBe('new data');
    expect(it.beside().filter(name => /-before-.*\d$/u.test(name))).toHaveLength(1);
    // Each of them holds logins and secrets, so Ferretry's file tools must refuse them as they refuse the home.
    for (const name of it.beside()) expect(insideFence(it.home, join(it.home, '..', name)), name).toBe(true);
  });

  test('another change to the nix profile since the update: it still finds the build of the copy', () => {
    const it = updated();
    it.otherProfileChange();
    expect(it.run(['back'], '\n').code).toBe(0);
    expect(it.program()).toBe('old');
  });

  test('the stop is refused: the daemon is not started a second time, and nothing says it is down', () => {
    const it = updated({ before: { 'fy daemon stop': `[ -e "$0.once" ] && exit 1; : >"$0.once"` } });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('Ferretry could not be stopped');
    expect(ran.err.trimEnd().split('\n').at(-1)).toContain('NOT done. Nothing was changed.');
    expect(ran.err).not.toContain('does not run as it should');
    expect(it.calls()).not.toContain('fy daemon restart');
    expect(it.data()).toBe('new data');
  });

  test('a signal while it copies: Ferretry runs again, and it is not called done', () => {
    const it = machine({ before: { 'tar -C': 'kill -INT "$PPID"' } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(130);
    expect(ran.err).toContain('NOT done. Your data was not changed.');
    expect(it.running()).toBe(true);
    expect(it.program()).toBe('old');
  });

  test('a second Ctrl-C while Ferretry starts again does not leave it stopped', () => {
    const it = machine({ before: { 'tar -C': 'kill -INT "$PPID"', 'fy daemon restart': 'kill -INT "$PPID"' } });
    const ran = it.run(['update']);
    expect(it.running()).toBe(true);
    expect(ran.err).toContain('NOT done.');
  });

  const started = 'Ferretry was started meanwhile';
  test('a daemon started before the folders are renamed: nothing is renamed', () => {
    const it = updated({ before: { 'nix profile rollback': 'echo x >"$HOME/.ferretry/run/daemon.json"' } });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain(started);
    expect(it.data()).toBe('new data');
    expect(it.beside().some(name => name.includes('-newer-'))).toBe(false);
  });

  test('a daemon that is only starting before the folders are renamed: nothing is renamed', () => {
    const it = updated({ before: { 'nix profile rollback': 'start-a-daemon' } });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain(started);
    expect(it.data()).toBe('new data');
    expect(it.beside().some(name => name.includes('-newer-'))).toBe(false);
  });

  test('a daemon that shows only after the renames: nobody is told they are back, and no folder is moved again', () => {
    const it = updated();
    it.wrapMove('start-a-daemon');
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain(started);
    expect(ran.err).toMatch(/NOT done\. The older version and the older data are in place, .* is untouched/u);
    expect(ran.out + ran.err).not.toContain('You are back');
    expect(it.data()).toBe('old data');
    expect(it.data(it.beside().find(name => name.includes('-newer-')))).toBe('new data');
    expect(it.data(it.beside().find(name => /-before-.*\d$/u.test(name)))).toBe('old data');
    expect(touched(it.calls()).at(-1)).toBe('fy daemon restart');
  });

  test('a helper of a daemon that lives on, before and after the renames: you are back', () => {
    const it = updated({ before: { 'nix profile rollback': "start-a-daemon '' tails" } });
    const ran = it.run(['back'], '\n');
    expect(ran.out).toContain('You are back.');
    expect(ran.code).toBe(0);
    expect(it.data()).toBe('old data');
  });

  test('a new home that appears between the two renames is never moved into, and nobody is told they are back', () => {
    const it = updated();
    it.wrapMove('mkdir -p "$HOME/.ferretry/state"');
    const ran = it.run(['back'], '\n');
    expect(ran.code).not.toBe(0);
    expect(ran.out).not.toContain('You are back');
    expect(ran.err).toContain('rename one of them to');
  });

  test('ferrets that do not end: nothing is renamed and the version stays', () => {
    const it = updated({ pane: process.pid });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('did not end within 20 seconds');
    expect(it.data()).toBe('new data');
    expect(it.program()).toBe('new');
    expect(it.running()).toBe(true);
  });

  test('Ctrl-C while the folder is moved aside: the move is finished and the last line is true', () => {
    const it = updated();
    it.wrapMove('kill -INT "$PPID"');
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(0);
    expect(ran.out).toContain('You are back');
    expect(it.data()).toBe('old data');
    expect(it.running()).toBe(true);
  });

  test('the newest copy was deleted by hand: the older one is taken', () => {
    const it = updated();
    writeFileSync(join(it.home, '..', '.ferretry-before-29990101-000000.nix-generation'), '8\n/nowhere\n');
    expect(it.run(['back'], '\n').code).toBe(0);
    expect(it.data()).toBe('old data');
  });

  // Each run looks through every process of the computer: seconds on a busy server.
  test('a process an ended ferret left behind is found by its terminal, also by a later run', () => {
    const it = updated();
    const left = Bun.spawn([Bun.which('sleep') ?? 'sleep', '60'], {
      env: { TMUX: `${it.home}/state/terminals/tmux.sock,1,0` },
    });
    const ran = it.run(['back'], '\n');
    // The names of folders hold the second; the wait of 20 s between two runs is a stand-in here.
    Bun.sleepSync(1_100);
    const again = it.run(['back'], '\n');
    left.kill();
    expect(ran.err).toContain(`(kill ${String(left.pid)})`);
    expect(again.err).toContain(`(kill ${String(left.pid)})`);
    expect(it.data()).toBe('new data');
  }, 60_000);

  test('the folder is a link: a process that carries the name of the link is found too', () => {
    const it = updated();
    const link = join(it.home, '..', 'linked');
    symlinkSync(it.home, link);
    const left = Bun.spawn([Bun.which('sleep') ?? 'sleep', '60'], {
      env: { TMUX: `${link}/state/terminals/tmux.sock,1,0` },
    });
    const ran = it.run(['back'], '\n', { FY_HOME: link });
    left.kill();
    expect(ran.err).toContain(`${String(left.pid)} (`);
    expect(it.data()).toBe('new data');
  }, 60_000);

  test('a shell that was started from a terminal of the app: refused, because back would wait for itself', () => {
    const it = updated();
    const ran = it.run(['back'], '\n', { TMUX: `${it.home}/state/terminals/tmux.sock,1,0` });
    expect(ran.err).toContain("this terminal is one of Ferretry's own");
    expect(touched(it.calls())).toEqual([]);
  });

  test('typed in a terminal of the app: refused before the question, because back would close it', () => {
    const it = updated({ paneTty: 'not a tty' });
    const ran = it.run(['back'], '\n');
    expect(ran.err).toContain("this terminal is one of Ferretry's own");
    expect(touched(it.calls())).toEqual([]);
  });

  test('a run that was cut off between the two renames: the next one says where the data is and how to go on', () => {
    const it = updated();
    const user = join(it.home, '..');
    renameSync(it.home, join(user, '.ferretry-newer-20990101-000000'));
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain(
      `Run mv -T '${user}/.ferretry-newer-20990101-000000' '${user}/.ferretry', then this line again`,
    );
    expect(it.calls()).toEqual([]);
    renameSync(join(user, '.ferretry-newer-20990101-000000'), it.home);
    expect(it.run(['back'], '\n').code).toBe(0);
    expect(it.data()).toBe('old data');
  });

  test('the same cut with a linked folder: looked for beside the real one', () => {
    const it = updated();
    const user = join(it.home, '..');
    symlinkSync(it.home, join(user, 'linked'));
    renameSync(it.home, join(user, '.ferretry-newer-20990101-000000'));
    const ran = it.run(['back'], '\n', { FY_HOME: join(user, 'linked') });
    expect(ran.err).toContain(`Run mv -T '${user}/.ferretry-newer-20990101-000000' '${user}/.ferretry', then`);
  });

  test('says before it asks: the app may not work with the older version, and a removed device gets in again', () => {
    const ran = updated().run(['back'], '\n');
    const said = ran.out.split('\n');
    const asked = said.findIndex(line => line.includes('Press Enter to go back'));
    for (const word of ['The app in your browser stays new', 'fy device revoke']) {
      const at = said.findIndex(line => line.includes(word));
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(asked);
    }
  });

  test('without tmux the ferrets could not be ended: refused before the question', () => {
    const it = updated();
    it.removeTool('tmux');
    const ran = it.run(['back'], '\n');
    expect(ran.err).toContain('tmux is not there');
    expect(ran.out).not.toContain('Press Enter');
    expect(touched(it.calls())).toEqual([]);
  });

  test('nobody presses Enter: nothing is touched', () => {
    const it = updated();
    const ran = it.run(['back']);
    expect(ran.code).toBe(1);
    expect(touched(it.calls())).toEqual([]);
    expect(it.data()).toBe('new data');
  });

  test('the old version was cleaned from nix: refused before anything is stopped', () => {
    const it = updated();
    it.cleanOldGenerations();
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('was cleaned from Nix');
    expect(touched(it.calls())).toEqual([]);
  });

  test('nix goes back to another version than the one of the copy: the data is not moved', () => {
    const it = updated({ before: { 'nix profile rollback': 'exit 0' } });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('nix did not go back to the version of that copy');
    expect(ran.out).not.toContain('You are back');
    expect(it.data()).toBe('new data');
  });

  test('the rollback fails: the newer data stays where it is and Ferretry runs again', () => {
    const it = updated({ before: { 'nix profile rollback': 'exit 1' } });
    expect(it.run(['back'], '\n').code).toBe(1);
    expect(it.data()).toBe('new data');
    expect(it.running()).toBe(true);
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

const ranOf = (ran: { readonly code: number; readonly out: string; readonly err: string }): Ran => {
  const text = `${ran.out}${ran.err}`;
  return { code: ran.code, text, last: text.trim().split('\n').at(-1) ?? '' };
};
largeFileRows(describe, test, options => {
  const it = machine(options?.freeKb === undefined ? {} : { freeKb: options.freeKb });
  return {
    home: it.home,
    roomBase: 0,
    update: () => ranOf(it.run(['update'])),
    back: () => ranOf(it.run(['back'], '\n')),
    failMove: it.failMove,
    restoreMove: it.restoreMove,
  };
});

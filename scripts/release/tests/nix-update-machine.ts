/**
 * The made-up machine the tests of `scripts/release/nix-update.sh` run it on: `nix-update.test.ts`,
 * `nix-update-back.test.ts` and `nix-update-large-files.test.ts`.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SCRIPT = join(import.meta.dir, '..', 'nix-update.sh');
export const BASH = Bun.which('bash') ?? '/bin/bash';

/**
 * The stand-in for `tar` in 'a daemon that came while the data was copied': it writes the daemon's trace into `run/` a minute AFTER the
 * script's `scratch/stopped` mark, and refuses (exit 2) when that mark is not there yet. The script finds a trace with `find -newer
 * scratch/stopped` (strictly newer) and the file clock ticks in whole kernel ticks, so a trace written a few ms after the mark can carry
 * the mark's own time and be no newer. The mark's time plus a minute is newer in any tick, and a script that copied before it marked
 * still goes red (the mark is missing when the trace is written).
 */
export const TRACE_AFTER_THE_MARK = [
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
/** Ends what the machines of one test left; every test file calls it after each test. */
export const cleanUp = (): void => {
  for (const socket of sockets.splice(0)) socket.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
};

export interface Machine {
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

export const machine = (made: Machine = {}) => {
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

/** The calls that touch the machine: a stop, a start, a change of the profile. */
export const touched = (calls: readonly string[]): string[] =>
  calls.filter(call => /daemon (stop|restart|start)|profile (upgrade|rollback)|kill-server|^nix build/u.test(call));

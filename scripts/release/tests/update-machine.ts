/**
 * The made-up machine the tests of `scripts/release/update.sh` run it on: `update.test.ts` and `update-large-files.test.ts`.
 */
import { createHash } from 'node:crypto';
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

export const SCRIPT = join(import.meta.dir, '..', 'update.sh');
export const BASH = Bun.which('bash') ?? '/bin/bash';
const TOOLS =
  'awk basename bash cat cmp cp curl cut date df dirname du find flock grep gzip head mkdir mktemp mountpoint mv readlink rm sha256sum sort tail touch tty uname'.split(
    ' ',
  );
export const ARCHIVE = `fy_linux_${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tar.gz`;
/** The time of the commit the release here was built from, as `preview.txt` names it. */
export const STAMP = 1_798_300_000;

const dirs: string[] = [];
const sockets: { stop(force?: boolean): void }[] = [];
/** Ends what the machines of one test left; every test file calls it after each test. */
export const cleanUp = (): void => {
  for (const socket of sockets.splice(0)) socket.stop(true);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
};

export interface Machine {
  readonly version?: string;
  /** Where the program `fy` on PATH really is. */
  readonly fy?: 'installer' | 'nix' | 'elsewhere' | 'none';
  readonly running?: boolean;
  /** The release holds the programs that are installed already. */
  readonly nothingNew?: boolean;
  /** The service is the one of a Nix install. */
  readonly nixService?: boolean;
  readonly noTmux?: boolean;
  /** The folder is a link to another place. */
  readonly linked?: boolean;
  /** Shell lines a stub runs before its own answer, by the call it stands in front of. */
  readonly before?: Readonly<Record<string, string>>;
  /** What the made-up installer does. */
  readonly installer?: string;
  readonly brokenSum?: 'preview.txt' | 'install.sh';
  /**
   * A shell line run BEFORE each download: $N is its number (1, 2, ...), $D the folder of the release, where every file has a right copy with
   * `.right` behind its name. A failing line is a line that broke.
   */
  readonly duringDownload?: string;
  readonly missing?: string;
  readonly freeKb?: number;
  /** Two ferrets and a terminal of the app run in Ferretry's own tmux; `pane` is the process of their first one. */
  readonly ferrets?: { readonly pane?: number; readonly tty?: string };
}

export const machine = (made: Machine = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'update-'));
  dirs.push(root);
  const bin = join(root, 'bin');
  const user = join(root, 'user');
  const local = join(user, '.local/bin');
  const real = made.linked === true ? join(root, 'disk/data') : join(user, '.ferretry');
  const log = join(root, 'calls.log');
  const release = join(root, 'release/download/v5-preview');
  const programs = join(root, 'programs');
  for (const dir of [bin, local, join(real, 'run'), release, programs]) mkdirSync(dir, { recursive: true });
  if (made.linked === true) symlinkSync(real, join(user, '.ferretry'));
  for (const tool of TOOLS) symlinkSync(Bun.which(tool) ?? `/usr/bin/${tool}`, join(bin, tool));
  writeFileSync(join(real, 'home.json'), '{}');
  writeFileSync(join(real, 'data'), 'old data');
  writeFileSync(log, '');
  if (made.running !== false) writeFileSync(join(root, 'running'), '');

  const program = (path: string, name: string, body: string): void => {
    const hooks = Object.entries(made.before ?? {})
      .filter(([call]) => call.startsWith(`${name} `))
      .map(([call, act]) => `case "$*" in "${call.slice(name.length + 1)}"*) ${act} ;; esac`);
    rmSync(path, { force: true });
    writeFileSync(path, [`#!${BASH}`, `echo "${name} $*" >>'${log}'`, ...hooks, body, ''].join('\n'));
    chmodSync(path, 0o755);
  };
  const fy = (build: string): string => `# build ${build}
    case "$*" in
      --version) echo '${made.version ?? '5.0.0'}' ;;
      'daemon stop') rm -f '${root}/running' ;;
      'daemon restart') : >'${root}/running' ;;
      'daemon status') [ -e '${root}/running' ] ;;
    esac`;
  const kind = made.fy ?? 'installer';
  if (kind === 'installer') program(join(local, 'fy'), 'fy', fy('old'));
  if (kind === 'elsewhere') program(join(bin, 'fy'), 'fy', fy('old'));
  writeFileSync(join(local, 'fyd'), 'fyd old');
  chmodSync(join(local, 'fyd'), 0o755);
  // `readlink` answers for the one path no test can make: a program in the nix store.
  if (kind === 'nix') {
    program(join(bin, 'fy'), 'fy', fy('old'));
    program(
      join(bin, 'readlink'),
      'readlink',
      `case "$*" in *"${bin}/fy") echo /nix/store/abc-fy/bin/fy ;; *) exec '${Bun.which('readlink') ?? '/usr/bin/readlink'}' "$@" ;; esac`,
    );
  }
  program(join(bin, 'sleep'), 'sleep', ':');
  program(join(bin, 'sync'), 'sync', ':');
  // The service's process is one that does not exist, unless `readlink` says below that it runs `~/.local/bin/fyd`: a number above every
  // `pid_max`. A small one (4242) was a real program of the test server for a moment, from Nix, and 17 cases said "two Ferretrys here".
  const service = made.nixService === true ? '/nix/store/abc-fy/bin/fyd' : `${local}/fyd`;
  program(
    join(bin, 'systemctl'),
    'systemctl',
    `case "$*" in *MainPID*) echo 999999999 ;; *ExecStart*) echo '{ path=${service} ; }' ;; esac`,
  );
  if (made.ferrets !== undefined) {
    mkdirSync(join(real, 'state/terminals'), { recursive: true });
    sockets.push(Bun.listen({ unix: join(real, 'state/terminals/tmux.sock'), socket: { data: () => undefined } }));
    writeFileSync(join(root, 'ferrets'), '');
  }
  if (made.noTmux !== true)
    program(
      join(bin, 'tmux'),
      'tmux',
      `[ -e '${root}/ferrets' ] || exit 1
      case "$*" in
        *list-sessions*) echo fy-one; echo fy-two; echo fy-webterm-one; echo other ;;
        *pane_pid*) echo ${String(made.ferrets?.pane ?? 999_999_999)} ;;
        *pane_tty*) echo '${made.ferrets?.tty ?? '/dev/pts/none'}' ;;
        *kill-server) rm -f '${root}/ferrets' ;;
      esac`,
    );
  // A process that looks like a daemon of this folder: a shell under the name fyd, which ends when this machine is removed.
  copyFileSync(BASH, join(root, 'fyd'));
  chmodSync(join(root, 'fyd'), 0o755);
  Bun.spawnSync(['mkfifo', join(root, 'pipe')]);
  writeFileSync(join(root, 'daemon'), 'exec 3<>"$1"; while [ -e "$1" ]; do read -r -t 0.1 _ <&3; done');
  program(
    join(bin, 'start-a-daemon'),
    'start-a-daemon',
    `'${root}/fyd' '${root}/daemon' '${root}/pipe' </dev/null >/dev/null 2>&1 &
    until [ "$(readlink "/proc/$!/exe")" = '${root}/fyd' ]; do :; done`,
  );
  program(join(bin, 'tar'), 'tar', `exec '${Bun.which('tar') ?? '/usr/bin/tar'}' "$@"`);
  const free = (kb: number): void => program(join(bin, 'df'), 'df', `printf 'h\\nd 1 1 ${String(kb)} 1%% /\\n'`);
  if (made.freeKb !== undefined) free(made.freeKb);
  if (made.nothingNew === true) {
    rmSync(join(bin, 'readlink'), { force: true });
    program(
      join(bin, 'readlink'),
      'readlink',
      `case "$*" in /proc/999999999/exe) echo '${local}/fyd' ;; *) exec '${Bun.which('readlink') ?? '/usr/bin/readlink'}' "$@" ;; esac`,
    );
  }

  program(join(programs, 'fy'), 'fy', fy(made.nothingNew === true ? 'old' : 'new'));
  writeFileSync(join(programs, 'fyd'), made.nothingNew === true ? 'fyd old' : 'fyd new');
  chmodSync(join(programs, 'fyd'), 0o755);
  writeFileSync(join(programs, 'LICENSE'), 'words that are not installed');
  Bun.spawnSync(['tar', '-czf', join(release, ARCHIVE), '-C', programs, 'fy', 'fyd', 'LICENSE']);
  writeFileSync(join(release, 'preview.txt'), `commit=${'0'.repeat(40)}\nstamp=${String(STAMP)}\n`);
  writeFileSync(
    join(release, 'install.sh'),
    `echo "installer $VERSION $CHANNEL service=$FY_INSTALL_SERVICE pair=$FY_INSTALL_PAIR yes=\${FY_INSTALL_YES:-unset}" >>'${log}'; echo "$FY_HOME" >'${root}/named'
${made.installer ?? `tar -xzf "\${FY_INSTALL_RELEASES_URL#file://}/download/v5-preview/${ARCHIVE}" -C "$BIN_DIR"; [ "$FY_INSTALL_SERVICE" = 0 ] || : >'${root}/running'`}
`,
  );
  const sum = (name: string): string =>
    `${createHash('sha256')
      .update(readFileSync(join(release, name)))
      .digest('hex')}  ${name}`;
  writeFileSync(
    join(release, 'checksums.txt'),
    `${[ARCHIVE, 'install.sh', 'preview.txt']
      .map(name => (made.brokenSum === name ? `${'0'.repeat(64)}  ${name}` : sum(name)))
      .join('\n')}\n`,
  );
  if (made.duringDownload !== undefined) {
    for (const name of [ARCHIVE, 'install.sh', 'preview.txt', 'checksums.txt'])
      copyFileSync(join(release, name), join(release, `${name}.right`));
    program(
      join(bin, 'curl'),
      'curl',
      `echo "\${!###*/}" >>'${root}/downloaded'; N=0; while read -r _; do N=$((N + 1)); done <'${root}/downloaded'; D='${release}'
      { ${made.duringDownload}
      } || exit 28
      exec '${Bun.which('curl') ?? '/usr/bin/curl'}' "$@"`,
    );
  }
  if (made.missing !== undefined) rmSync(join(release, made.missing));

  const folders = (which: RegExp): string[] =>
    readdirSync(join(real, '..'))
      .filter(name => which.test(name))
      .sort();
  const start = (args: readonly string[], env: Readonly<Record<string, string>>, typed: string) => {
    const ran = Bun.spawnSync([BASH, SCRIPT, ...args], {
      env: {
        HOME: user,
        PATH: bin,
        TMPDIR: root,
        FY_INSTALL_RELEASES_URL: `file://${join(root, 'release')}`,
        ...env,
      },
      stdin: Buffer.from(typed),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const said = `${ran.stdout.toString()}${ran.stderr.toString()}`;
    const calls = readFileSync(log, 'utf8')
      .split('\n')
      .filter(call =>
        /^fy daemon (stop|restart)|^installer|^tar -C \S+ (?:--anchored|--warning)|kill-server$/u.test(call),
      )
      .map(call => call.replace(/^tar .*/u, 'copy').replace(/^tmux .*/u, 'end the ferrets'));
    return { code: ran.exitCode, said, last: said.trim().split('\n').at(-1) ?? '', calls };
  };
  const data = (name: string): string => join(real, '..', name, 'data');
  return {
    home: real,
    /** The copies of the data, without the folders of programs beside them. */
    beside: () => folders(/-before-(?!.*\.programs$)|ferretry-update-/u),
    kept: () => folders(/\.programs$/u),
    folders,
    local,
    /** Programs on their way back that were left beside their place. */
    halves: () => readdirSync(local).filter(name => name.endsWith('.back')),
    data: (name = '.ferretry') => readFileSync(data(name), 'utf8'),
    write: (text: string) => writeFileSync(join(real, 'data'), text),
    fillDisk: () => free(1000),
    clearCalls: () => writeFileSync(log, ''),
    /** What happens right after a rename whose words hold `word`. */
    wrapMove: (word: string, act: string) =>
      program(
        join(bin, 'mv'),
        'mv',
        `case "$*" in *${word}*) ${act} ;; esac; exec '${Bun.which('mv') ?? '/bin/mv'}' "$@"`,
      ),
    back: (env: Readonly<Record<string, string>> = {}, typed = '\n') => start(['back'], env, typed),
    root,
    user,
    running: () => existsSync(join(root, 'running')),
    /** The files that were downloaded, in order; only with `duringDownload`. */
    downloaded: () => readFileSync(join(root, 'downloaded'), 'utf8').trim().split('\n'),
    build: () => readFileSync(join(local, 'fyd'), 'utf8'),
    named: () => readFileSync(join(root, 'named'), 'utf8').trim(),
    copied: (name: string) => readFileSync(join(real, '..', name, 'data'), 'utf8'),
    run: (env: Readonly<Record<string, string>> = {}) => start([], env, ''),
    failMove: (word: string): void =>
      program(
        join(bin, 'mv'),
        'mv',
        `case "$*" in *${word}*) exit 1 ;; esac; exec '${Bun.which('mv') ?? '/bin/mv'}' "$@"`,
      ),
    restoreMove: (): void => {
      rmSync(join(bin, 'mv'), { force: true });
      symlinkSync(Bun.which('mv') ?? '/usr/bin/mv', join(bin, 'mv'));
    },
  };
};

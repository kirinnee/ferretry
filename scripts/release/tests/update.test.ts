/**
 * `scripts/release/update.sh`, run for real against a made-up home, a made-up release in a folder, and stub `fy`, `systemctl` and
 * `tar` programs that write every call into one log. PATH holds the stubs and the plain tools only: no case can reach a real
 * Ferretry of the machine it runs on, and nothing is asked of the network.
 */
import { afterEach, describe as describeAnywhere, expect, test as testAnywhere } from 'bun:test';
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

// The script refuses every other system before it does anything.
const describe = describeAnywhere.skipIf(process.platform !== 'linux');
const test = testAnywhere.skipIf(process.platform !== 'linux');

const SCRIPT = join(import.meta.dir, '..', 'update.sh');
const BASH = Bun.which('bash') ?? '/bin/bash';
const TOOLS =
  'awk basename bash cat cmp cp curl cut date df dirname du find flock grep gzip head mkdir mktemp mv readlink rm sha256sum sort touch uname'.split(
    ' ',
  );
const ARCHIVE = `fy_linux_${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tar.gz`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Machine {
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
  readonly missing?: string;
  readonly freeKb?: number;
}

const machine = (made: Machine = {}) => {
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
  // The service's process is one that does not exist, unless `readlink` says below that it runs `~/.local/bin/fyd`.
  const service = made.nixService === true ? '/nix/store/abc-fy/bin/fyd' : `${local}/fyd`;
  program(
    join(bin, 'systemctl'),
    'systemctl',
    `case "$*" in *MainPID*) echo 4242 ;; *ExecStart*) echo '{ path=${service} ; }' ;; esac`,
  );
  if (made.noTmux !== true) program(join(bin, 'tmux'), 'tmux', ':');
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
  if (made.freeKb !== undefined) program(join(bin, 'df'), 'df', `printf 'h\\nd 1 1 ${String(made.freeKb)} 1%% /\\n'`);
  if (made.nothingNew === true) {
    rmSync(join(bin, 'readlink'), { force: true });
    program(
      join(bin, 'readlink'),
      'readlink',
      `case "$*" in /proc/4242/exe) echo '${local}/fyd' ;; *) exec '${Bun.which('readlink') ?? '/usr/bin/readlink'}' "$@" ;; esac`,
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
    `echo "installer $VERSION $CHANNEL service=$FY_INSTALL_SERVICE pair=$FY_INSTALL_PAIR" >>'${log}'; echo "$FY_HOME" >'${root}/named'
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
  if (made.missing !== undefined) rmSync(join(release, made.missing));

  const beside = (): string[] => readdirSync(join(real, '..')).filter(name => /-before-|ferretry-update-/u.test(name));
  return {
    root,
    user,
    beside,
    running: () => existsSync(join(root, 'running')),
    build: () => readFileSync(join(local, 'fyd'), 'utf8'),
    named: () => readFileSync(join(root, 'named'), 'utf8').trim(),
    copied: (name: string) => readFileSync(join(real, '..', name, 'data'), 'utf8'),
    run: (env: Readonly<Record<string, string>> = {}) => {
      const ran = Bun.spawnSync([BASH, SCRIPT], {
        env: {
          HOME: user,
          PATH: bin,
          TMPDIR: root,
          FY_INSTALL_RELEASES_URL: `file://${join(root, 'release')}`,
          ...env,
        },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const said = `${ran.stdout.toString()}${ran.stderr.toString()}`;
      const calls = readFileSync(log, 'utf8')
        .split('\n')
        .filter(call => /^fy daemon (stop|restart)|^installer|^tar -C \S+ --warning/u.test(call))
        .map(call => call.replace(/^tar .*/u, 'copy'));
      return { code: ran.exitCode, said, last: said.trim().split('\n').at(-1) ?? '', calls };
    },
  };
};
/** The time of the commit the release here was built from, as `preview.txt` names it. */
const STAMP = 1_798_300_000;
const INSTALLED = 'installer v5-preview preview service=1 pair=0';

describe('a computer it must not touch', () => {
  for (const [name, made, words] of [
    ['no fy at all', { fy: 'none' }, 'there is no Ferretry on this computer'],
    ['Ferretry 4', { version: '4.297.4' }, 'this line is for Ferretry 5'],
    ['a fy from Homebrew or a package', { fy: 'elsewhere' }, 'I do not know how this Ferretry was installed'],
    ['not enough room on the disk', { freeKb: 1000 }, 'not enough free disk space'],
    ['the archive cannot be downloaded', { missing: ARCHIVE }, `${ARCHIVE} could not be downloaded`],
    ['the installer cannot be downloaded', { missing: 'install.sh' }, 'install.sh could not be downloaded'],
    ['tmux is missing, which the installer would ask for after the stop', { noTmux: true }, 'tmux is not installed'],
    ['a second one from Nix has the service', { nixService: true }, 'there are two Ferretrys here'],
    ['files of two builds at once', { brokenSum: 'preview.txt' }, 'preview.txt is not the one of its checksum'],
    ['an installer of another build', { brokenSum: 'install.sh' }, 'install.sh is not the one of its checksum'],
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
      '✅ You already have the newest version. Nothing was changed. Ferretry was off before and runs now.',
    );
    expect(ran.calls).toEqual(['fy daemon restart']);
    expect(it.running()).toBe(true);
    expect(it.beside()).toEqual([]);
  });

  test('there is no newer version than this one, and it is off: it is started', () => {
    const it = machine({ running: false });
    const ran = it.run({ FY_UPDATE_STAMP: String(STAMP + 1) });
    expect([ran.code, ran.calls, it.build(), it.running()]).toEqual([0, ['fy daemon restart'], 'fyd old', true]);
    expect(ran.last).toEndWith('Nothing was changed. Ferretry was off before and runs now.');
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

  const kept = (it: ReturnType<typeof machine>): string[] => it.beside().filter(name => name.endsWith('.programs'));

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
    expect(kept(it)).toEqual([]);
  });

  test('all the new programs are in but do not run: they stay, and the last line says where the old ones are', () => {
    const it = machine({
      installer: `tar -xzf "\${FY_INSTALL_RELEASES_URL#file://}/download/v5-preview/${ARCHIVE}" -C "$BIN_DIR"; printf '#!${BASH}\nexit 1\n' >"$BIN_DIR/fy"; cp "$BIN_DIR/fy" "$TMPDIR/programs/fy"; exit 1`,
    });
    const ran = it.run();
    expect(ran.code).toBe(1);
    expect(it.build()).toBe('fyd new');
    expect(kept(it)).toHaveLength(1);
    expect(ran.last).toContain(
      `The programs from before are at ${join(it.user, kept(it)[0] ?? '')}. How to go back: https://`,
    );
  });

  test('after a good update the programs from before are not kept: only the copy of the data is', () => {
    const it = machine();
    expect(it.run().code).toBe(0);
    expect(it.beside()).toHaveLength(1);
    expect(kept(it)).toEqual([]);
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
    expect(ran.last).toEndWith('Ferretry was off before and runs now.');
    expect(it.running()).toBe(true);
  });

  test('Ferretry was off before and the installer fails: the version from before runs', () => {
    const it = machine({ running: false, installer: 'exit 1' });
    const ran = it.run();
    expect([ran.code, it.running(), it.build()]).toEqual([1, true, 'fyd old']);
    expect(ran.last).toEndWith('Ferretry was off before and runs now.');
  });

  test('Ferretry was off before and nothing can be downloaded: nothing is changed, and it runs', () => {
    const it = machine({ running: false, missing: 'preview.txt' });
    const ran = it.run();
    expect([ran.code, ran.calls, it.running(), it.beside()]).toEqual([1, ['fy daemon restart'], true, []]);
    expect(ran.last).toBe('❌ NOT done. Nothing was changed. Ferretry was off before and runs now.');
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

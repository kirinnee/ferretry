/**
 * `scripts/release/install.sh`, run for real against a fake release directory (file:// URLs) and stub
 * programs. PATH is a private directory that holds only the tools the script needs plus whatever stubs a case
 * adds, so "tmux is not installed" is a fact of the case and not of the machine running it.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptFor } from '../../../packages/plugins/onboarding/daemon/lib/tool-recipes.ts';
import { StandaloneTransaction } from '../../../packages/cli/src/adapters/update/standalone-transaction.ts';
import {
  type HomeEntry,
  type HomeProbe,
  OLDER_HOME_REMEDY,
  OLDER_HOME_REMEDY_BY_INSTALLER,
  decideHome,
  scanHomeEntries,
} from '../../../packages/core/kernel/contract/home.ts';

const SCRIPT = join(import.meta.dir, '..', 'install.sh');
const BASH = Bun.which('bash') ?? '/bin/bash';
/** Debian's /bin/sh. The documented one-liner is `curl … | sh`, so this is the interpreter that matters. */
const DASH = Bun.which('dash') ?? '/bin/sh';
/** The real tools install.sh calls, linked into the case's private PATH. */
const REAL_TOOLS = [
  'curl',
  'tar',
  'gzip',
  'awk',
  'grep',
  'sed',
  'tr',
  'mktemp',
  'install',
  'mkdir',
  'rm',
  'basename',
  'cat',
  'id',
  'head',
  'tail',
  'sleep',
  'chmod',
  'true',
  'sha256sum',
  'find',
  'wc',
  'shasum',
  'cmp',
];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sandbox = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'install-sh-'));
  dirs.push(dir);
  return dir;
};

const writeExecutable = (path: string, body: string): void => {
  // A stub replaces a linked real tool; it must never write THROUGH the link into the real binary.
  rmSync(path, { force: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};

/** What a case sets up. Everything defaults to a healthy Linux x86_64 machine with tmux, git and the release. */
interface Case {
  readonly os?: 'Linux' | 'Darwin';
  readonly arch?: 'x86_64' | 'arm64';
  /** Stub programs on PATH, by name; tmux and git (and the real curl) are present unless set to `null`. */
  readonly stubs?: Record<string, string | null>;
  readonly env?: Record<string, string>;
  /** Tags the fake release host serves (each with its own archive and checksums); `v5-preview` also gets a `preview.txt`. */
  readonly releases?: readonly (readonly [string, boolean])[];
  /** What the `v5-preview` release's `preview.txt` says (its commit line is the one the installer prints). */
  readonly previewTxt?: string;
  /** Change `preview.txt` AFTER its checksum was taken: a release replaced while it was being read. */
  readonly tamperPreview?: boolean;
  /** The `fy` stub's body; it can use $LOG. */
  readonly fy?: string;
  readonly stdoutIsTerminal?: boolean;
  /** Overwrite the release's checksum file with a digest that cannot match. */
  readonly corruptChecksum?: boolean;
  /** Cut the archive in half AFTER its checksum was taken: an interrupted archive download. */
  readonly truncateArchive?: boolean;
  /** The interpreter; dash (Debian's `sh`) unless a case asks for bash. */
  readonly shell?: string;
  /** What a person types at the terminal, one answer per line; unset = there is no terminal at all. */
  readonly answers?: string;
  /** Run under a real pseudo-terminal (util-linux `script`) and type `answers` into it, with no tty-file switch. */
  readonly realPty?: boolean;
  /** Files that already exist in HOME before the run, by name. */
  readonly homeFiles?: Record<string, string>;
  /** Programs already in ~/.local/bin: the ones of this release, or older ones. */
  readonly already?: 'same' | 'older';
  /** Makes the user's home look as a case needs (called with HOME, after `homeFiles`): the folder of an older Ferretry, say. */
  readonly prepareHome?: (home: string) => void;
  /** Feed the script on stdin, the way `curl … | sh` does, optionally cut off after this many characters. */
  readonly pipe?: { readonly cutAt?: number };
}

interface Outcome {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  /** One line per `fy` call: its arguments, then the env it was given. */
  readonly calls: readonly string[];
  readonly binDir: string;
  readonly downloads: string;
  readonly home: string;
}

const run = async (spec: Case = {}): Promise<Outcome> => {
  const root = sandbox();
  const tools = join(root, 'tools');
  const log = join(root, 'calls.log');
  mkdirSync(tools, { recursive: true });
  writeFileSync(log, '');
  for (const name of REAL_TOOLS) {
    const real = spec.stubs?.[name] === null ? undefined : Bun.which(name);
    if (real) symlinkSync(real, join(tools, name));
  }
  const os = spec.os ?? 'Linux';
  const arch = spec.arch ?? 'x86_64';
  writeExecutable(join(tools, 'uname'), `case "$1" in -s) echo ${os} ;; -m) echo ${arch} ;; *) echo ${os} ;; esac`);
  const stubs: Record<string, string | null> = { tmux: 'exit 0', git: 'exit 0', ...spec.stubs };
  for (const [name, body] of Object.entries(stubs)) {
    if (body !== null) writeExecutable(join(tools, name), body);
  }

  // The fake release: an archive holding a stub `fy` and a stub `fyd`, and the checksum file for it.
  const archiveName = `fy_${os.toLowerCase()}_${arch === 'x86_64' ? 'amd64' : 'arm64'}.tar.gz`;
  const contents = join(root, 'contents');
  mkdirSync(contents);
  // The installer asks the archive's own fy for its version before it copies anything ("latest" is 5 or newer only once it says
  // so): that question is not one of the calls a case counts, so a stub that does not answer it itself answers it first.
  const fyBody = spec.fy ?? 'echo "$* | FY_DAEMON_BIN=${FY_DAEMON_BIN:-} | PATH=${PATH%%:*}" >>"$LOG"; exit 0';
  writeExecutable(
    join(contents, 'fy'),
    fyBody.includes('--version') ? fyBody : `[ "\${1:-}" = --version ] && { echo "fy 5.0.0"; exit 0; }\n${fyBody}`,
  );
  writeExecutable(join(contents, 'fyd'), 'exit 0');
  const downloads = join(root, 'releases');
  const tags = [...(spec.releases ?? [['v5.0.0-rc.1', true]]).map(([tag]) => tag), 'latest'];
  for (const tag of tags) {
    const folder = tag === 'latest' ? join(downloads, 'latest', 'download') : join(downloads, 'download', tag);
    mkdirSync(folder, { recursive: true });
    const archive = join(folder, archiveName);
    const made = Bun.spawnSync(['tar', '-czf', archive, '-C', contents, 'fy', 'fyd']);
    expect(made.exitCode).toBe(0);
    const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
    let checksums = `${spec.corruptChecksum ? '0'.repeat(64) : digest}  ${archiveName}\n`;
    if (tag === 'v5-preview') {
      const preview = spec.previewTxt ?? `commit=${'ab12'.repeat(10)}\nversion=5.0.0-preview.7\n`;
      checksums += `${createHash('sha256').update(preview).digest('hex')}  preview.txt\n`;
      writeFileSync(join(folder, 'preview.txt'), spec.tamperPreview ? `${preview}extra\n` : preview);
    }
    writeFileSync(join(folder, 'checksums.txt'), checksums);
    if (spec.truncateArchive) writeFileSync(archive, readFileSync(archive).subarray(0, 40));
  }
  const shell = spec.shell ?? DASH;
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  for (const [name, body] of Object.entries(spec.homeFiles ?? {})) writeFileSync(join(home, name), body);
  if (spec.already !== undefined) {
    const there = join(home, '.local', 'bin');
    mkdirSync(there, { recursive: true });
    for (const name of ['fy', 'fyd'])
      writeExecutable(
        join(there, name),
        spec.already === 'same' ? readFileSync(join(contents, name), 'utf8').slice('#!/bin/sh\n'.length, -1) : 'exit 9',
      );
  }
  spec.prepareHome?.(home);
  // A machine WITH a font, unless a case says otherwise (FY_INSTALL_FONTS_ROOT): the older cases never meet the fonts question.
  const fontsRoot = join(root, 'fonts-root');
  mkdirSync(join(fontsRoot, 'usr', 'share', 'fonts'), { recursive: true });
  writeFileSync(join(fontsRoot, 'usr', 'share', 'fonts', 'made-up.ttf'), 'x');
  const ttyFile = join(root, 'tty');
  if (spec.answers !== undefined) writeFileSync(ttyFile, spec.answers);
  const command = spec.realPty
    ? // The script comes through a pipe and the answers through the pty, as in `curl … | sh` typed at a terminal.
      [Bun.which('script') ?? 'script', '-qec', `${Bun.which('cat') ?? 'cat'} ${SCRIPT} | ${shell}`, '/dev/null']
    : spec.stdoutIsTerminal
      ? // `script` gives the child a pseudo-terminal for stdout; used only by the case that needs one.
        [Bun.which('script') ?? 'script', '-qec', `${shell} ${SCRIPT}`, '/dev/null']
      : spec.pipe
        ? [shell]
        : [shell, SCRIPT];
  const piped = spec.pipe ? readFileSync(SCRIPT, 'utf8').slice(0, spec.pipe.cutAt) : '';
  const input = spec.realPty ? new Blob([spec.answers ?? '']) : spec.pipe ? new Blob([piped]) : 'ignore';
  const env = Object.fromEntries(Object.entries(spec.env ?? {}).map(([k, v]) => [k, v.replaceAll('__TOOLS__', tools)]));
  const binDir = env.BIN_DIR ?? join(root, 'home', '.local', 'bin');
  const proc = Bun.spawn(command, {
    cwd: root,
    stdin: input,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PATH: tools,
      HOME: home,
      // No terminal unless a case types one: a test must never read the keyboard of whoever runs it.
      ...(spec.realPty ? {} : { FY_INSTALL_TTY: spec.answers === undefined ? join(root, 'no-such-tty') : ttyFile }),
      FY_INSTALL_POLL_SECONDS: '0',
      // The older cases do not ask about git, Chrome or a sign-in window: a case that does sets this to 1 (and a stub shell).
      FY_INSTALL_EXTRAS: '0',
      FY_INSTALL_FONTS_ROOT: fontsRoot,
      // The computer the test runs on may have Nix (a test server does): the cases meet a computer without it unless they say otherwise.
      FY_INSTALL_NIX_STORE: join(root, 'no-nix-store'),
      USER: 'tester',
      SHELL: spec.stdoutIsTerminal || spec.realPty ? shell : '/bin/zsh',
      LOG: log,
      FY_INSTALL_RELEASES_URL: `file://${downloads}`,
      ...env,
    },
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { code, out, err, calls, binDir, downloads, home };
};

describe('install.sh puts a working service behind the programs', () => {
  test('installs the service by absolute path, with FY_DAEMON_BIN set and BIN_DIR first on PATH', async () => {
    const result = await run();
    expect(result.code).toBe(0);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
    expect(existsSync(join(result.binDir, 'fyd'))).toBe(true);
    expect(result.calls[0]).toBe(
      `daemon install | FY_DAEMON_BIN=${join(result.binDir, 'fyd')} | PATH=${result.binDir}`,
    );
  });

  test('then prints the pairing link, and does not wait when there is no terminal', async () => {
    const result = await run();
    expect(result.calls[1]?.startsWith('pair --no-wait |')).toBe(true);
    expect(result.calls).toHaveLength(2);
  });

  test('stays and reports the scan when stdout is a terminal', async () => {
    if (!Bun.which('script')) return;
    const result = await run({ stdoutIsTerminal: true, env: { FY_INSTALL_SKIP_PREFLIGHT: '1' } });
    expect(result.calls[1]?.startsWith('pair |')).toBe(true);
  });

  test('FY_INSTALL_SERVICE=0 installs the programs only', async () => {
    const result = await run({ env: { FY_INSTALL_SERVICE: '0' } });
    expect(result.code).toBe(0);
    expect(existsSync(join(result.binDir, 'fyd'))).toBe(true);
    expect(result.calls).toEqual([]);
  });

  test('FY_INSTALL_PAIR=0 installs the service and skips pairing', async () => {
    const result = await run({ env: { FY_INSTALL_PAIR: '0' } });
    expect(result.code).toBe(0);
    expect(result.calls).toHaveLength(1);
    expect(result.out).toContain('skipped pairing');
  });

  test('a service that will not install is reported, and the installed programs stay', async () => {
    const result = await run({ fy: 'echo "$*" >>"$LOG"; exit 3' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('the daemon service did not start');
    expect(result.err).toContain(`PATH="${result.binDir}:$PATH" FY_DAEMON_BIN=`);
    expect(result.calls).toEqual(['daemon install']);
  });

  const NOT_PAIRED = 'echo "$*" >>"$LOG"; case "$1" in pair) exit 1 ;; esac';

  test('a link nobody opened in time is no failed install: said, with a command this terminal knows, and exit 0', async () => {
    if (!Bun.which('script')) return;
    const result = await run({ stdoutIsTerminal: true, env: { FY_INSTALL_SKIP_PREFLIGHT: '1' }, fy: NOT_PAIRED });
    expect(result.code).toBe(0);
    expect(result.out).toContain('nothing new was paired');
    expect(result.out).toContain('Ferretry itself is installed and running');
    expect(result.out).toContain(`${join(result.binDir, 'fy')} pair`);
    expect(result.out).not.toContain('no pairing link could be made');
  });

  test('a daemon that went away while the link waited is a failure, never "installed and running"', async () => {
    if (!Bun.which('script')) return;
    const result = await run({
      stdoutIsTerminal: true,
      env: { FY_INSTALL_SKIP_PREFLIGHT: '1' },
      fy: 'echo "$*" >>"$LOG"; case "$*" in pair | "daemon status") exit 1 ;; esac',
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain('the daemon does not answer now');
    expect(result.out).not.toContain('installed and running');
  });

  test('with no terminal nobody waits for a link, so a failed pairing is a link that could not be made: exit 1', async () => {
    const result = await run({ fy: NOT_PAIRED });
    expect(result.code).toBe(1);
    expect(result.err).toContain('no pairing link could be made');
    expect(result.err).toContain('Ferretry itself is installed and running');
  });

  test('the service installer cannot read the rest of a piped script from stdin', async () => {
    const result = await run({ fy: 'cat >/dev/null; echo "$*" >>"$LOG"' });
    expect(result.code).toBe(0);
    expect(result.calls).toEqual(['daemon install', 'pair --no-wait']);
  });
});

describe('install.sh run again', () => {
  const running = (exe: string) => ({ systemctl: 'echo 4242', readlink: `echo "${exe}"` });
  const MINE = '$HOME/.local/bin/fyd';

  test('the same build, already run by the service: nothing is replaced or restarted, no code is made, and it is said', async () => {
    const result = await run({ already: 'same', stubs: running(MINE) });
    expect(result.code).toBe(0);
    expect(result.out).toContain('already installed and running. Nothing was changed.');
    expect(result.out).toContain(`${join(result.binDir, 'fy')} pair`);
    // With the folder first on PATH, as the installer itself does it: the unit keeps that PATH, and a ferret finds `fy` only there.
    expect(result.out).toContain(
      `Something not right? This sets the service up again:  PATH="${result.binDir}:$PATH" FY_DAEMON_BIN="${join(result.binDir, 'fyd')}" ${join(result.binDir, 'fy')} daemon install`,
    );
    expect(result.calls.map(call => call.split(' |')[0])).toEqual(['daemon status']);
  });

  test.each([
    ['a newer build', 'older', running(MINE)],
    ['the same build while the service still runs the file it replaced', 'same', running(`${MINE} (deleted)`)],
    ['the same build with no service running', 'same', { systemctl: 'echo 0' }],
    [
      'the same build whose service would not start after the next login',
      'same',
      { ...running(MINE), systemctl: 'case "$*" in *is-enabled*) exit 1 ;; *) echo 4242 ;; esac' },
    ],
    ['the same build where nothing can say what runs, as on a Mac', 'same', {}],
  ] as const)('%s is installed and its service started', async (_name, already, stubs) => {
    const result = await run({ already, stubs });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('Nothing was changed');
    expect(result.calls.map(call => call.split(' |')[0])).toEqual(['daemon install', 'pair --no-wait']);
  });

  test('the same build whose daemon does not answer is installed again', async () => {
    const result = await run({
      already: 'same',
      stubs: running(MINE),
      fy: 'echo "$*" >>"$LOG"; case "$*" in "daemon status") exit 1 ;; esac',
    });
    expect(result.calls).toEqual(['daemon status', 'daemon install', 'pair --no-wait']);
  });

  test('FY_INSTALL_SERVICE=0 never asks about a service', async () => {
    const result = await run({ already: 'same', stubs: running(MINE), env: { FY_INSTALL_SERVICE: '0' } });
    expect(result.calls).toEqual([]);
    expect(result.out).toContain('skipped the daemon service');
  });
});

describe('install.sh after a cut-short `fy update`', () => {
  /** A swap cut short: `fy` is new (its backup kept), `fyd` is old with its new file staged, and the journal says so. */
  const cutShort = (home: string): string => {
    const there = join(home, '.local', 'bin');
    mkdirSync(there, { recursive: true });
    writeFileSync(join(there, 'fy.previous'), 'old fy');
    writeFileSync(join(there, 'fyd.new'), 'staged fyd of an older release');
    writeFileSync(join(there, 'fyw.new'), 'a program this archive does not carry');
    for (const name of ['.update-transaction.json', '.update-transaction.json.tmp'])
      writeFileSync(
        join(there, name),
        JSON.stringify({
          attempt: '0b2c8a3e-6a39-4a32-9d52-0f1d2e3a4b5c',
          phase: 'swapping',
          daemon: { running: true, home: join(home, '.ferretry') },
          targets: [
            { name: 'fy', existed: true },
            { name: 'fyd', existed: true },
          ],
        }),
      );
    return there;
  };

  test('the installer makes the old plan void, so `fy update` works instead of refusing or moving an old file over the program', async () => {
    let there = '';
    const before = new StandaloneTransaction();
    const result = await run({
      already: 'older',
      prepareHome: home => {
        there = cutShort(home);
      },
      env: { FY_INSTALL_SERVICE: '0' },
    });
    expect(result.code).toBe(0);
    expect(await before.pendingState(there)).toBeUndefined();
    expect(await new StandaloneTransaction().recover(there)).toBe(false);
    expect(await new StandaloneTransaction().settle(there)).toEqual({ ok: true });
    // The programs are the release's, not the staged file of an older one.
    expect(readFileSync(join(there, 'fyd'), 'utf8')).not.toContain('staged fyd');
    for (const gone of ['fy.previous', 'fyd.new', '.update-transaction.json', '.update-transaction.json.tmp'])
      expect(existsSync(join(there, gone))).toBe(false);
    // What belongs to a program the archive does not carry is not this installer's to remove.
    expect(existsSync(join(there, 'fyw.new'))).toBe(true);
  });

  test('the setup itself is a real pending swap: without the installer the journal waits for `fy update`', async () => {
    const home = sandbox();
    const there = cutShort(home);
    expect(await new StandaloneTransaction().pendingState(there)).toBe('swapping');
  });
});

describe('install.sh preflight', () => {
  test('stops before downloading when tmux is missing, naming the apt line', async () => {
    const result = await run({ stubs: { tmux: null, 'apt-get': 'exit 0', sudo: 'exit 0', id: 'echo 1000' } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('tmux is missing');
    expect(result.err).toContain('sudo apt install tmux');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
    expect(result.calls).toEqual([]);
  });

  test('names the dnf line on a Fedora-like host', async () => {
    const result = await run({ stubs: { tmux: null, dnf: 'exit 0', sudo: 'exit 0', id: 'echo 1000' } });
    expect(result.err).toContain('sudo dnf install tmux');
  });

  test('names brew on a Mac, and where to get brew when it is absent', async () => {
    const withBrew = await run({ os: 'Darwin', arch: 'arm64', stubs: { tmux: null, brew: 'exit 0' } });
    expect(withBrew.err).toContain('brew install tmux');
    const noBrew = await run({ os: 'Darwin', arch: 'arm64', stubs: { tmux: null } });
    expect(noBrew.err).toContain('https://brew.sh');
  });

  test('reports every missing tool at once so one re-run is enough', async () => {
    const result = await run({
      stubs: { tmux: null, curl: null, git: null, 'apt-get': 'exit 0', sudo: 'exit 0', id: 'echo 1000' },
    });
    expect(result.err).toContain('tmux is missing');
    expect(result.err).toContain('curl is missing');
    expect(result.err).toContain('sudo apt install tmux');
    // git is optional: it is not one of the tools the install stops for.
    expect(result.err).not.toContain('git is missing');
    expect(result.err).not.toContain('sudo apt install git');
  });

  test('a computer without git installs, asks nothing about it and says at the end that git is optional', async () => {
    const result = await run({ stubs: { git: null, 'apt-get': 'exit 0' }, env: { FY_INSTALL_YES: '1' } });
    expect(result.code).toBe(0);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
    expect(result.out).not.toContain('Install git');
    expect(result.out).not.toContain('git is missing');
    expect(result.out).toContain(
      'git is optional: you need it only for projects with branches, worktrees and pull requests.',
    );
    expect(result.out).toContain('sudo apt install git');
    expect(result.out).toContain('✅ tmux is present');
  });

  test('a computer with git says nothing about git', async () => {
    const result = await run();
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('git is optional');
  });

  test('a Mac with no git at all installs with no Apple window: xcode-select is never asked to install, nothing is waited for', async () => {
    const result = await run({
      os: 'Darwin',
      arch: 'arm64',
      stubs: {
        git: null,
        'xcode-select': 'echo "xcode-select $*" >>"$LOG"; exit 2',
        brew: 'echo "brew $*" >>"$LOG"; exit 0',
      },
      env: { FY_INSTALL_MAC_GIT_SHIM: '__TOOLS__/git' },
    });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('Command Line Tools to finish');
    expect(result.out).not.toContain('waiting for the Command Line Tools');
    expect(result.calls.filter(call => call.startsWith('xcode-select --install'))).toEqual([]);
    expect(result.out).toContain('git is optional');
    expect(result.out).toContain('brew install git');
  });

  test('a Mac whose git is the command-line-tools stub: the stub is never run, the install goes on, git is called optional', async () => {
    const result = await run({
      os: 'Darwin',
      arch: 'arm64',
      stubs: { git: 'echo "git was run" >>"$LOG"; exit 1', 'xcode-select': 'exit 2', brew: 'exit 0' },
      env: { FY_INSTALL_MAC_GIT_SHIM: '__TOOLS__/git' },
    });
    expect(result.code).toBe(0);
    expect(result.calls.filter(call => call.includes('git was run'))).toEqual([]);
    expect(result.out).toContain('git is optional');
    expect(result.err).not.toContain('git is missing');
  });

  test('a Mac without Homebrew and without git names the Command Line Tools as the way, and says they are large', async () => {
    const result = await run({ os: 'Darwin', arch: 'arm64', stubs: { git: null, 'xcode-select': 'exit 2' } });
    expect(result.code).toBe(0);
    expect(result.out).toContain('xcode-select --install');
    expect(result.out).toContain('several hundred megabytes');
  });

  test('a Mac with the command line tools installed says nothing about git', async () => {
    const result = await run({
      os: 'Darwin',
      arch: 'arm64',
      stubs: { 'xcode-select': 'exit 0' },
      env: { FY_INSTALL_MAC_GIT_SHIM: '__TOOLS__/git' },
    });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('git is optional');
  });

  test('FY_INSTALL_SKIP_PREFLIGHT=1 installs without checking for tmux, and still tells that git is optional', async () => {
    const result = await run({ stubs: { tmux: null, git: null }, env: { FY_INSTALL_SKIP_PREFLIGHT: '1' } });
    expect(result.code).toBe(0);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
    expect(result.out).toContain('git is optional');
  });

  test('the words about FY_INSTALL_SKIP_PREFLIGHT say what it does, not "only the programs"', async () => {
    const result = await run({ stubs: { tmux: null, 'apt-get': 'exit 0', sudo: 'exit 0', id: 'echo 1000' } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('FY_INSTALL_SKIP_PREFLIGHT=1');
    expect(result.err).toContain('go on without this check');
    expect(result.err).not.toContain('install only the programs');
  });
});

describe('install.sh asks ONE question for git, Chrome and a sign-in window too', () => {
  /** A shell that only records the text it was given (never runs it) and says what the real text would say. */
  const STUB_SH = [
    'printf \'%s\\n\' "$2" >>"$LOG.extras"',
    "echo '@@begin'",
    'for id in git chrome x11 fonts; do case "$2" in *"one $id "*|*"$id()"*) echo "@@start $id"; echo "@@ok $id" ;; esac; done',
  ].join('\n');
  const EXTRAS = { FY_INSTALL_EXTRAS: '1', FY_INSTALL_EXTRAS_SH: '__TOOLS__/stub-sh' } as const;
  const root = { 'apt-get': 'exit 0', id: 'echo 0', 'stub-sh': STUB_SH, git: null } as const;
  const extrasLog = (home: string): string => {
    const file = join(home, '..', 'calls.log.extras');
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  };

  test('git, Chrome and a sign-in window missing, as root, with a terminal: ONE question names all three, the text is shown first and is the page’s own text', async () => {
    const result = await run({ stubs: { ...root }, answers: 'y\n', env: EXTRAS });
    expect(result.out.match(/Install .* now\?/g)).toHaveLength(1);
    expect(result.out).toContain('Install git, Google Chrome, a sign-in window (Xvfb and x11vnc) now?');
    expect(result.out).toContain('| one git $apt install -y git');
    expect(result.out).toContain('https://dl.google.com/linux/chrome/deb/');
    expect(extrasLog(result.home)).toBe(scriptFor('apt', ['git', 'chrome', 'x11']) ?? 'NO-SCRIPT');
    expect(result.code).toBe(0);
  });

  test('tmux missing too: it is the SAME one question, tmux first, and the install still stops if tmux stays missing', async () => {
    const result = await run({ stubs: { ...root, tmux: null }, answers: 'y\n', env: EXTRAS });
    expect(result.out.match(/Install .* now\?/g)).toHaveLength(1);
    expect(result.out).toContain('Install tmux, git, Google Chrome, a sign-in window (Xvfb and x11vnc) now?');
  });

  test('tmux missing too: the commands for the recommended ones stand on the screen BEFORE the first sudo asks for anything (tmux’s own included)', async () => {
    const result = await run({
      stubs: { ...root, tmux: null, id: 'echo 1000', sudo: 'exit 0' },
      answers: 'y\n',
      env: EXTRAS,
    });
    const shown = result.out.indexOf('| one git $apt install -y git');
    const asked = result.out.indexOf('$ sudo -v');
    expect(shown).toBeGreaterThan(-1);
    expect(asked).toBeGreaterThan(-1);
    expect(shown).toBeLessThan(asked);
    // shown ONCE, not a second time later
    expect(result.out.split('| one git $apt install -y git').length - 1).toBe(1);
  });

  test('"n" with only the recommended ones missing: nothing is installed, the install goes on, the closing lines say what is missing', async () => {
    const result = await run({ stubs: { ...root }, answers: 'n\n', env: EXTRAS });
    expect(result.code).toBe(0);
    expect(extrasLog(result.home)).toBe('');
    expect(result.out).toContain('Google Chrome is optional');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test('no terminal and no FY_INSTALL_YES: nothing is asked or installed, the lines are only said', async () => {
    const result = await run({ stubs: { ...root }, env: EXTRAS });
    expect(result.code).toBe(0);
    expect(result.out).not.toMatch(/Install [^\n]* now\?/);
    expect(extrasLog(result.home)).toBe('');
    expect(result.out).toContain('Google Chrome is optional');
  });

  test('a Nix computer: nothing is installed behind its configuration, only the line is said', async () => {
    const result = await run({
      stubs: { nix: 'exit 0', id: 'echo 0', 'stub-sh': STUB_SH, git: null },
      answers: 'y\n',
      env: EXTRAS,
    });
    expect(result.code).toBe(0);
    expect(result.out).not.toMatch(/Install [^\n]* now\?/);
    expect(extrasLog(result.home)).toBe('');
    expect(result.out).toContain('nix profile install nixpkgs#git');
  });

  test('what is already in ~/.nix-profile/bin or ~/.local/bin is there: nothing is asked for it', async () => {
    const result = await run({
      stubs: { ...root, tmux: null },
      answers: 'y\n',
      env: EXTRAS,
      prepareHome: home => {
        for (const dir of ['.nix-profile/bin', '.local/bin']) mkdirSync(join(home, dir), { recursive: true });
        for (const [dir, name] of [
          ['.nix-profile/bin', 'tmux'],
          ['.nix-profile/bin', 'git'],
          ['.nix-profile/bin', 'google-chrome'],
          ['.local/bin', 'Xvfb'],
          ['.local/bin', 'x11vnc'],
        ] as const)
          writeExecutable(join(home, dir, name), 'exit 0');
      },
    });
    expect(result.code).toBe(0);
    expect(result.out).not.toMatch(/Install [^\n]* now\?/);
    expect(extrasLog(result.home)).toBe('');
  });

  const NO_FONTS = { ...EXTRAS, FY_INSTALL_FONTS_ROOT: '__TOOLS__/no-fonts' } as const;

  test('no font anywhere: the ONE question names fonts too, and the text is the page’s own', async () => {
    const result = await run({ stubs: { ...root }, answers: 'y\n', env: NO_FONTS });
    expect(result.out.match(/Install .* now\?/g)).toHaveLength(1);
    expect(result.out).toContain('Install git, Google Chrome, a sign-in window (Xvfb and x11vnc), fonts now?');
    expect(extrasLog(result.home)).toBe(scriptFor('apt', ['git', 'chrome', 'x11', 'fonts']) ?? 'NO-SCRIPT');
  });

  test('only fonts are missing: asked about alone; a font in ~/.local/share/fonts or a fontconfig that names the Nix store counts as one', async () => {
    const everythingElse = (home: string): void => {
      for (const dir of ['.nix-profile/bin']) mkdirSync(join(home, dir), { recursive: true });
      for (const name of ['tmux', 'git', 'google-chrome', 'Xvfb', 'x11vnc'])
        writeExecutable(join(home, '.nix-profile', 'bin', name), 'exit 0');
    };
    const bare = await run({
      stubs: { ...root, tmux: null },
      answers: 'y\n',
      env: NO_FONTS,
      prepareHome: everythingElse,
    });
    expect(bare.out).toContain('Install fonts now?');
    expect(extrasLog(bare.home)).toBe(scriptFor('apt', ['fonts']) ?? 'NO-SCRIPT');
    const inHome = await run({
      stubs: { ...root, tmux: null },
      answers: 'y\n',
      env: NO_FONTS,
      prepareHome: home => {
        everythingElse(home);
        mkdirSync(join(home, '.local', 'share', 'fonts'), { recursive: true });
        writeFileSync(join(home, '.local', 'share', 'fonts', 'mine.otf'), 'x');
      },
    });
    expect(inHome.out).not.toMatch(/Install [^\n]* now\?/);
    const viaNix = await run({
      stubs: { ...root, tmux: null },
      answers: 'y\n',
      env: NO_FONTS,
      prepareHome: home => {
        everythingElse(home);
        const conf = join(home, '..', 'tools', 'no-fonts', 'etc', 'fonts', 'conf.d');
        mkdirSync(conf, { recursive: true });
        writeFileSync(
          join(conf, '50-nix.conf'),
          '<fontconfig><dir>/nix/store/abc-fonts/share/fonts</dir></fontconfig>',
        );
      },
    });
    expect(viaNix.out).not.toMatch(/Install [^\n]* now\?/);
  });

  test('before the question ONE line says where it all comes from; the whole text stands before sudo asks for anything', async () => {
    const result = await run({ stubs: { ...root, id: 'echo 1000', sudo: 'exit 0' }, answers: 'y\n', env: EXTRAS });
    const from = "From this computer's own packages (apt); Google Chrome from Google's signed source, dl.google.com.";
    expect(result.out).toContain(from);
    expect(result.out.indexOf(from)).toBeLessThan(result.out.indexOf('now?'));
    expect(result.out.indexOf('| one git $apt install -y git')).toBeGreaterThan(-1);
    expect(result.out.indexOf('| one git $apt install -y git')).toBeLessThan(result.out.indexOf('$ sudo -v'));
  });

  test('without Chrome among them the line names only the computer’s own packages; on a Mac it says Homebrew', async () => {
    const home = (dir: string): void => {
      mkdirSync(join(dir, '.nix-profile', 'bin'), { recursive: true });
      writeExecutable(join(dir, '.nix-profile', 'bin', 'google-chrome'), 'exit 0');
    };
    const noChrome = await run({ stubs: { ...root }, answers: 'y\n', env: EXTRAS, prepareHome: home });
    expect(noChrome.out).toContain("From this computer's own packages (apt).");
    expect(noChrome.out).not.toContain('dl.google.com');
    const mac = await run({
      os: 'Darwin',
      arch: 'arm64',
      stubs: { brew: 'exit 0', 'stub-sh': STUB_SH, git: null },
      answers: 'y\n',
      env: { ...EXTRAS, FY_INSTALL_MAC_GIT_SHIM: '/nonexistent/git' },
    });
    expect(mac.out).toContain('From Homebrew.');
  });

  test('an UPDATE by the line (Ferretry is already installed here) does not ask about the recommended ones again, only says what is missing at the end', async () => {
    const result = await run({ stubs: { ...root }, already: 'same', answers: 'y\n', env: EXTRAS });
    expect(result.out).not.toMatch(/Install [^\n]* now\?/);
    expect(extrasLog(result.home)).toBe('');
    expect(result.out).toContain('Google Chrome is optional');
    // a first install asks (the cases above), and a missing REQUIRED tool is asked as ever, update or not
    const required = await run({
      stubs: { ...root, tmux: null, 'apt-get': 'exit 0' },
      already: 'same',
      answers: 'n\n',
      env: EXTRAS,
    });
    expect(required.out).toContain('Install tmux now?');
    expect(required.out).not.toContain('Also missing, and recommended');
  });

  test('a Mac with Homebrew: git and Chrome in the one question, no sign-in window (there is none for a Mac), run as the person', async () => {
    const result = await run({
      os: 'Darwin',
      arch: 'arm64',
      stubs: { brew: 'exit 0', 'stub-sh': STUB_SH, git: null },
      answers: 'y\n',
      env: { ...EXTRAS, FY_INSTALL_MAC_GIT_SHIM: '/nonexistent/git' },
    });
    expect(result.out).toContain('Install git, Google Chrome now?');
    expect(extrasLog(result.home)).toBe(scriptFor('brew', ['git', 'chrome']) ?? 'NO-SCRIPT');
  });
});

describe('install.sh channel and version', () => {
  test('CHANNEL=preview installs the rolling v5-preview build, says it is unsigned and prints its commit', async () => {
    const result = await run({
      env: { CHANNEL: 'preview' },
      releases: [
        ['v5.0.0', false],
        ['v5.0.0-rc.2', true],
        ['v5-preview', true],
      ],
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain('the rolling 5.0 preview (v5-preview)');
    expect(result.out).toContain('unsigned');
    expect(result.out).toContain(`installed the 5.0 test build at commit ${'ab12'.repeat(10)}`);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test('VERSION=v5-preview is the same build as CHANNEL=preview', async () => {
    const result = await run({ env: { VERSION: 'v5-preview' }, releases: [['v5-preview', true]] });
    expect(result.code).toBe(0);
    expect(result.out).toContain(`at commit ${'ab12'.repeat(10)}`);
  });

  test('CHANNEL=preview says what failed when no preview is published yet', async () => {
    const result = await run({ env: { CHANNEL: 'preview' }, releases: [['v4.1.0', false]] });
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('curl');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
  });

  test('a preview.txt that does not match its checksum stops the install before anything is copied', async () => {
    const result = await run({ env: { CHANNEL: 'preview' }, releases: [['v5-preview', true]], tamperPreview: true });
    expect(result.code).not.toBe(0);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
    expect(result.calls).toEqual([]);
  });

  test('a preview.txt with no commit stops the install', async () => {
    const result = await run({
      env: { CHANNEL: 'preview' },
      releases: [['v5-preview', true]],
      previewTxt: 'version=5.0.0-preview.7\n',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('preview.txt names no commit');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
  });

  test('a stable install prints no commit and no unsigned notice', async () => {
    const result = await run();
    expect(result.out).not.toContain('test build');
    expect(result.out).not.toContain('unsigned');
  });

  test('VERSION=<tag> installs exactly that tag', async () => {
    const result = await run({ env: { VERSION: 'v5.0.0-rc.1' }, releases: [['v5.0.0-rc.1', true]] });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('looking for the newest test build');
  });

  test('an unknown CHANNEL is refused', async () => {
    const result = await run({ env: { CHANNEL: 'nightly' } });
    expect(result.code).toBe(1);
    expect(result.err).toContain("CHANNEL must be 'stable' or 'preview'");
  });

  test('a checksum that does not match stops the install before anything is copied', async () => {
    const result = await run({ env: { VERSION: 'v5.0.0-rc.1' }, corruptChecksum: true });
    expect(result.code).not.toBe(0);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
    expect(result.calls).toEqual([]);
  });
});

describe('install.sh hints', () => {
  test('prints the PATH line for zsh when BIN_DIR is not on PATH', async () => {
    const result = await run();
    expect(result.out).toContain('is not on your PATH');
    expect(result.out).toContain('>> $HOME/.zshrc');
  });

  test('prints no PATH line when BIN_DIR is already on PATH', async () => {
    const result = await run({ env: { BIN_DIR: '__TOOLS__' } });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('is not on your PATH');
  });

  test('says how to keep the daemon running after logout when lingering is off', async () => {
    const result = await run({ stubs: { loginctl: 'echo Linger=no' } });
    expect(result.out).toContain('loginctl enable-linger "tester"');
  });

  test('says nothing about lingering when it is already on', async () => {
    const result = await run({ stubs: { loginctl: 'echo Linger=yes' } });
    expect(result.out).not.toContain('enable-linger');
  });

  test('says nothing about lingering on a Mac', async () => {
    const result = await run({ os: 'Darwin', arch: 'arm64', stubs: { loginctl: 'echo Linger=no' } });
    expect(result.out).not.toContain('enable-linger');
  });
});

describe('install.sh under dash, the interpreter of `curl | sh`', () => {
  test('is POSIX sh: dash parses it and runs the whole install, from a pipe', async () => {
    const result = await run({ shell: DASH, pipe: {} });
    expect(result.err).not.toContain('Illegal option');
    expect(result.code).toBe(0);
    expect(result.calls).toEqual([
      'daemon install | FY_DAEMON_BIN=' + join(result.binDir, 'fyd') + ' | PATH=' + result.binDir,
      'pair --no-wait | FY_DAEMON_BIN= | PATH=' + (result.calls[1]?.split('PATH=')[1] ?? ''),
    ]);
  });

  test('has no bashisms: the shebang is sh and dash accepts a syntax-only parse', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    expect(text.startsWith('#!/bin/sh\n')).toBe(true);
    const code = text
      .split('\n')
      .filter(line => !line.trimStart().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/\[\[ |pipefail|^\s*local\s|\)=\(|\$\{[A-Za-z_]+\[@\]/m);
    expect(Bun.spawnSync([DASH, '-n', SCRIPT]).exitCode).toBe(0);
  });

  test('also runs under bash, so `| bash` keeps working', async () => {
    const result = await run({ shell: BASH, pipe: {} });
    expect(result.code).toBe(0);
    expect(result.calls).toHaveLength(2);
  });

  test('ends by sending the person to the browser, and says what to do when nothing is paired yet', async () => {
    const result = await run();
    expect(result.out).toContain('go on in the browser. Nothing open there yet? Open the link above.');
    expect(result.out).not.toMatch(/no passkey/i);
    // Said last: after the pairing call, not before it.
    expect(result.out.lastIndexOf('go on in the browser')).toBeGreaterThan(result.out.indexOf('pairing a browser'));
  });
});

describe('install.sh when the download is cut short', () => {
  const total = readFileSync(SCRIPT, 'utf8').length;
  const text = readFileSync(SCRIPT, 'utf8');
  const lines = text.split('\n');
  /** Character offsets of the end of line n (1-based), for cutting on a line boundary. */
  const lineEnd = (n: number): number => lines.slice(0, n).join('\n').length + 1;
  const trapLine = lines.findIndex(line => line.startsWith('trap ')) + 1;
  const lastLine = lines.filter(line => line !== '').length;

  const expectNothingHappened = (result: Outcome, at: number): void => {
    const why = `cut at ${at} of ${total}`;
    expect([why, result.code !== 0]).toEqual([why, true]);
    expect([why, result.calls]).toEqual([why, []]);
    expect([why, existsSync(join(result.binDir, 'fy'))]).toEqual([why, false]);
    expect([why, existsSync(join(result.binDir, 'fyd'))]).toEqual([why, false]);
  };

  test('the script ends with a single call to main, and nothing after it', () => {
    expect(text.trimEnd().split('\n').at(-1)).toBe('main "$@"');
    expect(text.match(/^main "\$@"$/gm)).toHaveLength(1);
  });

  test('a script cut at any line boundary never installs, starts the service or exits 0', async () => {
    const cuts = new Set<number>();
    // From the trap (line 4) on: before the first statement the stream is an empty script, which nothing can tell from no script.
    for (let n = trapLine; n < lastLine; n += 7) cuts.add(lineEnd(n));
    cuts.add(lineEnd(trapLine));
    for (let n = lastLine - 12; n < lastLine; n++) cuts.add(lineEnd(n));
    for (const at of [...cuts].sort((a, b) => a - b)) expectNothingHappened(await run({ pipe: { cutAt: at } }), at);
  }, 120_000);

  test('a script cut in the middle of the final call line never exits 0 or installs', async () => {
    const start = text.lastIndexOf('main "$@"');
    for (const at of [start, start + 1, start + 2, start + 3, start + 6, start + 7, start + 8]) {
      expectNothingHappened(await run({ pipe: { cutAt: at } }), at);
    }
  });

  test('a script cut inside the body of main runs nothing, because the function never finished parsing', async () => {
    const at = text.indexOf('echo "⬇️  downloading');
    expectNothingHappened(await run({ pipe: { cutAt: at } }), at);
    const late = text.indexOf('"${cli}" pair');
    expectNothingHappened(await run({ pipe: { cutAt: late } }), late);
  });

  test('says why when the stream ended before main was called', async () => {
    const at = lineEnd(lastLine - 1);
    const result = await run({ pipe: { cutAt: at } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('download was cut short');
  });

  test('an interrupted archive download is a different failure: the checksum stops it before anything is copied', async () => {
    const result = await run({ env: { VERSION: 'v5.0.0-rc.1' }, truncateArchive: true });
    expect(result.code).not.toBe(0);
    expect(result.err).not.toContain('download was cut short');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
    expect(result.calls).toEqual([]);
  });
});

// ---- installing tmux, and the PATH line, behind one question each ---------------------------------------

/** A package manager stub: logs its call (`$LOG`) and, on an install, makes `tmux` and/or `git` exist on PATH (git is never asked for; a package may still bring it). */
const manager = (name: string, appears: readonly string[] = ['tmux', 'git'], exitCode = 0): Record<string, string> => ({
  [name]: [
    `echo "${name} $*" >>"$LOG"`,
    `case "$*" in *install*|*-S*|*add*) ${appears.map(tool => `printf '#!/bin/sh\\nexit 0\\n' >"\${0%/*}/${tool}"; chmod +x "\${0%/*}/${tool}"`).join('; ')} ;; esac`,
    `exit ${exitCode}`,
  ].join('\n'),
});
/** sudo: logs its call, `-v` (the one password question) succeeds, and anything else runs. */
const SUDO = 'echo "sudo $*" >>"$LOG"; case "$1" in -v) exit 0 ;; -n) shift ;; esac; exec "$@"';
/** A sudo that allows apt-get update and nothing else (a restricted sudoers entry): it denies the install itself. */
const SUDO_UPDATE_ONLY =
  'echo "sudo $*" >>"$LOG"; case "$1" in -v) exit 0 ;; apt-get) case "$2" in update) exit 0 ;; esac ;; esac; echo "Sorry, user bob is not allowed to execute that as root." >&2; exit 1';
/** An account sudo refuses, the way a real one does: `-v` fails and nothing else ever runs. */
const SUDO_REFUSES = 'echo "sudo $*" >>"$LOG"; echo "bob is not in the sudoers file." >&2; exit 1';
const USER_ID = 'echo 1000';
const ROOT_ID = 'echo 0';

describe('install.sh installs a missing tmux after one question', () => {
  const missing = { tmux: null, git: null };

  test('yes: runs apt-get update, then apt-get install, in plain view through sudo, and goes on with the install', async () => {
    const result = await run({ stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID }, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Install tmux now? [Y/n]');
    expect(result.out).toContain('$ sudo apt-get update');
    expect(result.out).toContain('$ sudo apt-get install -y tmux');
    expect(result.calls.slice(0, 5)).toEqual([
      'sudo -v',
      'sudo apt-get update',
      'apt-get update',
      'sudo apt-get install -y tmux',
      'apt-get install -y tmux',
    ]);
    expect(result.out).toContain('✅ tmux is present');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test('Enter alone is yes', async () => {
    const result = await run({ stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID }, answers: '\n' });
    expect(result.code).toBe(0);
    expect(result.calls).toContain('apt-get install -y tmux');
  });

  for (const answer of ['n', 'no', 'maybe', 'N']) {
    test(`"${answer}" is no: today's lines, exit 1, nothing installed`, async () => {
      const result = await run({
        stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
        answers: `${answer}\n`,
      });
      expect(result.code).toBe(1);
      // Said once, as the question's own preface; the lines to run come after it, never the same sentences again.
      expect(result.out.split('tmux is missing').length - 1 + result.err.split('tmux is missing').length - 1).toBe(1);
      expect(result.err).toContain('sudo apt install tmux');
      expect(result.err).not.toContain('is missing');
      expect(result.calls).toEqual([]);
      expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
    });
  }

  test('a closed terminal (no answer at all) is no', async () => {
    const result = await run({ stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID }, answers: '' });
    expect(result.code).toBe(1);
    expect(result.calls).toEqual([]);
  });

  test('FY_INSTALL_YES=1 installs with no question and no terminal', async () => {
    const result = await run({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      env: { FY_INSTALL_YES: '1' },
    });
    expect(result.code).toBe(0);
    expect(result.calls).toContain('apt-get install -y tmux');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test("no terminal and no FY_INSTALL_YES: today's lines, exit 1, nothing run", async () => {
    const result = await run({ stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('sudo apt install tmux');
    expect(result.out).not.toContain('[Y/n]');
    const said = (text: string): number => text.split('tmux is missing').length - 1;
    expect(said(result.out) + said(result.err)).toBe(1);
    expect(result.calls).toEqual([]);
  });

  test('root runs the manager without sudo', async () => {
    const result = await run({ stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: ROOT_ID }, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.calls.slice(0, 2)).toEqual(['apt-get update', 'apt-get install -y tmux']);
    expect(result.out).not.toContain('sudo');
  });

  test('a manager that fails is named, the lines are printed, exit 1 and nothing is installed', async () => {
    const result = await run({
      stubs: { ...missing, ...manager('apt-get', [], 100), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('that command failed: sudo apt-get update');
    expect(result.err).toContain('tmux was not installed');
    expect(result.err).toContain(
      'That did not work. If this account may not install programs, ask the person who looks after this computer to run:',
    );
    expect(result.err).toContain('apt-get update && apt-get install -y tmux');
    expect(result.err).not.toContain('sudo apt install');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
  });

  test('a manager that succeeds but leaves a tool missing says which', async () => {
    const result = await run({
      stubs: { ...missing, ...manager('apt-get', ['git']), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('tmux still cannot be found');
    expect(result.err).not.toContain('git is missing');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
  });

  test('only tmux missing: the question and the install name only tmux', async () => {
    const result = await run({
      stubs: { tmux: null, ...manager('apt-get', ['tmux']), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.out).toContain('Install tmux now? [Y/n]');
    expect(result.out).not.toContain('git and tmux');
    expect(result.calls).toContain('apt-get install -y tmux');
  });

  test('only git missing: no question, no package manager run, the install goes through', async () => {
    const result = await run({
      stubs: { git: null, ...manager('apt-get', ['git']), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('Install ');
    expect(result.calls.filter(call => call.includes('apt-get'))).toEqual([]);
    expect(result.out).toContain('git is optional');
  });

  test('nothing missing: no question is asked and no manager runs', async () => {
    const result = await run({ stubs: { ...manager('apt-get'), sudo: SUDO, id: USER_ID }, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('Install ');
    expect(result.calls.filter(call => call.includes('apt-get'))).toEqual([]);
  });

  const flavours: readonly (readonly [string, string])[] = [
    ['dnf', 'dnf install -y tmux'],
    ['yum', 'yum install -y tmux'],
    ['pacman', 'pacman -S --noconfirm tmux'],
    ['zypper', 'zypper --non-interactive install tmux'],
    ['apk', 'apk add tmux'],
  ];
  for (const [name, line] of flavours) {
    test(`${name}: runs "${line}" with no questions of its own`, async () => {
      const result = await run({ stubs: { ...missing, ...manager(name), sudo: SUDO, id: USER_ID }, answers: 'y\n' });
      expect(result.code).toBe(0);
      expect(result.calls).toContain(line);
      expect(result.calls).not.toContain('apt-get update');
    });
  }

  test('the package manager cannot read the rest of a piped script from stdin', async () => {
    const aptGet = `cat >/dev/null\n${manager('apt-get')['apt-get']}`;
    const stubs = { ...missing, 'apt-get': aptGet, sudo: SUDO, id: USER_ID };
    const result = await run({ stubs, pipe: {}, env: { FY_INSTALL_YES: '1' } });
    expect(result.code).toBe(0);
    expect(result.calls).toContain('apt-get install -y tmux');
  });

  test('a real pseudo-terminal: the answer is read from /dev/tty, not from the script on stdin', async () => {
    if (!Bun.which('script')) return;
    const result = await run({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      realPty: true,
      answers: 'y\n',
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Install tmux now?');
    expect(result.calls).toContain('apt-get install -y tmux');
  });
});

describe('install.sh on a computer without curl (an Ubuntu desktop, reached with wget)', () => {
  /** apt-get that puts the real curl on PATH when it is asked for, and stub tmux and git, like the real package would. */
  const aptGet = [
    'echo "apt-get $*" >>"$LOG"',
    'case "$*" in install*curl*) ln -s "$REAL_CURL" "${0%/*}/curl" ;; esac',
    `case "$*" in install*tmux*) for t in tmux git; do printf '#!/bin/sh\\nexit 0\\n' >"\${0%/*}/$t"; chmod +x "\${0%/*}/$t"; done ;; esac`,
  ].join('\n');
  const tools = {
    curl: null,
    'apt-get': aptGet,
    ln: `exec ${Bun.which('ln') ?? '/bin/ln'} "$@"`,
    sudo: SUDO,
    id: USER_ID,
  };
  const env = { REAL_CURL: Bun.which('curl') ?? '/usr/bin/curl' };

  test('curl and tmux missing (and git too): one question names the two, one install, and the download then works', async () => {
    const result = await run({ stubs: { ...tools, tmux: null, git: null }, env, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.out).toContain('curl is missing. This installer downloads fy with it.');
    expect(result.out).toContain('Install curl and tmux now? [Y/n]');
    expect(result.calls.filter(call => call.startsWith('apt-get'))).toEqual([
      'apt-get update',
      'apt-get install -y curl tmux',
    ]);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test('only curl missing: the question and the install name only curl', async () => {
    const result = await run({ stubs: tools, env, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Install curl now? [Y/n]');
    expect(result.calls).toContain('apt-get install -y curl');
  });

  test('curl and one more missing reads as two names', async () => {
    const result = await run({ stubs: { ...tools, tmux: null }, env, answers: 'y\n' });
    expect(result.out).toContain('Install curl and tmux now? [Y/n]');
  });

  test('no: the curl line is printed, nothing is downloaded, and skipping the check is not offered', async () => {
    const result = await run({ stubs: { ...tools, tmux: null }, env, answers: 'n\n' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('sudo apt install curl');
    expect(result.err).toContain('Then run this installer again.');
    expect(result.err).not.toContain('FY_INSTALL_SKIP_PREFLIGHT');
    expect(result.out).not.toContain('downloading');
  });

  test('an account that may not install programs gets one line for the administrator, with curl in it', async () => {
    const result = await run({
      stubs: { ...tools, tmux: null, git: null, sudo: SUDO_REFUSES },
      env,
      answers: 'y\n',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('apt-get update && apt-get install -y curl tmux');
    expect(result.err).not.toContain('FY_INSTALL_SKIP_PREFLIGHT');
  });

  test('FY_INSTALL_SKIP_PREFLIGHT=1 still says that curl is missing, before any download', async () => {
    const result = await run({ stubs: tools, env: { ...env, FY_INSTALL_SKIP_PREFLIGHT: '1' } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('curl is missing. This installer downloads fy with it.');
    expect(result.err).toContain('sudo apt install curl');
    expect(result.out).not.toContain('downloading');
  });
});

describe('install.sh on a Mac', () => {
  const mac = { os: 'Darwin', arch: 'arm64' } as const;

  test('tmux through brew, never with sudo', async () => {
    const result = await run({
      ...mac,
      stubs: { tmux: null, ...manager('brew', ['tmux']), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Install tmux now? [Y/n]');
    expect(result.calls).toContain('brew install tmux');
    expect(result.calls.filter(call => call.startsWith('sudo'))).toEqual([]);
  });

  test("tmux with no brew: the line to Homebrew's own site, no question, nothing installed", async () => {
    const result = await run({ ...mac, stubs: { tmux: null }, answers: 'y\n' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('https://brew.sh');
    expect(result.out).not.toContain('[Y/n]');
  });
});

describe('install.sh checks the tmux release', () => {
  const tmuxIs = (version: string): Record<string, string> => ({ tmux: `echo "tmux ${version}"` });

  test('older than 3.2 is refused before anything is downloaded or installed', async () => {
    for (const version of ['3.1c', '3.0a', '2.9']) {
      const result = await run({ stubs: tmuxIs(version) });
      expect(result.code).toBe(1);
      expect(result.err).toContain(`tmux ${version} is too old`);
      expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
    }
  });

  test('3.2 to 3.6 works, with one plain line about what is lost', async () => {
    for (const version of ['3.2a', '3.3a', '3.4', '3.6a']) {
      const result = await run({ stubs: tmuxIs(version) });
      expect(result.code).toBe(0);
      expect(result.out).toContain(`tmux ${version} works.`);
      expect(result.out).toContain('3.7 or newer removes that');
    }
  });

  test('3.7 and newer say nothing, and so does an answer that cannot be read', async () => {
    for (const version of ['3.7', '3.8', 'next-3.9']) {
      const result = await run({ stubs: tmuxIs(version) });
      expect(result.code).toBe(0);
      expect(result.out).not.toContain(' works.');
    }
    expect((await run()).out).not.toContain(' works.');
  });
});

describe('install.sh offers to put BIN_DIR on PATH', () => {
  const line = (binDir: string): string => `export PATH="${binDir}:$PATH"`;
  const count = (text: string, needle: string): number => text.split(needle).length - 1;

  test('yes appends the line to the right file and still says to open a new terminal', async () => {
    const result = await run({ answers: 'y\n' });
    expect(result.out).toContain('Add it to ~/.zshrc now? [Y/n]');
    const rc = readFileSync(join(result.home, '.zshrc'), 'utf8');
    expect(count(rc, line(result.binDir))).toBe(1);
    expect(result.out).toContain('Open a new terminal');
  });

  test('Enter is yes; no is no and prints the line to run instead', async () => {
    expect(existsSync(join((await run({ answers: '\n' })).home, '.zshrc'))).toBe(true);
    const no = await run({ answers: 'n\n' });
    expect(existsSync(join(no.home, '.zshrc'))).toBe(false);
    expect(no.out).toContain('echo ');
    expect(no.out).toContain('>> $HOME/.zshrc');
  });

  test('FY_INSTALL_YES=1 adds it without a question', async () => {
    const result = await run({ env: { FY_INSTALL_YES: '1' } });
    expect(result.out).not.toContain('[Y/n]');
    expect(readFileSync(join(result.home, '.zshrc'), 'utf8')).toContain(line(result.binDir));
  });

  test('no terminal: only the line is printed and no file is touched', async () => {
    const result = await run();
    expect(result.out).toContain('>> $HOME/.zshrc');
    expect(existsSync(join(result.home, '.zshrc'))).toBe(false);
  });

  test('never a second time: only our own exact line counts as already there', async () => {
    const binDir = join(sandbox(), 'bin');
    const exact = await run({ answers: 'y\n', env: { BIN_DIR: binDir }, homeFiles: { '.zshrc': `${line(binDir)}\n` } });
    expect(count(readFileSync(join(exact.home, '.zshrc'), 'utf8'), binDir)).toBe(1);
    expect(exact.out).not.toContain('[Y/n]');
    expect(exact.out).toContain('already puts it on your PATH');
  });

  test("somebody else's PATH line is never read: the question is asked and ours is added (a second entry is harmless)", async () => {
    for (const other of [
      'export PATH="$HOME/.local/bin:$PATH"',
      'export PATH=$HOME/.local/bin:/usr/local/bin:$PATH',
      '# export PATH=$HOME/bin:$HOME/.local/bin:/usr/local/bin:$PATH',
      'export PATH="$HOME/.local/bin-old:$PATH"',
    ]) {
      const result = await run({ answers: 'y\n', homeFiles: { '.zshrc': `${other}\n` } });
      expect([other, result.out.includes('Add it to ~/.zshrc now? [Y/n]')]).toEqual([other, true]);
      expect(readFileSync(join(result.home, '.zshrc'), 'utf8')).toContain(line(result.binDir));
      expect(readFileSync(join(result.home, '.zshrc'), 'utf8').split('\n')[0]).toBe(other);
    }
  });
  test('a run twice over adds the line once', async () => {
    const env = { BIN_DIR: join(sandbox(), 'bin') };
    const first = await run({ answers: 'y\n', env });
    const rc = readFileSync(join(first.home, '.zshrc'), 'utf8');
    const second = await run({ answers: 'y\n', env, homeFiles: { '.zshrc': rc } });
    expect(count(readFileSync(join(second.home, '.zshrc'), 'utf8'), env.BIN_DIR)).toBe(1);
    expect(second.out).not.toContain('[Y/n]');
  });

  test('bash on Linux is .bashrc, on a Mac .bash_profile', async () => {
    const linux = await run({ answers: 'y\n', env: { SHELL: '/bin/bash' } });
    expect(existsSync(join(linux.home, '.bashrc'))).toBe(true);
    const mac = await run({ os: 'Darwin', arch: 'arm64', answers: 'y\n', env: { SHELL: '/bin/bash' } });
    expect(existsSync(join(mac.home, '.bash_profile'))).toBe(true);
  });

  test('fish uses fish_add_path, never a file', async () => {
    const result = await run({
      answers: 'y\n',
      env: { SHELL: '/usr/bin/fish' },
      stubs: { fish: 'echo "fish $*" >>"$LOG"' },
    });
    expect(result.out).toContain('Add it with fish_add_path now? [Y/n]');
    expect(existsSync(join(result.home, '.zshrc'))).toBe(false);
    expect(existsSync(join(result.home, '.profile'))).toBe(false);
    expect(result.calls.some(call => call.startsWith('fish -c fish_add_path'))).toBe(true);
  });

  test('FY_INSTALL_SERVICE=0 offers it too, since the line is wanted either way', async () => {
    const result = await run({ answers: 'y\n', env: { FY_INSTALL_SERVICE: '0' } });
    expect(readFileSync(join(result.home, '.zshrc'), 'utf8')).toContain(line(result.binDir));
  });
});

describe('install.sh does nothing on a cut stream, installing or not', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  const stubs = { tmux: null, git: null, ...manager('apt-get'), sudo: SUDO, id: USER_ID };

  test('FY_INSTALL_YES=1 and a stream cut every few bytes never runs the manager, installs or exits 0', async () => {
    const cuts: number[] = [];
    // From the end of the trap line: before it the stream is an empty script, which nothing can tell from no script.
    const first = text.indexOf('\n', text.indexOf('\ntrap ') + 1) + 1;
    for (let at = first; at < text.length - 1; at += 233) cuts.push(at);
    // `main` with no quote after it is a complete call (and harmless), so the cut inside the final line is at its third and sixth character.
    cuts.push(text.lastIndexOf('main "$@"') + 3, text.lastIndexOf('main "$@"') + 6);
    for (const at of cuts) {
      const result = await run({ stubs, env: { FY_INSTALL_YES: '1' }, pipe: { cutAt: at } });
      const why = `cut at ${at}`;
      expect([why, result.code !== 0]).toEqual([why, true]);
      expect([why, result.calls]).toEqual([why, []]);
      expect([why, existsSync(join(result.binDir, 'fy'))]).toEqual([why, false]);
      expect([why, existsSync(join(result.home, '.zshrc'))]).toEqual([why, false]);
    }
  }, 240_000);

  test('the whole script, piped, with FY_INSTALL_YES=1, installs everything in order', async () => {
    const result = await run({ stubs, env: { FY_INSTALL_YES: '1' }, pipe: {} });
    expect(result.code).toBe(0);
    expect(result.calls.indexOf('apt-get install -y tmux')).toBeGreaterThanOrEqual(0);
    expect(readFileSync(join(result.home, '.zshrc'), 'utf8')).toContain('export PATH=');
  });
});

describe('install.sh PATH line, review round 1', () => {
  const rcOf = (result: Outcome, name: string): string => readFileSync(join(result.home, name), 'utf8');

  test('a startup file with no final newline keeps its last line intact', async () => {
    const result = await run({ answers: 'y\n', homeFiles: { '.zshrc': 'export EDITOR=vim' } });
    const rc = rcOf(result, '.zshrc');
    expect(rc.startsWith('export EDITOR=vim\nexport PATH=')).toBe(true);
    expect(rc.endsWith('\n')).toBe(true);
    const commentLast = await run({ answers: 'y\n', homeFiles: { '.zshrc': '# my notes' } });
    expect(rcOf(commentLast, '.zshrc').split('\n')[0]).toBe('# my notes');
  });

  test('a Mac with bash and only ~/.profile gets the line in ~/.profile, not a new ~/.bash_profile', async () => {
    const result = await run({
      os: 'Darwin',
      arch: 'arm64',
      answers: 'y\n',
      env: { SHELL: '/bin/bash' },
      homeFiles: { '.profile': 'export A=1\n' },
    });
    expect(existsSync(join(result.home, '.bash_profile'))).toBe(false);
    expect(rcOf(result, '.profile')).toContain('export PATH=');
    const login = await run({
      os: 'Darwin',
      arch: 'arm64',
      answers: 'y\n',
      env: { SHELL: '/bin/bash' },
      homeFiles: { '.bash_login': '# x\n', '.profile': 'export A=1\n' },
    });
    expect(rcOf(login, '.bash_login')).toContain('export PATH=');
    expect(rcOf(login, '.profile')).not.toContain('export PATH=');
  });

  test('a BIN_DIR that is not a plain absolute path is printed, never written into a startup file', async () => {
    for (const bad of ['relative/bin', '/tmp/x$(touch pwned)', '/tmp/a"b', '/tmp/a`b', '/tmp/a\\b', '/tmp/a$HOME']) {
      const result = await run({ answers: 'y\n', env: { BIN_DIR: bad } });
      expect([bad, existsSync(join(result.home, '.zshrc'))]).toEqual([bad, false]);
      expect(result.out).toContain('is not on your PATH');
    }
  });
});

describe('install.sh package manager, review round 1', () => {
  const missing = { tmux: null, git: null };

  test('a manager that exits non-zero but left both tools in place does not stop the install', async () => {
    const result = await run({
      stubs: { ...missing, ...manager('apt-get', ['tmux', 'git'], 100), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(0);
    expect(result.err).not.toContain('was not installed');
    expect(result.out).toContain('✅ tmux is present');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test('only the tool still missing is named after a partial failure', async () => {
    const result = await run({
      stubs: { ...missing, ...manager('apt-get', ['git'], 100), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('tmux was not installed');
    expect(result.err).not.toContain('git was not installed');
    expect(result.err).toContain('apt-get update && apt-get install -y tmux');
    expect(result.err).not.toContain('sudo apt install');
  });

  test('a failed apt-get update does not stop the install itself', async () => {
    const result = await run({
      stubs: {
        ...missing,
        'apt-get': `echo "apt-get $*" >>"$LOG"\ncase "$1" in update) exit 100 ;; esac\nfor t in tmux git; do printf '#!/bin/sh\\nexit 0\\n' >"\${0%/*}/$t"; chmod +x "\${0%/*}/$t"; done`,
        sudo: SUDO,
        id: USER_ID,
      },
      answers: 'y\n',
    });
    expect(result.code).toBe(0);
    expect(result.calls).toContain('apt-get install -y tmux');
  });

  test('a tmux this run just installed and that is too old says where to go next', async () => {
    const result = await run({
      stubs: {
        ...missing,
        'apt-get': `echo "apt-get $*" >>"$LOG"\ncase "$1" in install) printf '#!/bin/sh\\necho tmux 3.0a\\n' >"\${0%/*}/tmux"; printf '#!/bin/sh\\nexit 0\\n' >"\${0%/*}/git"; chmod +x "\${0%/*}/tmux" "\${0%/*}/git" ;; esac`,
        sudo: SUDO,
        id: USER_ID,
      },
      answers: 'y\n',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('too old');
    expect(result.err).toContain("distribution's tmux package");
  });
});

describe('install.sh when sudo refuses later', () => {
  const missing = { tmux: null, git: null };

  test('no terminal, FY_INSTALL_YES=1, a sudo that needs a password: one denial, no second try, the admin sentence', async () => {
    const result = await run({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO_REFUSES, id: USER_ID },
      env: { FY_INSTALL_YES: '1' },
    });
    expect(result.code).toBe(1);
    expect(result.calls).toEqual(['sudo apt-get update', 'sudo -n true']);
    expect(result.err).toContain(
      'That did not work. If this account may not install programs, ask the person who looks after this computer to run:',
    );
    expect(result.err).toContain('apt-get update && apt-get install -y tmux');
    expect(result.err).toContain('Then run this installer again.');
    expect(result.err).not.toContain('sudo apt install');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
  });

  test('a sudo that allows only apt-get update: the denied install ends with the sentence, not the sudo line', async () => {
    const result = await run({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO_UPDATE_ONLY, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('That did not work.');
    expect(result.err).toContain('apt-get update && apt-get install -y tmux');
    expect(result.err).not.toContain('sudo apt install');
    expect(result.calls.filter(call => call === 'sudo apt-get install -y tmux')).toHaveLength(1);
  });

  test('passwordless sudo with no terminal keeps working', async () => {
    const result = await run({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      env: { FY_INSTALL_YES: '1' },
    });
    expect(result.code).toBe(0);
    expect(result.calls).toContain('apt-get install -y tmux');
  });

  test('a failed apt-get update that is not a sudo refusal still tries the install', async () => {
    const result = await run({
      stubs: {
        ...missing,
        'apt-get': `echo "apt-get $*" >>"$LOG"\ncase "$1" in update) exit 100 ;; esac\nfor t in tmux git; do printf '#!/bin/sh\\nexit 0\\n' >"\${0%/*}/$t"; chmod +x "\${0%/*}/$t"; done`,
        sudo: SUDO,
        id: USER_ID,
      },
      env: { FY_INSTALL_YES: '1' },
    });
    expect(result.code).toBe(0);
    expect(result.calls).toContain('apt-get install -y tmux');
  });
});

describe('install.sh for an account that cannot use sudo', () => {
  const missing = { tmux: null, git: null };
  const said = (result: Outcome, text: string): number =>
    result.out.split(text).length - 1 + result.err.split(text).length - 1;

  test('sudo refuses the account: one password question, one sentence with the line for an administrator, nothing installed', async () => {
    const result = await run({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO_REFUSES, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(1);
    expect(result.calls).toEqual(['sudo -v']);
    expect(result.err).toContain('This account may not install programs.');
    expect(result.err).toContain('apt-get update && apt-get install -y tmux');
    expect(result.err).toContain('Then run this installer again.');
    expect(result.err).not.toContain('sudo apt');
    expect(result.out).not.toContain('trying the install anyway');
    expect(said(result, 'tmux is missing')).toBe(1);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
  });

  test('the administrator line follows the package manager and the tools that are missing', async () => {
    const result = await run({
      stubs: { tmux: null, git: null, ...manager('dnf', ['tmux']), sudo: SUDO_REFUSES, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.err).toContain('dnf install -y tmux');
    expect(result.err).not.toContain('git');
  });

  test('no sudo and not root: the missing lines once, then the same sentence, never "sudo apt install"', async () => {
    const result = await run({ stubs: { ...missing, ...manager('apt-get'), id: USER_ID }, answers: 'y\n' });
    expect(result.code).toBe(1);
    expect(said(result, 'tmux is missing')).toBe(1);
    expect(result.err).toContain('This account may not install programs.');
    expect(result.err).toContain('apt-get update && apt-get install -y tmux');
    expect(result.err).not.toContain('sudo apt install');
    expect(result.calls).toEqual([]);
  });

  test('no sudo, not root and no terminal: the same single print', async () => {
    const result = await run({ stubs: { ...missing, ...manager('apt-get'), id: USER_ID } });
    expect(result.code).toBe(1);
    expect(said(result, 'tmux is missing')).toBe(1);
    expect(result.err).toContain('This account may not install programs.');
  });

  test('FY_INSTALL_YES with no terminal does not read a failed sudo as "this account may not"', async () => {
    const result = await run({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO_REFUSES, id: USER_ID },
      env: { FY_INSTALL_YES: '1' },
    });
    expect(result.code).toBe(1);
    expect(result.err).not.toContain('This account may not install programs.');
    expect(result.err).toContain('that command failed');
  });
});

// ---- Ferretry 5 over a home of an older Ferretry ----------------------------------------------------------------

/** The made-up homes both the kernel and the installer are asked about. `write` makes one under `home`. */
const HOMES: Record<string, (home: string) => void> = {
  'version 4 (layout-version, no home.json)': home => {
    mkdirSync(join(home, 'logs'), { recursive: true });
    writeFileSync(join(home, 'layout-version'), '2\n');
    writeFileSync(join(home, 'logs', 'fyd.log'), 'fyd 4.297.4 ready\n');
  },
  'what a living version 4 writes into a NEW folder': home => {
    mkdirSync(join(home, 'state', 'board'), { recursive: true });
    writeFileSync(join(home, 'health-events.jsonl'), '{}\n');
    writeFileSync(join(home, 'monitor.json'), '{}\n');
    writeFileSync(join(home, 'state', 'board', 'sweep.json'), '{}\n');
  },
  'a Ferretry 5 home': home => {
    writeFileSync(join(home, 'home.json'), '{"format":1,"createdBy":"t","createdAt":"2026-12-24T00:00:00.000Z"}');
    writeFileSync(join(home, 'layout-version'), 'whatever\n');
  },
  'an empty folder': () => {},
  'a killed first boot (only our folders and lock)': home => {
    for (const folder of ['config', 'state', 'state/kernel', 'run', 'logs'])
      mkdirSync(join(home, folder), { recursive: true });
    writeFileSync(join(home, 'run', 'daemon.lock'), '');
    writeFileSync(join(home, 'home.json.abc_123.tmp'), '{"format":1');
  },
  // The kernel's HOME_JSON_TEMP is home.json.<one or more of A-Za-z0-9_->.tmp: nothing else, and not an empty middle.
  'a temp name with a dot in the middle (home.json.alice.backup.tmp)': home => {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'home.json.alice.backup.tmp'), '{}');
  },
  'a temp name with an empty middle (home.json..tmp)': home => {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'home.json..tmp'), '{}');
  },
  'a killed first boot plus one stranger file': home => {
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(join(home, 'config', 'notes.txt'), 'mine');
  },
};

/** The kernel's own answer for a folder: the same scan and `decideHome` the daemon uses. */
async function kernelRefuses(folder: string): Promise<boolean> {
  const { existsSync, lstatSync, readdirSync } = await import('node:fs');
  if (!existsSync(folder)) return false;
  const top = readdirSync(folder);
  const homeJson = join(folder, 'home.json');
  const probe: HomeProbe = existsSync(homeJson)
    ? { kind: 'home-json', text: readFileSync(homeJson, 'utf8') }
    : top.length === 0
      ? { kind: 'empty' }
      : {
          kind: 'no-home-json',
          entries: await scanHomeEntries(
            {
              lstat: async path => {
                try {
                  const info = lstatSync(path);
                  return {
                    kind: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'link',
                    size: info.size,
                  } as {
                    kind: HomeEntry['kind'];
                    size: number;
                  };
                } catch {
                  return undefined;
                }
              },
              list: async path => readdirSync(path),
            },
            folder,
            top,
          ),
        };
  return decideHome(folder, probe).kind === 'refuse';
}

describe('install.sh meets the home of an older Ferretry before it copies anything', () => {
  const five = { releases: [['v5.0.0', true]] as const, env: { VERSION: 'v5.0.0' } };

  for (const [name, write] of Object.entries(HOMES)) {
    test(`agrees with the kernel's decideHome on: ${name}`, async () => {
      let folder = '';
      const result = await run({
        ...five,
        prepareHome: home => {
          folder = join(home, '.ferretry');
          mkdirSync(folder, { recursive: true });
          write(folder);
        },
      });
      const refuses = await kernelRefuses(folder);
      // Only the "not empty, no home.json" refusal is the installer's; a broken home.json is the daemon's own sentence.
      const hasHomeJson = existsSync(join(folder, 'home.json'));
      const installerRefused =
        result.code === 1 && result.err.includes('Nothing of Ferretry was installed or changed.');
      expect(installerRefused).toBe(refuses && !hasHomeJson);
      if (installerRefused) {
        expect(result.err).toContain(OLDER_HOME_REMEDY_BY_INSTALLER.installLine);
        expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
        expect(existsSync(join(result.binDir, 'fyd'))).toBe(false);
        expect(result.calls).toEqual([]);
      } else {
        expect(result.code).toBe(0);
        expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
      }
    });
  }

  test('a missing home is a machine without Ferretry: installs as today', async () => {
    const result = await run(five);
    expect(result.code).toBe(0);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test('FY_HOME elsewhere is looked at instead of ~/.ferretry: a version 4 home there stops it, one only at ~/.ferretry does not', async () => {
    const v4 = HOMES['version 4 (layout-version, no home.json)'];
    const there = await run({
      ...five,
      prepareHome: home => {
        mkdirSync(join(home, 'elsewhere'), { recursive: true });
        v4?.(join(home, 'elsewhere'));
      },
      env: { VERSION: 'v5.0.0', FY_HOME: '__TOOLS__/../home/elsewhere' },
    });
    expect(there.code).toBe(1);
    expect(there.err).toContain('Nothing of Ferretry was installed or changed.');
    const notThere = await run({
      ...five,
      prepareHome: home => v4?.(join(home, '.ferretry')),
      env: { VERSION: 'v5.0.0', FY_HOME: '__TOOLS__/../home/elsewhere' },
    });
    expect(notThere.code).toBe(0);
  });

  describe('FY_HOME elsewhere while the fy already installed is a 4.x', () => {
    const v4 = HOMES['version 4 (layout-version, no home.json)'];
    /** A 4.x fy already in BIN_DIR, and ~/.ferretry holding `kind` of home. */
    const withInstalledFour =
      (mine: ((home: string) => void) | undefined, version = '4.297.4') =>
      (home: string) => {
        mkdirSync(join(home, '.local', 'bin'), { recursive: true });
        writeExecutable(join(home, '.local', 'bin', 'fy'), `echo "fy ${version}"`);
        mine?.(join(home, '.ferretry'));
        mkdirSync(join(home, 'elsewhere'), { recursive: true });
      };
    const env = { VERSION: 'v5.0.0', FY_HOME: '__TOOLS__/../home/elsewhere' };

    test('~/.ferretry is version 4 and the fy there is a 4.x: stopped, nothing replaced', async () => {
      const result = await run({ ...five, env, prepareHome: withInstalledFour(v4) });
      expect(result.code).toBe(1);
      expect(result.err).toContain('Nothing of Ferretry was installed or changed.');
      // "point FY_HOME elsewhere" is a circle here (the person just did): the way out is another BIN_DIR.
      expect(result.err).toContain("This would replace Ferretry 4's own programs in");
      expect(result.err).toContain('set BIN_DIR to another folder to have both.');
      expect(readFileSync(join(result.binDir, 'fy'), 'utf8')).toContain('fy 4.297.4');
    });

    test('the person moved ~/.ferretry aside although fy is still a 4.x: goes through', async () => {
      const result = await run({ ...five, env, prepareHome: withInstalledFour(undefined) });
      expect(result.code).toBe(0);
      expect(readFileSync(join(result.binDir, 'fy'), 'utf8')).not.toContain('fy 4.297.4');
    });

    test('~/.ferretry is version 4 but the fy there is already a 5.x: as today, goes through', async () => {
      const result = await run({ ...five, env, prepareHome: withInstalledFour(v4, '5.0.0') });
      expect(result.code).toBe(0);
    });

    test('~/.ferretry is version 4 and the fy there cannot say its version: treated as version 4, stopped', async () => {
      const result = await run({
        ...five,
        env,
        prepareHome: home => {
          mkdirSync(join(home, '.local', 'bin'), { recursive: true });
          writeExecutable(join(home, '.local', 'bin', 'fy'), 'exit 0');
          v4?.(join(home, '.ferretry'));
          mkdirSync(join(home, 'elsewhere'), { recursive: true });
        },
      });
      expect(result.code).toBe(1);
      expect(result.err).toContain('set BIN_DIR to another folder to have both.');
    });

    test('~/.ferretry is version 4 and there is no fy at all: as today, goes through', async () => {
      const result = await run({
        ...five,
        env,
        prepareHome: home => {
          v4?.(join(home, '.ferretry'));
          mkdirSync(join(home, 'elsewhere'), { recursive: true });
        },
      });
      expect(result.code).toBe(0);
    });
  });

  test('installing a version 4 (VERSION=v4.297.4) is never stopped by a version 4 home', async () => {
    const result = await run({
      releases: [['v4.297.4', true]],
      env: { VERSION: 'v4.297.4' },
      prepareHome: home => HOMES['version 4 (layout-version, no home.json)']?.(join(home, '.ferretry')),
    });
    expect(result.code).toBe(0);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test('"latest" is judged by what it turns out to be, before any file is copied: 5 stops, 4 goes on', async () => {
    const olderHome = (home: string) => HOMES['version 4 (layout-version, no home.json)']?.(join(home, '.ferretry'));
    const asFive = await run({
      fy: 'case "$1" in --version) echo "fy 5.0.0" ;; *) exit 0 ;; esac',
      prepareHome: olderHome,
    });
    expect(asFive.code).toBe(1);
    expect(asFive.err).toContain(OLDER_HOME_REMEDY_BY_INSTALLER.installLine);
    expect(existsSync(join(asFive.binDir, 'fy'))).toBe(false);
    const asFour = await run({
      fy: 'case "$1" in --version) echo "fy 4.297.4" ;; *) exit 0 ;; esac',
      prepareHome: olderHome,
    });
    expect(asFour.code).toBe(0);
    expect(existsSync(join(asFour.binDir, 'fy'))).toBe(true);
    // Turned round: an archive whose fy gives NO answer to --version (cannot run, says nothing) does not skip the look.
    const noAnswer = await run({
      fy: 'case "$1" in --version) exit 0 ;; *) exit 0 ;; esac',
      prepareHome: olderHome,
    });
    expect(noAnswer.code).toBe(1);
    expect(noAnswer.err).toContain(OLDER_HOME_REMEDY_BY_INSTALLER.installLine);
    expect(existsSync(join(noAnswer.binDir, 'fy'))).toBe(false);
    // ...but a machine WITHOUT an older home is never stopped by it.
    const noAnswerClean = await run({ fy: 'case "$1" in --version) exit 0 ;; *) exit 0 ;; esac' });
    expect(noAnswerClean.code).toBe(0);
  });
});

describe('the installer last step does not lead in a circle', () => {
  const five = { releases: [['v5.0.0', true]] as const, env: { VERSION: 'v5.0.0' } };
  const v4 = HOMES['version 4 (layout-version, no home.json)'];
  const fourFyInBin = (home: string) => {
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    writeExecutable(join(home, '.local', 'bin', 'fy'), 'echo "fy 4.297.4"');
  };

  test('it says "run this install line again" (Ferretry 5 is not in place yet, so fy is still 4), and no other last step', async () => {
    const result = await run({
      ...five,
      prepareHome: home => {
        fourFyInBin(home);
        v4?.(join(home, '.ferretry'));
      },
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('then run this install line again, and Ferretry starts empty.');
    expect(result.err).not.toContain('then `fy daemon install`');
    expect(
      OLDER_HOME_REMEDY_BY_INSTALLER.installLine.replace('run this install line again', '`fy daemon install`'),
    ).toBe(OLDER_HOME_REMEDY);
  });

  test('WALKED: refused; the folder moved aside; the SAME line again with the 4 fy still in BIN_DIR installs 5 and starts it', async () => {
    const refused = await run({
      ...five,
      prepareHome: home => {
        fourFyInBin(home);
        v4?.(join(home, '.ferretry'));
      },
    });
    expect(refused.code).toBe(1);
    expect(readFileSync(join(refused.binDir, 'fy'), 'utf8')).toContain('fy 4.297.4');
    // The person's step: move ~/.ferretry aside (here: it is simply not there), then the same line.
    const again = await run({ ...five, prepareHome: fourFyInBin });
    expect(again.code).toBe(0);
    expect(again.err).not.toContain('Nothing of Ferretry was installed or changed.');
    expect(readFileSync(join(again.binDir, 'fy'), 'utf8')).not.toContain('fy 4.297.4');
    expect(again.calls[0]?.startsWith('daemon install |')).toBe(true);
  });
});

describe('the cask block says the Homebrew last step', () => {
  const yaml = readFileSync(join(import.meta.dir, '..', '..', '..', '.goreleaser.yaml'), 'utf8');
  const raised =
    /raise "#\{home\} is not empty and has no home\.json, so Ferretry will not use or change it\. (.*?) Nothing of Ferretry was installed or changed\."/u.exec(
      yaml,
    )?.[1];

  test('its sentence is the Homebrew one of the kernel, word for word, and does not offer FY_HOME (Homebrew never sees it)', () => {
    expect(raised).toBe(OLDER_HOME_REMEDY_BY_INSTALLER.homebrew);
    expect(raised).not.toContain('FY_HOME');
  });
});

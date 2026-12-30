/**
 * The harness of the installer's tests: `scripts/release/install.sh`, run for real against a fake release directory (file:// URLs) and stub
 * programs. PATH is a private directory that holds only the tools the script needs plus whatever stubs a case adds. Shared by
 * install.test.ts and install-extras.test.ts (split so that neither file is over the 30 s a test file may take).
 */
import { expect } from 'bun:test';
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

export const SCRIPT = join(import.meta.dir, '..', 'install.sh');
export const BASH = Bun.which('bash') ?? '/bin/bash';
/** Debian's /bin/sh. The documented one-liner is `curl … | sh`, so this is the interpreter that matters. */
export const DASH = Bun.which('dash') ?? '/bin/sh';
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
  'cp',
  'mv',
  'readlink',
];

const dirs: string[] = [];
/** Each test file calls this after every test (a hook registered here would belong to only one of the files that import it). */
export const cleanup = (): void => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
};

export const sandbox = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'install-sh-'));
  dirs.push(dir);
  return dir;
};

export const writeExecutable = (path: string, body: string): void => {
  // A stub replaces a linked real tool; it must never write THROUGH the link into the real binary.
  rmSync(path, { force: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};

/** What a case sets up. Everything defaults to a healthy Linux x86_64 machine with tmux, git and the release. */
export interface Case {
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
  /**
   * What happens to the served release while it is downloaded: a shell line run BEFORE each download, with $N the number of the download (1, 2, ...) and
   * $FILE the path it is of. A failing line is a line that broke.
   */
  readonly duringDownload?: string;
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

export interface Outcome {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  /** One line per `fy` call: its arguments, then the env it was given. */
  readonly calls: readonly string[];
  readonly binDir: string;
  readonly downloads: string;
  readonly home: string;
  /** The files that were downloaded, in order; only a case with `duringDownload` counts them. */
  readonly downloaded: readonly string[];
}

/**
 * An UPDATE: Ferretry is already in BIN_DIR (an older one), so the installer asks for tmux as it always did. A FIRST install (plain
 * `run`) asks only for curl and only names a missing tmux.
 */
export const runUpdate = async (spec: Case = {}): Promise<Outcome> => await run({ already: 'older', ...spec });

/** Whether the run left the older `fy` it found in BIN_DIR untouched (nothing was copied over it). */
export const fyLeftAlone = (result: Outcome): boolean => {
  try {
    return readFileSync(join(result.binDir, 'fy'), 'utf8').includes('exit 9');
  } catch {
    return false;
  }
};

export const run = async (spec: Case = {}): Promise<Outcome> => {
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

  const downloaded = join(root, 'downloaded.log');
  if (spec.duringDownload !== undefined)
    writeExecutable(
      join(tools, 'curl'),
      [
        `PATH='${process.env.PATH ?? '/usr/bin:/bin'}'`,
        'for each in "$@"; do case "$each" in file://*) FILE="${each#file://}" ;; esac; done',
        `echo "\${FILE##*/}" >>"${downloaded}"`,
        `N="$(wc -l <"${downloaded}")"; N="$((N))"`,
        `{ ${spec.duringDownload}\n} || exit 28`,
        `exec ${Bun.which('curl') ?? 'curl'} "$@"`,
      ].join('\n'),
    );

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
      FY_INSTALL_RETRY_SECONDS: '0',
      // The older cases do not ask about git, Chrome or a sign-in window: a case that does sets this to 1 (and a stub shell).
      FY_INSTALL_EXTRAS: '0',
      FY_INSTALL_FONTS_ROOT: fontsRoot,
      // The computer the test runs on may have Nix (a test server does): the cases meet a computer without it unless they say otherwise.
      FY_INSTALL_NIX_STORE: join(root, 'no-nix-store'),
      // Nor its systemd and its accounts: what loginctl does not say is not known, unless a case puts the folders there.
      FY_INSTALL_SYSTEMD_ROOT: join(root, 'no-systemd'),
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
  const lines = (file: string): readonly string[] =>
    existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  return { code, out, err, calls: lines(log), binDir, downloads, home, downloaded: lines(downloaded) };
};

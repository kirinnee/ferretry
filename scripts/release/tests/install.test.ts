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
  'sha256sum',
  'shasum',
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
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};

/** What a case sets up. Everything defaults to a healthy Linux x86_64 machine with tmux, git and the release. */
interface Case {
  readonly os?: 'Linux' | 'Darwin';
  readonly arch?: 'x86_64' | 'arm64';
  /** Stub programs on PATH, by name; tmux and git are present unless set to `null`. */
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
}

const run = async (spec: Case = {}): Promise<Outcome> => {
  const root = sandbox();
  const tools = join(root, 'tools');
  const log = join(root, 'calls.log');
  mkdirSync(tools, { recursive: true });
  writeFileSync(log, '');
  for (const name of REAL_TOOLS) {
    const real = Bun.which(name);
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
  writeExecutable(
    join(contents, 'fy'),
    spec.fy ?? 'echo "$* | FY_DAEMON_BIN=${FY_DAEMON_BIN:-} | PATH=${PATH%%:*}" >>"$LOG"; exit 0',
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
  const command = spec.stdoutIsTerminal
    ? // `script` gives the child a pseudo-terminal for stdout; used only by the case that needs one.
      [Bun.which('script') ?? 'script', '-qec', `${shell} ${SCRIPT}`, '/dev/null']
    : spec.pipe
      ? [shell]
      : [shell, SCRIPT];
  const piped = spec.pipe ? readFileSync(SCRIPT, 'utf8').slice(0, spec.pipe.cutAt) : '';
  const env = Object.fromEntries(Object.entries(spec.env ?? {}).map(([k, v]) => [k, v.replaceAll('__TOOLS__', tools)]));
  const binDir = env.BIN_DIR ?? join(root, 'home', '.local', 'bin');
  const proc = Bun.spawn(command, {
    cwd: root,
    stdin: spec.pipe ? new Blob([piped]) : 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PATH: tools,
      HOME: join(root, 'home'),
      USER: 'tester',
      SHELL: spec.stdoutIsTerminal ? shell : '/bin/zsh',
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
  return { code, out, err, calls, binDir, downloads };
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
    expect(result.calls).toEqual(['daemon install']);
  });

  test('the service installer cannot read the rest of a piped script from stdin', async () => {
    const result = await run({ fy: 'cat >/dev/null; echo "$*" >>"$LOG"' });
    expect(result.code).toBe(0);
    expect(result.calls).toEqual(['daemon install', 'pair --no-wait']);
  });
});

describe('install.sh preflight', () => {
  test('stops before downloading when tmux is missing, naming the apt line', async () => {
    const result = await run({ stubs: { tmux: null, 'apt-get': 'exit 0' } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('tmux is missing');
    expect(result.err).toContain('sudo apt install tmux');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(false);
    expect(result.calls).toEqual([]);
  });

  test('names the dnf line on a Fedora-like host', async () => {
    const result = await run({ stubs: { tmux: null, dnf: 'exit 0' } });
    expect(result.err).toContain('sudo dnf install tmux');
  });

  test('names brew on a Mac, and where to get brew when it is absent', async () => {
    const withBrew = await run({ os: 'Darwin', arch: 'arm64', stubs: { tmux: null, brew: 'exit 0' } });
    expect(withBrew.err).toContain('brew install tmux');
    const noBrew = await run({ os: 'Darwin', arch: 'arm64', stubs: { tmux: null } });
    expect(noBrew.err).toContain('https://brew.sh');
  });

  test('reports every missing tool at once so one re-run is enough', async () => {
    const result = await run({ stubs: { tmux: null, git: null, 'apt-get': 'exit 0' } });
    expect(result.err).toContain('tmux is missing');
    expect(result.err).toContain('git is missing');
    expect(result.err).toContain('sudo apt install git');
  });

  test('a Mac whose git is the command-line-tools stub is told to run xcode-select, without running git', async () => {
    const result = await run({
      os: 'Darwin',
      arch: 'arm64',
      stubs: { git: 'echo "git was run" >>"$LOG"; exit 1', 'xcode-select': 'exit 2', brew: 'exit 0' },
      env: { FY_INSTALL_MAC_GIT_SHIM: '__TOOLS__/git' },
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('git is missing');
    expect(result.err).toContain('xcode-select --install');
    expect(result.calls).toEqual([]);
  });

  test('a Mac with the command line tools installed passes the git check', async () => {
    const result = await run({
      os: 'Darwin',
      arch: 'arm64',
      stubs: { 'xcode-select': 'exit 0' },
      env: { FY_INSTALL_MAC_GIT_SHIM: '__TOOLS__/git' },
    });
    expect(result.code).toBe(0);
  });

  test('FY_INSTALL_SKIP_PREFLIGHT=1 installs without tmux or git', async () => {
    const result = await run({ stubs: { tmux: null, git: null }, env: { FY_INSTALL_SKIP_PREFLIGHT: '1' } });
    expect(result.code).toBe(0);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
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

  test('ends by telling a person to pair the phone and then set up a passkey', async () => {
    const result = await run();
    expect(result.out).toContain('pair your phone, then set up a passkey');
    expect(result.out).not.toMatch(/no passkey/i);
    // Said last: after the pairing call, not before it.
    expect(result.out.lastIndexOf('pair your phone, then set up a passkey')).toBeGreaterThan(
      result.out.indexOf('pairing your phone'),
    );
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

/**
 * `scripts/release/install.sh`, run for real against a fake release directory (file:// URLs) and stub
 * programs. PATH is a private directory that holds only the tools the script needs plus whatever stubs a case
 * adds, so "tmux is not installed" is a fact of the case and not of the machine running it.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StandaloneTransaction } from '../../../packages/cli/src/adapters/update/standalone-transaction.ts';
import {
  type HomeEntry,
  type HomeProbe,
  OLDER_HOME_REMEDY,
  OLDER_HOME_REMEDY_BY_INSTALLER,
  decideHome,
  scanHomeEntries,
} from '../../../packages/core/kernel/contract/home.ts';
import {
  BASH,
  cleanup,
  DASH,
  fyLeftAlone,
  type Outcome,
  run,
  runUpdate,
  SCRIPT,
  sandbox,
  writeExecutable,
} from './install-harness.ts';

afterEach(cleanup);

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

  // fy pair gets the keyboard at a terminal so it can ask how to connect; the stub reads what it was given as stdin. The first answer line goes to the PATH question ("Add it to ~/.rc now?"), the second is the pair's.
  // `read` is a shell builtin: the stub's PATH holds no `cat`.
  const PAIR_STDIN = 'IFS= read -r line; echo "$* stdin=$line" >>"$LOG"; exit 0';
  const pairCall = (calls: readonly string[]): string | undefined => calls.find(call => call.startsWith('pair'));

  test('at a terminal fy pair is handed the keyboard (the terminal file), so it can ask, and the end says one line', async () => {
    if (!Bun.which('script')) return;
    const result = await run({
      stdoutIsTerminal: true,
      answers: 'n\n2\n',
      env: { FY_INSTALL_SKIP_PREFLIGHT: '1' },
      fy: PAIR_STDIN,
    });
    expect(pairCall(result.calls)).toBe('pair stdin=2');
    expect(result.out).toContain('✅ Next: go on in the browser.');
    expect(result.out).not.toContain('Open the link above');
    expect(result.out).not.toContain('pairing a browser');
  });

  test('FY_INSTALL_YES=1 nobody answers: fy pair --link, with no keyboard', async () => {
    if (!Bun.which('script')) return;
    const result = await run({
      stdoutIsTerminal: true,
      answers: 'n\n2\n',
      env: { FY_INSTALL_SKIP_PREFLIGHT: '1', FY_INSTALL_YES: '1' },
      fy: PAIR_STDIN,
    });
    expect(pairCall(result.calls)).toBe('pair --link stdin=');
  });

  test('a terminal with no terminal file to open: fy pair as before, no keyboard', async () => {
    if (!Bun.which('script')) return;
    const result = await run({ stdoutIsTerminal: true, env: { FY_INSTALL_SKIP_PREFLIGHT: '1' }, fy: PAIR_STDIN });
    expect(pairCall(result.calls)).toBe('pair stdin=');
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
    // fy pair has said what happened and the command for a new one; the installer adds ONE line, no second command.
    expect(result.out).toContain('ℹ️  Ferretry itself is installed and running.');
    expect(result.out).not.toContain('nothing new was paired');
    expect(result.out).not.toContain('For a new link');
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
    const result = await runUpdate({ stubs: { tmux: null, 'apt-get': 'exit 0', sudo: 'exit 0', id: 'echo 1000' } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('tmux is missing');
    expect(result.err).toContain('sudo apt install tmux');
    expect(fyLeftAlone(result)).toBe(true);
    expect(result.calls).toEqual([]);
  });

  test('names the dnf line on a Fedora-like host', async () => {
    const result = await runUpdate({ stubs: { tmux: null, dnf: 'exit 0', sudo: 'exit 0', id: 'echo 1000' } });
    expect(result.err).toContain('sudo dnf install tmux');
  });

  test('names brew on a Mac, and where to get brew when it is absent', async () => {
    const withBrew = await runUpdate({ os: 'Darwin', arch: 'arm64', stubs: { tmux: null, brew: 'exit 0' } });
    expect(withBrew.err).toContain('brew install tmux');
    const noBrew = await runUpdate({ os: 'Darwin', arch: 'arm64', stubs: { tmux: null } });
    expect(noBrew.err).toContain('https://brew.sh');
  });

  test('reports every missing tool at once so one re-run is enough', async () => {
    const result = await runUpdate({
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
    const result = await runUpdate({ stubs: { git: null, 'apt-get': 'exit 0' }, env: { FY_INSTALL_YES: '1' } });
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
    const result = await runUpdate({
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
    const result = await runUpdate({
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
    const result = await runUpdate({ os: 'Darwin', arch: 'arm64', stubs: { git: null, 'xcode-select': 'exit 2' } });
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
    const result = await runUpdate({ stubs: { tmux: null, git: null }, env: { FY_INSTALL_SKIP_PREFLIGHT: '1' } });
    expect(result.code).toBe(0);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
    expect(result.out).toContain('git is optional');
  });

  test('the words about FY_INSTALL_SKIP_PREFLIGHT say what it does, not "only the programs"', async () => {
    const result = await runUpdate({ stubs: { tmux: null, 'apt-get': 'exit 0', sudo: 'exit 0', id: 'echo 1000' } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('FY_INSTALL_SKIP_PREFLIGHT=1');
    expect(result.err).toContain('go on without this check');
    expect(result.err).not.toContain('install only the programs');
  });
});

describe('run by an updater that deletes the programs from before when all ended well', () => {
  const COPY = '.ferretry-before-20260102-030405';
  /** What such an updater has made when it runs the installer: the copy of the data, and beside it the programs that are installed. */
  const beside =
    (made: { readonly data?: boolean; readonly fyd?: string } = {}) =>
    (home: string): void => {
      mkdirSync(join(home, `${COPY}.programs`), { recursive: true });
      mkdirSync(join(home, COPY));
      if (made.data !== false) writeFileSync(join(home, COPY, 'home.json'), '{}');
      for (const name of ['fy', 'fyd'])
        writeFileSync(
          join(home, `${COPY}.programs`, name),
          (name === 'fyd' ? made.fyd : undefined) ?? readFileSync(join(home, '.local/bin', name), 'utf8'),
        );
    };
  const update = async (over: Parameters<typeof run>[0] = {}) => {
    const result = await run({
      releases: [['v5-preview', true]],
      already: 'older',
      prepareHome: beside(),
      ...over,
      env: { CHANNEL: 'preview', ...over.env },
    });
    expect(result.code).toBe(0);
    return { ...result, kept: join(result.home, `${COPY}.programs.kept`) };
  };

  test('they get a second name before anything is replaced', async () => {
    const { kept, binDir } = await update();
    expect(readFileSync(join(kept, 'fyd'), 'utf8')).toContain('exit 9');
    expect(readFileSync(join(kept, 'fy'), 'utf8')).toContain('exit 9');
    expect(readFileSync(join(binDir, 'fyd'), 'utf8')).not.toContain('exit 9');
  });

  test('nothing is kept: the updater keeps them itself, there is no copy of the data, or they are not the ones replaced now', async () => {
    for (const over of [
      { env: { FY_UPDATE_KEEPS_PROGRAMS: '1' } },
      { prepareHome: beside({ data: false }) },
      { prepareHome: beside({ fyd: 'another build' }) },
      { already: 'same' as const },
    ])
      expect(existsSync((await update(over)).kept)).toBe(false);
  });

  test('a disk that knows no second name gets a real copy; one that cannot copy either still gets its install', async () => {
    const cp = Bun.which('cp') ?? '/bin/cp';
    const { kept } = await update({ stubs: { cp: `[ "$1" != -al ] || exit 1; exec '${cp}' "$@"` } });
    expect(readFileSync(join(kept, 'fyd'), 'utf8')).toContain('exit 9');
    const none = await update({ stubs: { cp: 'exit 1' } });
    expect([existsSync(none.kept), existsSync(`${none.kept}.part`)]).toEqual([false, false]);
    expect(readFileSync(join(none.binDir, 'fyd'), 'utf8')).not.toContain('exit 9');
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

  test('once the page of the preview holds a release, that is what the words say', async () => {
    const result = await run({
      env: { CHANNEL: 'preview' },
      releases: [['v5-preview', true]],
      previewTxt: `commit=${'ab12'.repeat(10)}\nversion=5.0.1\nrelease=v5.0.1\n`,
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain(`installed the release v5.0.1 at commit ${'ab12'.repeat(10)}`);
    expect(result.out).not.toContain('installed the 5.0 test build');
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

describe('install.sh while a new version is being put up', () => {
  const STILL = '❌ The new version is still being put up. Try again in a few minutes; nothing was changed.';
  const FIRST = ['fy_linux_amd64.tar.gz', 'checksums.txt'];
  /** The sums of another version stand at the address until download $1; the right ones are kept beside them. */
  const oldSumsUntil = (download: number): string =>
    [
      'SUMS="${FILE%/*}/checksums.txt"',
      '[ -f "$SUMS.right" ] || { cp "$SUMS" "$SUMS.right"; sed "s/^[0-9a-f]*/$(printf "%064d" 0)/" "$SUMS.right" >"$SUMS"; }',
      `[ "$N" -lt ${String(download)} ] || cp "$SUMS.right" "$SUMS"`,
    ].join('\n');

  test('wrong once, then right: everything is downloaded again and installed once', async () => {
    const result = await runUpdate({ env: { VERSION: 'v5.0.0-rc.1' }, duringDownload: oldSumsUntil(3) });
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    expect(result.downloaded).toEqual([...FIRST, ...FIRST]);
    expect(result.out).toContain('Downloading everything again in 0 seconds (2 of 3)');
    expect(result.out.match(/checksum verified/gu)).toHaveLength(1);
    expect(fyLeftAlone(result)).toBe(false);
  });

  test('wrong three times: it says so, copies nothing, and the version that is there stays', async () => {
    const result = await runUpdate({ env: { VERSION: 'v5.0.0-rc.1' }, duringDownload: oldSumsUntil(99) });
    expect(result.code).toBe(1);
    expect(result.err.trim()).toBe(STILL);
    expect(result.downloaded).toEqual([...FIRST, ...FIRST, ...FIRST]);
    expect(result.calls).toEqual([]);
    expect(fyLeftAlone(result)).toBe(true);
  });

  test('the sums change between the two downloads: both come anew, never one alone', async () => {
    // The archive that came first was the old one: the new one stands there from the second download on, with its sums.
    const result = await runUpdate({
      env: { VERSION: 'v5.0.0-rc.1' },
      duringDownload: [
        'A="${FILE%/*}/fy_linux_amd64.tar.gz"',
        '[ "$N" != 1 ] || { cp "$A" "$A.new"; echo old >"$A"; }',
        '[ "$N" != 2 ] || cp "$A.new" "$A"',
      ].join('\n'),
    });
    expect(result.code).toBe(0);
    expect(result.downloaded).toEqual([...FIRST, ...FIRST]);
    expect(fyLeftAlone(result)).toBe(false);
  });

  test('a preview.txt of another version is wrong too: all three come anew, then the commit is named', async () => {
    const result = await run({
      env: { CHANNEL: 'preview' },
      releases: [['v5-preview', true]],
      duringDownload: [
        'P="${FILE%/*}/preview.txt"',
        '[ "$N" != 1 ] || { cp "$P" "$P.new"; echo commit=old >"$P"; }',
        '[ "$N" != 4 ] || cp "$P.new" "$P"',
      ].join('\n'),
    });
    expect(result.code).toBe(0);
    expect(result.downloaded).toEqual([...FIRST, 'preview.txt', ...FIRST, 'preview.txt']);
    expect(result.out).toContain(`at commit ${'ab12'.repeat(10)}`);
  });

  test('a file of the preview is taken away for a moment: it tries again; of a named version it is only not there', async () => {
    const away = '[ "$N" != 2 ] || exit 22';
    const preview = await run({ env: { CHANNEL: 'preview' }, releases: [['v5-preview', true]], duringDownload: away });
    expect(preview.code).toBe(0);
    expect(preview.downloaded).toEqual([...FIRST, ...FIRST, 'preview.txt']);
    const named = await runUpdate({ env: { VERSION: 'v5.0.0-rc.1' }, duringDownload: away });
    expect(named.code).toBe(1);
    expect(named.err).toMatch(/❌ checksums\.txt is not at \S+\/v5\.0\.0-rc\.1; nothing was changed\./u);
    expect(named.downloaded).toEqual(FIRST);
    expect(fyLeftAlone(named)).toBe(true);
  });

  test('the line breaks in the middle: that is what it says, and it does not try on', async () => {
    const result = await runUpdate({ env: { VERSION: 'v5.0.0-rc.1' }, duringDownload: '[ "$N" != 2 ]' });
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      '❌ checksums.txt could not be downloaded; nothing was changed. Look at your connection, then run this again.',
    );
    expect(result.err).not.toContain('being put up');
    expect(result.downloaded).toEqual(FIRST);
    expect(fyLeftAlone(result)).toBe(true);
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
    const result = await run({ stubs: { loginctl: 'echo Linger=no', id: TESTER_ID } });
    expect(result.out).toContain('loginctl enable-linger "tester"');
    expect(result.out).not.toContain('[Y/n]');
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

describe('install.sh offers to keep Ferretry running after a logout', () => {
  const ASKED = 'Keep Ferretry running after you log out? [Y/n]';
  const HINT = '     loginctl enable-linger "tester"';
  /** Where the call without a password was refused: the last lines name the call with sudo. */
  const SUDO_HINT = '     sudo loginctl enable-linger "tester"';
  const ON = '✅ Ferretry keeps running after you log out';
  const FREE = 'loginctl --no-ask-password enable-linger tester';
  /** Off until it is turned on; what it holds is a file, as systemd keeps it. */
  const turns = (refuses: string): string =>
    `echo "loginctl $*" >>"$LOG"; case "$*" in ${refuses}*enable-linger*) : >"$HOME/lingers" ;; *) [ -e "$HOME/lingers" ] && echo Linger=yes || echo Linger=no ;; esac`;
  /** As Ubuntu 24.04 does it: the own account needs no password. A stricter system refuses without one. */
  const stubs = { loginctl: turns(''), sudo: SUDO, id: TESTER_ID };
  const strict = { ...stubs, loginctl: turns('--no-ask-password*) exit 1 ;; ') };
  const env = { BIN_DIR: '__TOOLS__' };
  const turnedOn = (result: Outcome): readonly string[] => result.calls.filter(call => call.includes('enable-linger'));

  test('yes: the command is shown, asked about, run without sudo BEFORE anything is copied, looked at again, and no hint is left', async () => {
    const result = await run({ stubs, env, answers: 'y\n' });
    expect(result.code).toBe(0);
    const shown = result.out.indexOf('$ loginctl enable-linger "tester"');
    expect(shown).toBeGreaterThan(-1);
    expect(result.out).toContain('until:  loginctl disable-linger "tester"');
    expect(result.out.indexOf(ASKED)).toBeGreaterThan(shown);
    expect(result.out.indexOf('📦 installing to')).toBeGreaterThan(result.out.indexOf(ON));
    expect(turnedOn(result)).toEqual([FREE]);
    expect(result.out).not.toContain('sudo');
    const service = result.calls.findIndex(call => call.startsWith('daemon install'));
    expect(service).toBeGreaterThan(result.calls.indexOf(FREE));
    expect(result.out).toContain(ON);
    expect(result.out).not.toContain(HINT);
  });

  test('a system that wants a password: refused without, then the same with sudo, said first', async () => {
    const result = await run({ stubs: strict, env, answers: 'y\n' });
    expect(turnedOn(result)).toEqual([FREE, 'sudo loginctl enable-linger tester', 'loginctl enable-linger tester']);
    expect(result.out.indexOf('$ sudo loginctl enable-linger "tester"')).toBeGreaterThan(result.out.indexOf(ASKED));
    expect(result.out).toContain(ON);
  });

  test('a computer without sudo: asked all the same, for most need none', async () => {
    const free = await run({ stubs: { ...stubs, sudo: null }, env, answers: 'y\n' });
    expect(free.out).toContain(ON);
    const refused = await run({ stubs: { ...strict, sudo: null }, env, answers: 'y\n' });
    expect(refused.code).toBe(0);
    expect(refused.out).toContain('That did not turn it on.');
    expect(refused.out).toContain(HINT);
  });

  /** A shell made by `sudo -u <person>`: loginctl does not know the account and nothing names its folder, but systemd keeps the setting. */
  const noSession = (home: string): void =>
    void mkdirSync(join(home, 'sys', 'run', 'systemd', 'system'), { recursive: true });
  const noSessionEnv = { ...env, FY_INSTALL_SYSTEMD_ROOT: '__TOOLS__/../home/sys' };
  const UNKNOWN =
    'echo "loginctl $*" >>"$LOG"; case "$*" in *enable-linger*) mkdir -p "$HOME/sys/var/lib/systemd/linger" "$HOME/sys/run/user/1000/systemd"; : >"$HOME/sys/var/lib/systemd/linger/tester" ;; *) echo "not logged in" >&2; exit 1 ;; esac';
  const shell = { stubs: { ...stubs, loginctl: UNKNOWN }, prepareHome: noSession };

  test('a shell that is no login of its own: asked by what systemd keeps, and a yes gives the service its folder', async () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell line
    const fy = 'echo "$* | XDG=${XDG_RUNTIME_DIR:-none}" >>"$LOG"; exit 0';
    const result = await run({ ...shell, env: noSessionEnv, fy, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.out).toContain(ASKED);
    expect(result.out).toContain(ON);
    expect(result.calls.find(call => call.startsWith('daemon install'))).toMatch(/XDG=\S+\/run\/user\/1000$/u);
    expect(result.out).toMatch(/run: {2}export XDG_RUNTIME_DIR="\S+\/run\/user\/1000"/u);
  });

  test('the same shell after a no: the red says the two lines that help, and only there', async () => {
    const fy = 'echo "$*" >>"$LOG"; case "$*" in daemon*) exit 1 ;; esac';
    const result = await run({ ...shell, env: noSessionEnv, fy, answers: 'n\n' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('     loginctl enable-linger "tester"');
    expect(result.err).toContain('     export XDG_RUNTIME_DIR="/run/user/1000"');
    const login = { ...noSessionEnv, XDG_RUNTIME_DIR: '/run/user/1000' };
    const other = await run({ ...shell, env: login, fy, answers: 'n\n' });
    expect(other.code).toBe(1);
    expect(other.err).not.toContain('XDG_RUNTIME_DIR');
  });

  test('no, and a terminal that closed: nothing is run, the service is installed, and the line stands at the end', async () => {
    for (const answers of ['n\n', '']) {
      const result = await run({ stubs, env, answers });
      expect(result.code).toBe(0);
      expect(result.out).toContain(ASKED);
      expect(turnedOn(result)).toEqual([]);
      expect(result.calls.some(call => call.startsWith('daemon install'))).toBe(true);
      expect(result.out).toContain(HINT);
      expect(result.out).not.toContain(ON);
    }
  });

  test('nobody to say yes (no terminal, FY_INSTALL_YES=1, an update): no question, only the line', async () => {
    const answers = 'y\n';
    const nobody: readonly Parameters<typeof run>[0][] = [
      { stubs, env },
      { stubs, env: { ...env, FY_INSTALL_YES: '1' }, answers },
      { stubs, env: { ...env, FY_UPDATE_KEEPS_PROGRAMS: '1' }, answers },
    ];
    for (const spec of nobody) {
      const result = await run(spec);
      expect(result.code).toBe(0);
      expect(result.out).not.toContain('Keep Ferretry running');
      expect(turnedOn(result)).toEqual([]);
      expect(result.out).toContain(HINT);
    }
  });

  test('a sudo that refuses, and one that says yes while nothing changed: said as not turned on, and the install goes on', async () => {
    for (const sudo of [SUDO_REFUSES, 'exit 0']) {
      const result = await run({ stubs: { ...strict, sudo }, env, answers: 'y\n' });
      expect(result.code).toBe(0);
      expect(result.out).toContain('That did not turn it on.');
      expect(result.out).not.toContain(ON);
      expect(result.out).toContain(SUDO_HINT);
      expect(result.out).not.toContain(HINT);
      expect(result.calls.some(call => call.startsWith('daemon install'))).toBe(true);
    }
  });

  test('refused without a password: the last lines name the command with sudo once, after the words that it did not turn on', async () => {
    const result = await run({ stubs: { ...strict, sudo: SUDO_REFUSES }, env, answers: 'y\n' });
    const last = result.out.slice(result.out.indexOf('That did not turn it on.'));
    expect(last.split('sudo loginctl enable-linger "tester"')).toHaveLength(2);
    expect(last).toContain(SUDO_HINT);
  });

  test('no sudo on the computer, or root: the last lines name the plain command, for sudo would be no help', async () => {
    const none = await run({ stubs: { ...strict, sudo: null }, env, answers: 'y\n' });
    expect(none.out).toContain(HINT);
    expect(none.out).not.toContain('sudo');
    const id = 'case "$1" in -un) echo root ;; *) echo 0 ;; esac';
    const root = await run({ stubs: { ...strict, id }, env, answers: '\n' });
    expect(root.out).toContain('     loginctl enable-linger "root"');
    expect(root.out).not.toContain('sudo');
  });

  test('a shell that is no login of its own, the call refused: the red names the sudo command too', async () => {
    const refusing = { ...stubs, loginctl: `echo "loginctl $*" >>"$LOG"; echo "not logged in" >&2; exit 1` };
    const fy = 'echo "$*" >>"$LOG"; case "$*" in daemon*) exit 1 ;; esac';
    const result = await run({
      stubs: { ...refusing, sudo: SUDO_REFUSES },
      prepareHome: noSession,
      env: noSessionEnv,
      fy,
      answers: 'y\n',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('     sudo loginctl enable-linger "tester"');
  });

  test('Ctrl-C at the password: the install ends with nothing copied, and the programs from before are untouched', async () => {
    const sudo = 'kill -INT "$PPID"; exit 1';
    const result = await run({ stubs: { ...strict, sudo }, already: 'older', answers: 'y\n' });
    expect(result.code).toBe(130);
    expect(result.out).toContain(ASKED);
    expect(result.out).not.toContain('installing to');
    expect(fyLeftAlone(result)).toBe(true);
    expect(result.calls.some(call => call.startsWith('daemon'))).toBe(false);
  });

  test('FY_INSTALL_SERVICE=0: there is no service to keep, so nobody is asked', async () => {
    const result = await run({ stubs, env: { ...env, FY_INSTALL_SERVICE: '0' }, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('Keep Ferretry running');
    expect(turnedOn(result)).toEqual([]);
  });

  test('root never comes to sudo', async () => {
    const id = 'case "$1" in -un) echo root ;; *) echo 0 ;; esac';
    const result = await run({ stubs: { ...strict, id }, env, answers: '\n' });
    expect(turnedOn(result)).toEqual(['loginctl --no-ask-password enable-linger root']);
    expect(result.out).toContain('That did not turn it on.');
  });

  test('already on, not known, or a Mac: not a word', async () => {
    for (const loginctl of ['echo Linger=yes', 'exit 1']) {
      const result = await run({ stubs: { ...stubs, loginctl }, env, answers: 'y\n' });
      expect(result.code).toBe(0);
      expect(result.out).not.toContain('linger');
      expect(result.out).not.toContain('Keep Ferretry running');
    }
    const mac = await run({ os: 'Darwin', arch: 'arm64', stubs, env, answers: 'y\n' });
    expect(mac.out).not.toContain('Keep Ferretry running');
  });

  test('the same build again, already running: it is asked there too, and nothing is replaced', async () => {
    const result = await run({
      stubs: { ...stubs, systemctl: 'echo 4242', readlink: 'echo "$HOME/.local/bin/fyd"' },
      already: 'same',
      answers: 'n\ny\n',
    });
    expect(result.out).toContain('Nothing was changed.');
    expect(result.out).toContain(ON);
    expect(turnedOn(result)).toEqual([FREE]);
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
/** An account that is not root, with a name: `id -un` is asked for it. */
const TESTER_ID = 'case "$1" in -un) echo tester ;; *) echo 1000 ;; esac';
const ROOT_ID = 'echo 0';

describe('install.sh installs a missing tmux after one question', () => {
  const missing = { tmux: null, git: null };

  test('yes: runs apt-get update, then apt-get install, in plain view through sudo, and goes on with the install', async () => {
    const result = await runUpdate({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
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
    expect(fyLeftAlone(result)).toBe(false);
  });

  test('Enter alone is yes', async () => {
    const result = await runUpdate({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      answers: '\n',
    });
    expect(result.code).toBe(0);
    expect(result.calls).toContain('apt-get install -y tmux');
  });

  for (const answer of ['n', 'no', 'maybe', 'N']) {
    test(`"${answer}" is no: today's lines, exit 1, nothing installed`, async () => {
      const result = await runUpdate({
        stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
        answers: `${answer}\n`,
      });
      expect(result.code).toBe(1);
      // Said once, as the question's own preface; the lines to run come after it, never the same sentences again.
      expect(result.out.split('tmux is missing').length - 1 + result.err.split('tmux is missing').length - 1).toBe(1);
      expect(result.err).toContain('sudo apt install tmux');
      expect(result.err).not.toContain('is missing');
      expect(result.calls).toEqual([]);
      expect(fyLeftAlone(result)).toBe(true);
    });
  }

  test('a closed terminal (no answer at all) is no', async () => {
    const result = await runUpdate({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      answers: '',
    });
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
    const result = await runUpdate({ stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: USER_ID } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('sudo apt install tmux');
    expect(result.out).not.toContain('[Y/n]');
    const said = (text: string): number => text.split('tmux is missing').length - 1;
    expect(said(result.out) + said(result.err)).toBe(1);
    expect(result.calls).toEqual([]);
  });

  test('root runs the manager without sudo', async () => {
    const result = await runUpdate({
      stubs: { ...missing, ...manager('apt-get'), sudo: SUDO, id: ROOT_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(0);
    expect(result.calls.slice(0, 2)).toEqual(['apt-get update', 'apt-get install -y tmux']);
    expect(result.out).not.toContain('sudo');
  });

  test('a manager that fails is named, the lines are printed, exit 1 and nothing is installed', async () => {
    const result = await runUpdate({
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
    expect(fyLeftAlone(result)).toBe(true);
  });

  test('a manager that succeeds but leaves a tool missing says which', async () => {
    const result = await runUpdate({
      stubs: { ...missing, ...manager('apt-get', ['git']), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('tmux still cannot be found');
    expect(result.err).not.toContain('git is missing');
    expect(fyLeftAlone(result)).toBe(true);
  });

  test('only tmux missing: the question and the install name only tmux', async () => {
    const result = await runUpdate({
      stubs: { tmux: null, ...manager('apt-get', ['tmux']), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.out).toContain('Install tmux now? [Y/n]');
    expect(result.out).not.toContain('git and tmux');
    expect(result.calls).toContain('apt-get install -y tmux');
  });

  test('only git missing: no question, no package manager run, the install goes through', async () => {
    const result = await runUpdate({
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
      const result = await runUpdate({
        stubs: { ...missing, ...manager(name), sudo: SUDO, id: USER_ID },
        answers: 'y\n',
      });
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
    const result = await runUpdate({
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
    const result = await runUpdate({ stubs: { ...tools, tmux: null, git: null }, env, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.out).toContain('curl is missing. This installer downloads fy with it.');
    expect(result.out).toContain('Install curl and tmux now? [Y/n]');
    expect(result.calls.filter(call => call.startsWith('apt-get'))).toEqual([
      'apt-get update',
      'apt-get install -y curl tmux',
    ]);
    expect(fyLeftAlone(result)).toBe(false);
  });

  test('curl and tmux missing on a FIRST install: the one question names only curl, and tmux is only named at the end', async () => {
    const result = await run({ stubs: { ...tools, tmux: null, git: null }, env, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Install curl now? [Y/n]');
    expect(result.out).not.toContain('Install curl and tmux');
    expect(result.calls.filter(call => call.startsWith('apt-get'))).toEqual([
      'apt-get update',
      'apt-get install -y curl',
    ]);
    expect(result.out).toContain('Still missing: tmux');
    expect(result.out).toContain('The setup in the app, next, installs');
  });

  test('only curl missing: the question and the install name only curl', async () => {
    const result = await run({ stubs: tools, env, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Install curl now? [Y/n]');
    expect(result.calls).toContain('apt-get install -y curl');
  });

  test('curl and one more missing reads as two names', async () => {
    const result = await runUpdate({ stubs: { ...tools, tmux: null }, env, answers: 'y\n' });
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
    const result = await runUpdate({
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
    const result = await runUpdate({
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
    const result = await runUpdate({ ...mac, stubs: { tmux: null }, answers: 'y\n' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('https://brew.sh');
    expect(result.out).not.toContain('[Y/n]');
  });
});

describe('install.sh checks the tmux release', () => {
  const tmuxIs = (version: string): Record<string, string> => ({ tmux: `echo "tmux ${version}"` });

  test('older than 3.2 is refused before anything is downloaded or installed', async () => {
    for (const version of ['3.1c', '3.0a', '2.9']) {
      const result = await runUpdate({ stubs: tmuxIs(version) });
      expect(result.code).toBe(1);
      expect(result.err).toContain(`tmux ${version} is too old`);
      expect(fyLeftAlone(result)).toBe(true);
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
    const result = await runUpdate({
      stubs: { ...missing, ...manager('apt-get', ['tmux', 'git'], 100), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(0);
    expect(result.err).not.toContain('was not installed');
    expect(result.out).toContain('✅ tmux is present');
    expect(fyLeftAlone(result)).toBe(false);
  });

  test('only the tool still missing is named after a partial failure', async () => {
    const result = await runUpdate({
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
    const result = await runUpdate({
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
    const result = await runUpdate({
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
    const result = await runUpdate({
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
    const result = await runUpdate({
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
    expect(fyLeftAlone(result)).toBe(true);
  });

  test('the administrator line follows the package manager and the tools that are missing', async () => {
    const result = await runUpdate({
      stubs: { tmux: null, git: null, ...manager('dnf', ['tmux']), sudo: SUDO_REFUSES, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.err).toContain('dnf install -y tmux');
    expect(result.err).not.toContain('git');
  });

  test('no sudo and not root: the missing lines once, then the same sentence, never "sudo apt install"', async () => {
    const result = await runUpdate({ stubs: { ...missing, ...manager('apt-get'), id: USER_ID }, answers: 'y\n' });
    expect(result.code).toBe(1);
    expect(said(result, 'tmux is missing')).toBe(1);
    expect(result.err).toContain('This account may not install programs.');
    expect(result.err).toContain('apt-get update && apt-get install -y tmux');
    expect(result.err).not.toContain('sudo apt install');
    expect(result.calls).toEqual([]);
  });

  test('no sudo, not root and no terminal: the same single print', async () => {
    const result = await runUpdate({ stubs: { ...missing, ...manager('apt-get'), id: USER_ID } });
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

// ---- a FIRST install asks only for curl; tmux comes in the setup in the app -------------------------------

describe('install.sh on a FIRST install asks only for what it needs itself', () => {
  const noTmux = { tmux: null, git: null } as const;
  const SETUP_LINE =
    'The setup in the app, next, installs them. Without the app, ferrets need at least:  sudo apt install tmux';

  test('a missing tmux asks nothing, stops nothing, installs nothing, and the end says what to do', async () => {
    const result = await run({ stubs: { ...noTmux, ...manager('apt-get'), sudo: SUDO, id: USER_ID }, answers: 'y\n' });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('Install ');
    expect(result.out).not.toContain('tmux is present');
    expect(result.out).toContain(SETUP_LINE);
    expect(result.calls.filter(call => call.includes('apt-get') || call.startsWith('sudo'))).toEqual([]);
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test('with no terminal and no FY_INSTALL_YES it is the same: it installs and names tmux, never exit 1', async () => {
    const result = await run({ stubs: { ...noTmux, ...manager('apt-get'), sudo: SUDO, id: USER_ID } });
    expect(result.code).toBe(0);
    expect(result.out).toContain(SETUP_LINE);
  });

  test('FY_INSTALL_YES=1 still brings tmux, as it always did, and only NAMES the rest', async () => {
    const result = await run({
      stubs: { ...noTmux, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      env: { FY_INSTALL_YES: '1' },
    });
    expect(result.code).toBe(0);
    expect(result.calls).toContain('apt-get install -y tmux');
    expect(result.out).toContain('Install tmux now? yes (FY_INSTALL_YES=1)');
    // git and Chrome are named, never installed, with the harness's own FY_INSTALL_EXTRAS cleared the way an unset one is
    const unset = await run({
      stubs: { ...noTmux, ...manager('apt-get', ['tmux']), sudo: SUDO, id: USER_ID },
      env: { FY_INSTALL_YES: '1', FY_INSTALL_EXTRAS: '' },
    });
    expect(unset.calls.filter(call => call.includes('git') || call.includes('chrome'))).toEqual([]);
    expect(unset.out).toContain('Still missing: git');
    expect(unset.out).not.toContain('Also missing, and recommended');
  });

  test('a tmux that is too old does not stop it: it is said, with the release, and the install goes on', async () => {
    const result = await run({ stubs: { tmux: 'echo "tmux 3.0a"' } });
    expect(result.code).toBe(0);
    expect(result.out).toContain('tmux 3.0a is too old: fy needs tmux 3.2 or newer');
    expect(result.out).toContain('The install goes on, but no ferret can start until a newer tmux is here');
    // One line says it: a tmux that was just called too old is not also "present".
    expect(result.out).not.toContain('tmux is present');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test('the release is asked of the tmux that was FOUND: one only in ~/.nix-profile/bin, not the PATH one', async () => {
    const result = await run({
      stubs: { tmux: null },
      prepareHome: home => {
        mkdirSync(join(home, '.nix-profile', 'bin'), { recursive: true });
        writeExecutable(join(home, '.nix-profile', 'bin', 'tmux'), 'echo "tmux 3.0a"');
      },
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain('tmux 3.0a is too old');
    expect(result.out).not.toContain('tmux is missing');
    // Said once, as too old: not also "present".
    expect(result.out).not.toContain('✅ tmux is present');
  });

  test('a tmux in ~/.local/bin counts as here too, and says nothing about tmux when it is new enough', async () => {
    const result = await run({
      stubs: { tmux: null },
      prepareHome: home => {
        mkdirSync(join(home, '.local', 'bin'), { recursive: true });
        writeExecutable(join(home, '.local', 'bin', 'tmux'), 'echo "tmux 3.7"');
      },
    });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('tmux is missing');
    expect(result.out).not.toContain('is too old');
  });
});

describe('install.sh on a FIRST install ends with ONE line naming what is missing', () => {
  const LINE_SUFFIX =
    'The setup in the app, next, installs them. Without the app, ferrets need at least:  sudo apt install tmux';

  test('tmux, git and Chrome missing: one line, tmux first, with the one line to run for tmux', async () => {
    const result = await run({ stubs: { tmux: null, git: null, ...manager('apt-get'), sudo: SUDO, id: USER_ID } });
    expect(result.code).toBe(0);
    expect(result.out).toContain(`ℹ️  Still missing: tmux, git, Google Chrome. ${LINE_SUFFIX}`);
    expect(result.out).not.toContain('is optional');
    expect(result.out).not.toContain('is missing, and no ferret can start');
  });

  test('tmux there: the line names the rest and has no last sentence', async () => {
    const result = await run({ stubs: { git: null } });
    expect(result.out).toContain('ℹ️  Still missing: git, Google Chrome. The setup in the app, next, installs them.');
    expect(result.out).not.toContain('Without the app');
  });

  test('one tool missing says "it"', async () => {
    const result = await run({ stubs: { tmux: null }, env: { FY_INSTALL_SKIP_PREFLIGHT: '1' } });
    expect(result.out).toMatch(/Still missing: tmux(, [^.]*)?\. The setup in the app, next, installs (it|them)/u);
  });

  // A computer with Nix (a store folder is there): the system's manager is never named and the app is not said to install anything.
  const NIX = { FY_INSTALL_NIX_STORE: '/' };

  test('a Nix computer with apt beside it and tmux missing: the Nix line, nothing about apt or the app installing', async () => {
    const result = await run({
      stubs: { tmux: null, git: null, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      env: NIX,
    });
    expect(result.out).toContain(
      'ℹ️  Still missing: tmux, git, Google Chrome. Ferrets need at least:  nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#tmux"',
    );
    expect(result.out).not.toContain('apt');
    expect(result.out).not.toContain('The setup in the app');
  });

  test('a Nix computer with tmux there: the setup shows the line for each, and no install is promised', async () => {
    const result = await run({ stubs: { git: null, ...manager('apt-get') }, env: NIX });
    expect(result.out).toContain(
      'ℹ️  Still missing: git, Google Chrome. The setup in the app, next, shows the line for each.',
    );
    expect(result.out).not.toContain('installs');
    expect(result.out).not.toContain('apt');
  });

  test('an UPDATE on a Nix computer with tmux missing says the Nix line for tmux, never apt (the stop and the hint)', async () => {
    // No manager to install with: the stop prints the line, and on a Nix computer it is the Nix line.
    const stopped = await runUpdate({ stubs: { tmux: null }, env: NIX });
    expect(stopped.err).toContain(
      'Install tmux:  nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#tmux"',
    );
    const hint = await runUpdate({
      stubs: { tmux: null, ...manager('apt-get') },
      env: { ...NIX, FY_INSTALL_SKIP_PREFLIGHT: '1' },
    });
    expect(hint.out).toContain(
      'To get it:  nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#tmux"',
    );
    expect(hint.out).not.toContain('sudo apt install tmux');
  });

  // A computer with Nix is never installed to by apt, dnf or brew: nothing is asked, nothing runs, the stop says the Nix line.
  const APT_AND_SUDO = { ...manager('apt-get'), sudo: SUDO, id: USER_ID };

  test('Nix + apt there, tmux missing, an UPDATE: no question, no apt or sudo call, the Nix line, exit 1', async () => {
    const result = await runUpdate({ stubs: { tmux: null, ...APT_AND_SUDO }, env: NIX, answers: 'y\n' });
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      'Install tmux:  nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#tmux"',
    );
    expect(result.out + result.err).not.toContain('now?');
    expect(result.out + result.err).not.toContain('apt');
    expect(result.calls).toEqual([]);
  });

  test('Nix + apt there, tmux missing, FIRST install under FY_INSTALL_YES=1: never apt, the Nix line, exit 1', async () => {
    const result = await run({
      stubs: { tmux: null, ...APT_AND_SUDO },
      env: { ...NIX, FY_INSTALL_YES: '1' },
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      'Install tmux:  nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#tmux"',
    );
    expect(result.out + result.err).not.toContain('apt');
    expect(result.calls).toEqual([]);
  });

  test('Nix + apt there, curl missing: the Nix line for curl', async () => {
    const result = await runUpdate({ stubs: { curl: null, ...APT_AND_SUDO }, env: NIX });
    expect(result.err).toContain(
      'Install curl:  nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#curl"',
    );
    expect(result.out + result.err).not.toContain('apt');
    expect(result.calls).toEqual([]);
  });

  test('nothing of the three missing: no line at all', async () => {
    const result = await run({ stubs: { 'google-chrome': 'exit 0' } });
    expect(result.out).not.toContain('Still missing');
  });

  test('the sign-in window and fonts are never named on a first install', async () => {
    const result = await run({ stubs: { tmux: null, git: null } });
    expect(result.out).not.toContain('sign-in window');
    expect(result.out).not.toContain('Fonts are optional');
  });
});

describe('install.sh on an UPDATE asks as it always did', () => {
  const noTmux = { tmux: null, git: null } as const;

  test('a missing tmux is asked for, in the one question, and the install waits for the answer', async () => {
    const result = await runUpdate({
      stubs: { ...noTmux, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Install tmux now? [Y/n]');
    expect(result.calls).toContain('apt-get install -y tmux');
  });

  test('a "no" stops it with today\'s lines, and the older fy is left as it was', async () => {
    const result = await runUpdate({
      stubs: { ...noTmux, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      answers: 'n\n',
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('sudo apt install tmux');
    expect(fyLeftAlone(result)).toBe(true);
  });

  test('a tmux older than 3.2 stops it, as before', async () => {
    const result = await runUpdate({ stubs: { tmux: 'echo "tmux 3.0a"' } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('tmux 3.0a is too old');
  });

  test('git and Chrome are never asked for on an update (the closing lines name them)', async () => {
    const result = await runUpdate({
      stubs: { git: null, ...manager('apt-get', []), sudo: SUDO, id: USER_ID },
      answers: 'y\n',
      env: { FY_INSTALL_EXTRAS: '1' },
    });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('Install ');
  });
});

describe('install.sh driven by update.sh (FY_UPDATE_KEEPS_PROGRAMS=1) does not need tmux', () => {
  const noTmux = { tmux: null, git: null } as const;

  test('a missing tmux asks nothing, stops nothing, and the end says what to do', async () => {
    const result = await runUpdate({
      stubs: { ...noTmux, ...manager('apt-get'), sudo: SUDO, id: USER_ID },
      env: { FY_UPDATE_KEEPS_PROGRAMS: '1' },
    });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('Install tmux now?');
    expect(result.calls.filter(call => call.includes('apt-get') || call.startsWith('sudo'))).toEqual([]);
    expect(result.out).toContain('tmux is missing, and no ferret can start without it');
  });

  test('a tmux older than 3.2 does not stop it either: it is said, and the update goes on', async () => {
    const result = await runUpdate({ stubs: { tmux: 'echo "tmux 3.0a"' }, env: { FY_UPDATE_KEEPS_PROGRAMS: '1' } });
    expect(result.code).toBe(0);
    expect(result.out).toContain('tmux 3.0a is too old');
  });
});

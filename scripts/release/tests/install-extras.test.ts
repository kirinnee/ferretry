/**
 * `install.sh`'s ONE question for the packages Ferretry needs and recommends (git, Chrome, a sign-in window, fonts): the question, where
 * it comes from, the text before sudo, the update that does not ask again. The harness is shared with install.test.ts.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scriptFor } from '../../../packages/plugins/onboarding/daemon/lib/tool-recipes.ts';
import { cleanup, run, writeExecutable } from './install-harness.ts';

afterEach(cleanup);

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

  test('FY_INSTALL_EXTRAS=1 with a missing tmux on a FIRST install: one question for the recommended ones, tmux is not in it', async () => {
    const result = await run({ stubs: { ...root, tmux: null }, answers: 'y\n', env: EXTRAS });
    expect(result.out.match(/Install .* now\?/g)).toHaveLength(1);
    expect(result.out).toContain('Install git, Google Chrome, a sign-in window (Xvfb and x11vnc) now?');
    expect(result.out).not.toContain('Install tmux');
    expect(result.out).not.toContain('asks only for what is needed');
  });

  test('FY_INSTALL_YES=1 with FY_INSTALL_EXTRAS=1: it is the SAME one question, tmux first, and the line says how to be asked for only what is needed', async () => {
    const result = await run({
      stubs: { ...root, tmux: null, id: 'echo 1000', sudo: 'exit 0' },
      env: { ...EXTRAS, FY_INSTALL_YES: '1' },
    });
    expect(result.out.match(/Install .* now\?/g)).toHaveLength(1);
    expect(result.out).toContain(
      'Install tmux, git, Google Chrome, a sign-in window (Xvfb and x11vnc) now? yes (FY_INSTALL_YES=1)',
    );
    expect(result.out).toContain('FY_INSTALL_EXTRAS=0 asks only for what is needed (tmux).');
  });

  test('the recommended ones are named and never installed unless FY_INSTALL_EXTRAS=1 was given (unset reads as 0)', async () => {
    for (const extras of ['', '0']) {
      const result = await run({ stubs: { ...root }, answers: 'y\n', env: { FY_INSTALL_EXTRAS: extras } });
      expect(result.code).toBe(0);
      expect(result.out).not.toContain('Install ');
      expect(extrasLog(result.home)).toBe('');
      expect(result.out).toContain('Still missing: git, Google Chrome.');
    }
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
    expect(result.out).toContain('Still missing: git, Google Chrome.');
    expect(existsSync(join(result.binDir, 'fy'))).toBe(true);
  });

  test('no terminal and no FY_INSTALL_YES: nothing is asked or installed, the lines are only said', async () => {
    const result = await run({ stubs: { ...root }, env: EXTRAS });
    expect(result.code).toBe(0);
    expect(result.out).not.toMatch(/Install [^\n]* now\?/);
    expect(extrasLog(result.home)).toBe('');
    expect(result.out).toContain('Still missing: git, Google Chrome.');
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
    expect(result.out).toContain('Still missing: git');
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

  test('another root install of these tools runs (the text says @@busy): the line says so plainly and that nothing was changed, never "done"', async () => {
    const busy = ["echo '@@begin'", "echo '@@busy'", "echo '@@end'"].join('\n');
    const result = await run({ stubs: { ...root, 'stub-sh': busy }, answers: 'y\n', env: EXTRAS });
    expect(result.out).toContain(
      'Another install of these tools is running on this computer, so nothing was changed. Try again in a few minutes.',
    );
    // from the press to the end: no check mark for any of these tools, no "did not install" for them either, and what is still missing is
    // said again by the hints that follow (never "done")
    for (const id of ['git', 'chrome', 'x11', 'fonts']) expect(result.out).not.toContain('✅ ' + id);
    expect(result.out).not.toContain('did not install');
    expect(result.out).not.toContain('installed what was missing');
  });
});

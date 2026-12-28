import { describe, expect, test } from 'bun:test';
import { TOOL_IDS, type ToolId, type ToolManager } from '../../../contract/index.ts';
import {
  byHandOf,
  commandOf,
  managerFor,
  needsRoot,
  preludeOf,
  scriptFor,
  toolsFor,
} from '../../../daemon/lib/tool-recipes.ts';

const RUNNABLE: readonly ToolManager[] = ['apt', 'dnf', 'brew'];

describe('managerFor', () => {
  test('apt first, then dnf; Homebrew only on a Mac; Nix is a way beside them, not a manager; anything else is none', () => {
    expect(managerFor('linux', new Set(['apt-get', 'dnf']))).toBe('apt');
    expect(managerFor('linux', new Set(['dnf']))).toBe('dnf');
    expect(managerFor('linux', new Set(['apt-get', 'nix']))).toBe('apt');
    expect(managerFor('linux', new Set(['dnf', 'nix']))).toBe('dnf');
    expect(managerFor('linux', new Set())).toBe('none');
    expect(managerFor('darwin', new Set(['brew', 'nix']))).toBe('brew');
    expect(managerFor('darwin', new Set(['brew']))).toBe('brew');
    expect(managerFor('darwin', new Set(['nix']))).toBe('none');
    expect(managerFor('other', new Set(['apt-get']))).toBe('none');
  });
  test('only apt and dnf need root', () => {
    expect(['apt', 'dnf', 'brew', 'nix', 'none'].map(m => needsRoot(m as ToolManager))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe('toolsFor', () => {
  test('Xvfb, x11vnc and the fonts are Linux only; the rest, the tunnel program too, apply everywhere', () => {
    // gh has no row anywhere: Ferretry brings its own
    expect(toolsFor('linux')).toEqual(TOOL_IDS.filter(id => id !== 'gh'));
    expect(toolsFor('darwin')).toEqual(TOOL_IDS.filter(id => id !== 'x11' && id !== 'fonts' && id !== 'gh'));
  });
});

describe('the script that runs is the text the page shows', () => {
  for (const manager of RUNNABLE) {
    test(`${manager}: every shown line sits in the script verbatim, in the page's order, and it begins and ends with the markers`, () => {
      const ids = toolsFor(manager === 'brew' ? 'darwin' : 'linux');
      const script = scriptFor(manager, [...ids].reverse()) ?? '';
      // a closed output pipe (Ferretry restarted while this runs) ends nothing: the second line ignores SIGPIPE
      expect(script.startsWith("exec </dev/null\ntrap '' PIPE\necho '@@begin'\n")).toBe(true);
      expect(script.endsWith("echo '@@end'\n")).toBe(true);
      let at = 0;
      for (const id of ids) {
        const shown = commandOf(manager, id);
        if (shown === undefined) continue;
        const found = script.indexOf(shown.command, at);
        expect(found).toBeGreaterThanOrEqual(at);
        at = found + shown.command.length;
      }
      for (const line of preludeOf(manager)) expect(script).toContain(line);
    });
  }
  for (const manager of RUNNABLE) {
    test(`${manager}: the package manager's output goes nowhere, so a closed pipe cannot end an install that outlives Ferretry`, () => {
      const script = scriptFor(manager, [...toolsFor(manager === 'brew' ? 'darwin' : 'linux')]) ?? '';
      // under the root lock (apt, dnf) the children of the text do not hold the lock's handle (9); brew has no lock
      const closes = manager === 'brew' ? '' : ' 9>&-';
      expect(script).toContain(`one() { id=$1; shift; echo "@@start $id"; if "$@" >/dev/null 2>&1${closes}; then`);
      if (manager === 'apt') expect(script).toContain('$apt update >/dev/null 2>&1 9>&-');
    });
  }
  test('a request cannot add to the text: only known ids are used and the same ids give the same text', () => {
    const once = scriptFor('apt', ['tmux', 'git']);
    expect(scriptFor('apt', ['git', 'tmux', 'tmux'])).toBe(once);
    expect(scriptFor('apt', ['tmux', 'x; rm -rf /' as unknown as ToolId])).toBe(scriptFor('apt', ['tmux']));
  });
  test('Nix, no manager, and an id with no recipe give no script at all', () => {
    expect(scriptFor('nix', ['tmux'])).toBeUndefined();
    expect(scriptFor('none', ['tmux'])).toBeUndefined();
    expect(scriptFor('apt', ['cloudflared'])).toBeUndefined();
    expect(scriptFor('brew', [])).toBeUndefined();
  });
});

describe('Chrome comes only from Google’s own signed package source', () => {
  test('apt: a key file bound to that one source (signed-by), no downloaded .deb, no curl, no pipe into a shell', () => {
    const text = commandOf('apt', 'chrome')?.command ?? '';
    expect(text).toContain('signed-by=/etc/apt/keyrings/google-chrome.asc');
    expect(text).toContain('https://dl.google.com/linux/chrome/deb/ stable main');
    expect(text).toContain('apt-helper download-file https://dl.google.com/linux/linux_signing_key.pub');
    expect(text).not.toMatch(/curl|wget|dpkg -i|\| *(ba)?sh/u);
    // after a good install our own key file goes, but only when Chrome's package replaced our .list
    expect(text).toContain(
      '[ -e /etc/apt/sources.list.d/google-chrome.list ] || rm -f /etc/apt/keyrings/google-chrome.asc',
    );
  });
  test('dnf says "checked for that source", without "only": rpm keeps an accepted key for every source', () => {
    const from = commandOf('dnf', 'chrome')?.from.join(' ') ?? '';
    expect(from).toContain('checked for that source (gpgcheck=1)');
    expect(from).not.toContain('that source only');
  });

  test('dnf: gpgcheck=1 with the key of that source', () => {
    const text = commandOf('dnf', 'chrome')?.command ?? '';
    expect(text).toContain('gpgcheck=1');
    expect(text).toContain('gpgkey=https://dl.google.com/linux/linux_signing_key.pub');
    expect(text).not.toMatch(/curl|wget|rpm -i|\| *(ba)?sh/u);
  });
  test('every apt and dnf chrome row says where it comes from', () => {
    for (const manager of ['apt', 'dnf'] as const)
      expect(commandOf(manager, 'chrome')?.from.join(' ')).toContain('https://dl.google.com/linux/');
  });
});

describe('what a person runs by hand', () => {
  test('a machine with no known manager is told so, never given a guess', () => {
    expect(byHandOf('none', 'tmux')).toContain('does not know which one');
    expect(byHandOf('none', 'tmux')).not.toContain('apt');
  });
  test('Nix gets a nix profile line and nothing is run for it', () => {
    expect(byHandOf('nix', 'tmux')).toBe(
      'nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#tmux"',
    );
    expect(commandOf('nix', 'tmux')).toBeUndefined();
  });
  test('fonts: the package of each system, and by Nix the link that shows Chrome the profile’s fonts', () => {
    expect(commandOf('apt', 'fonts')?.command).toBe('one fonts $apt install -y fonts-liberation');
    expect(commandOf('dnf', 'fonts')?.command).toBe('one fonts dnf install -y liberation-fonts');
    expect(byHandOf('apt', 'fonts')).toBe('sudo apt-get install -y fonts-liberation');
    expect(byHandOf('dnf', 'fonts')).toBe('sudo dnf install -y liberation-fonts');
    expect(byHandOf('nix', 'fonts')).toBe(
      'nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#liberation_ttf" && mkdir -p ~/.local/share/fonts && ln -sfn ~/.nix-profile/share/fonts ~/.local/share/fonts/nix',
    );
  });
  test('every tool has a non-empty line on every manager', () => {
    for (const manager of ['apt', 'dnf', 'brew', 'nix', 'none'] as const)
      for (const id of TOOL_IDS) expect(byHandOf(manager, id).length).toBeGreaterThan(0);
  });
});

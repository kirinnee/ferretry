/**
 * THE ONE FIXED TABLE OF HOW A TOOL IS GOT, per package manager. Pure: no machine is touched here.
 *
 * Nothing a request, a page, a ferret or a setting says can become part of a command: a request names tool IDS, this table maps an id
 * to fixed text, and the text that runs is the very text the page shows (`commandOf` is the lines of one tool, `scriptFor` is the
 * prelude + those lines + the end marker, joined, so a test can prove the shown lines sit inside the script verbatim).
 *
 * Sources (owner decision, dominik's point T6): only the system's own package manager; Chrome only from Google's own signed
 * package source, its key bound to that source alone (apt `signed-by`, dnf `gpgcheck=1` with `gpgkey`); never a downloaded package
 * file, never `curl` into a shell. The tunnel's program is not in this table: Connections owns it and loads Cloudflare's pinned release
 * file as the person, with no root and no shell text (`TunnelProgramPort`); only a Mac's Homebrew has a line for it here. Nix and a machine with no known manager get ONE line to run by hand, never a guess.
 *
 * The scripts print marker lines: `@@begin` (sudo said yes), `@@start <id>`, `@@ok <id>` / `@@failed <id>`, `@@end`. A marker
 * says progress only: whether a tool is HERE comes from reading the machine again afterwards, never from a marker or an exit code.
 */
import { nixInstallLine } from '@ferretry/std';
import type { HostPlatform, ToolId, ToolManager, ToolNeed } from '../../contract/index.ts';
import { TOOL_IDS } from '../../contract/index.ts';

/** The programs whose presence on the daemon's search path picks the manager (looked up by name; nothing is run). */
export const MANAGER_PROGRAMS = ['apt-get', 'dnf', 'brew'] as const;

/**
 * Which SYSTEM manager gets tools on this machine: apt-get, then dnf; Homebrew counts only on a Mac. zypper, pacman and apk are not
 * supported: `none`. Nix is not a manager here: it is a WAY a press can ask for (`nix-recipes.ts`), beside the system manager.
 */
export function managerFor(platform: HostPlatform, there: ReadonlySet<string>): ToolManager {
  if (platform !== 'linux' && platform !== 'darwin') return 'none';
  if (platform === 'darwin') return there.has('brew') ? 'brew' : 'none';
  if (there.has('apt-get')) return 'apt';
  return there.has('dnf') ? 'dnf' : 'none';
}

/** Whether a manager's install needs root (so sudo, or being root already). Homebrew runs as the person. */
export const needsRoot = (manager: ToolManager): boolean => manager === 'apt' || manager === 'dnf';

interface ToolInfo {
  readonly label: string;
  readonly use: string;
  readonly need: ToolNeed;
  readonly linuxOnly?: true;
}

/** What the page says about each tool: the name, what it is for and how much it matters. */
export const TOOL_INFO: Readonly<Record<ToolId, ToolInfo>> = {
  tmux: { label: 'tmux', use: 'needed to start ferrets', need: 'required' },
  git: { label: 'git', use: 'branches and pull requests', need: 'recommended' },
  chrome: { label: 'Google Chrome', use: 'browser pages', need: 'recommended' },
  x11: {
    label: 'Sign-in window',
    use: 'websites that need a window',
    need: 'recommended',
    linuxOnly: true,
  },
  // A server often has no font at all: Chrome then draws every page empty, without a word.
  fonts: { label: 'Fonts', use: 'text in browser pages', need: 'recommended', linuxOnly: true },
  gh: { label: 'gh', use: 'GitHub from the terminal', need: 'extra' },
  jq: { label: 'jq', use: 'reading JSON', need: 'extra' },
  cloudflared: { label: 'Cloudflare tunnel', use: 'reach this computer from outside', need: 'extra' },
};

/**
 * The tools that apply on a system, in the page's order. `gh` has no row: Ferretry brings its own, so the setup never asks for it
 * (the id stays valid in the contract, so an old job file still reads).
 */
export const toolsFor = (platform: HostPlatform): readonly ToolId[] =>
  TOOL_IDS.filter(id => id !== 'gh' && (TOOL_INFO[id].linuxOnly !== true || platform === 'linux'));

/**
 * ONE ROOT RUN AT A TIME ON THE COMPUTER: a lock (flock) in a root-owned folder, asked for without waiting and held for the whole run
 * (fd 9 stays open to its end). Busy = the run says so (`@@busy`) and changes nothing.
 */
const ROOT_LOCK = [
  'install -d -m 0700 /var/lib/ferretry && chmod 0700 /var/lib/ferretry',
  'exec 9>>/var/lib/ferretry/tools.lock',
  "! command -v flock >/dev/null 2>&1 || flock -n 9 || { echo '@@busy'; echo '@@end'; exit 0; }",
];

// ─── apt (Debian, Ubuntu) ─────────────────────────────────────────────────────────────────────────────────────────

const APT_PRELUDE = [
  'exec </dev/null',
  "trap '' PIPE",
  "echo '@@begin'",
  'export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 LC_ALL=C PATH=/usr/sbin:/usr/bin:/sbin:/bin',
  ...ROOT_LOCK,
  'apt="apt-get -o DPkg::Lock::Timeout=300"',
  '$apt update >/dev/null 2>&1 9>&-',
  'one() { id=$1; shift; echo "@@start $id"; if "$@" >/dev/null 2>&1 9>&-; then echo "@@ok $id"; else echo "@@failed $id"; fi; }',
];

const APT_CHROME = [
  'chrome() {',
  '  added=',
  '  $apt install -y ca-certificates || return 1',
  '  [ -e /etc/apt/sources.list.d/google-chrome.list ] || [ -e /etc/apt/sources.list.d/google-chrome.sources ] || {',
  '    install -d -m 0755 /etc/apt/keyrings &&',
  '      /usr/lib/apt/apt-helper download-file https://dl.google.com/linux/linux_signing_key.pub /etc/apt/keyrings/google-chrome.asc &&',
  '      chmod 0644 /etc/apt/keyrings/google-chrome.asc &&',
  '      echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/google-chrome.asc] https://dl.google.com/linux/chrome/deb/ stable main" >/etc/apt/sources.list.d/google-chrome.list',
  '    added=1',
  '  }',
  // One broken foreign source makes "apt-get update" fail; Google's own source is fine, so Chrome is tried anyway.
  '  $apt update >/dev/null 2>&1',
  '  if $apt install -y google-chrome-stable; then',
  // Chrome's package replaces our .list by its own .sources and its own key: our key file is then unused.
  '    [ -e /etc/apt/sources.list.d/google-chrome.list ] || rm -f /etc/apt/keyrings/google-chrome.asc',
  '    return 0',
  '  fi',
  '  [ -z "$added" ] || rm -f /etc/apt/sources.list.d/google-chrome.list /etc/apt/keyrings/google-chrome.asc',
  '  return 1',
  '}',
  'one chrome chrome',
];

const APT_CHROME_FROM = [
  'google-chrome-stable from https://dl.google.com/linux/chrome/deb/ (Google’s own signed source)',
  'its key https://dl.google.com/linux/linux_signing_key.pub, used for that source only (signed-by)',
];

// ─── dnf (Fedora) ─────────────────────────────────────────────────────────────────────────────────────────────────

const DNF_PRELUDE = [
  'exec </dev/null',
  "trap '' PIPE",
  "echo '@@begin'",
  'export LC_ALL=C PATH=/usr/sbin:/usr/bin:/sbin:/bin',
  ...ROOT_LOCK,
  'one() { id=$1; shift; echo "@@start $id"; if "$@" >/dev/null 2>&1 9>&-; then echo "@@ok $id"; else echo "@@failed $id"; fi; }',
];

const DNF_CHROME = [
  'chrome() {',
  '  added=',
  '  [ -e /etc/yum.repos.d/google-chrome.repo ] || {',
  "    printf '%s\\n' '[google-chrome]' 'name=google-chrome' 'baseurl=https://dl.google.com/linux/chrome/rpm/stable/$basearch' enabled=1 gpgcheck=1 gpgkey=https://dl.google.com/linux/linux_signing_key.pub >/etc/yum.repos.d/google-chrome.repo",
  '    added=1',
  '  }',
  '  dnf install -y google-chrome-stable && return 0',
  '  [ -z "$added" ] || rm -f /etc/yum.repos.d/google-chrome.repo',
  '  return 1',
  '}',
  'one chrome chrome',
];

const DNF_CHROME_FROM = [
  'google-chrome-stable from https://dl.google.com/linux/chrome/rpm/stable/ (Google’s own signed source)',
  'its key https://dl.google.com/linux/linux_signing_key.pub, checked for that source (gpgcheck=1)',
];

// ─── Homebrew (macOS) ─────────────────────────────────────────────────────────────────────────────────────────────

const BREW_PRELUDE = [
  'exec </dev/null',
  "trap '' PIPE",
  "echo '@@begin'",
  'export LC_ALL=C NONINTERACTIVE=1 HOMEBREW_NO_ENV_HINTS=1 PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
  'one() { id=$1; shift; echo "@@start $id"; if "$@" >/dev/null 2>&1; then echo "@@ok $id"; else echo "@@failed $id"; fi; }',
];

const END = ["echo '@@end'"];

interface Recipe {
  /** The shell lines of this one tool, exactly as they run (and as the page shows them). */
  readonly lines: readonly string[];
  /** Where it comes from, in words a person can check. */
  readonly from: readonly string[];
}

const pkg = (id: ToolId, manager: 'apt-get' | 'dnf' | 'brew', ...names: string[]): Recipe => {
  const verb = manager === 'apt-get' ? '$apt install -y' : manager === 'dnf' ? 'dnf install -y' : 'brew install';
  return {
    lines: [`one ${id} ${verb} ${names.join(' ')}`],
    from: [`${names.join(' + ')} from this system’s own package source (${manager === 'apt-get' ? 'apt' : manager})`],
  };
};

const APT: Partial<Record<ToolId, Recipe>> = {
  tmux: pkg('tmux', 'apt-get', 'tmux'),
  git: pkg('git', 'apt-get', 'git'),
  chrome: { lines: APT_CHROME, from: APT_CHROME_FROM },
  x11: pkg('x11', 'apt-get', 'xvfb', 'x11vnc'),
  fonts: pkg('fonts', 'apt-get', 'fonts-liberation'),
  gh: pkg('gh', 'apt-get', 'gh'),
  jq: pkg('jq', 'apt-get', 'jq'),
};

const DNF: Partial<Record<ToolId, Recipe>> = {
  tmux: pkg('tmux', 'dnf', 'tmux'),
  git: pkg('git', 'dnf', 'git'),
  chrome: { lines: DNF_CHROME, from: DNF_CHROME_FROM },
  x11: pkg('x11', 'dnf', 'xorg-x11-server-Xvfb', 'x11vnc'),
  fonts: pkg('fonts', 'dnf', 'liberation-fonts'),
  gh: pkg('gh', 'dnf', 'gh'),
  jq: pkg('jq', 'dnf', 'jq'),
};

const BREW: Partial<Record<ToolId, Recipe>> = {
  tmux: pkg('tmux', 'brew', 'tmux'),
  git: pkg('git', 'brew', 'git'),
  chrome: {
    lines: ['one chrome brew install --cask google-chrome'],
    from: ['the google-chrome cask from Homebrew (it fetches Google’s own signed download)'],
  },
  gh: pkg('gh', 'brew', 'gh'),
  jq: pkg('jq', 'brew', 'jq'),
  cloudflared: pkg('cloudflared', 'brew', 'cloudflared'),
};

const TABLE: Readonly<Record<'apt' | 'dnf' | 'brew', Partial<Record<ToolId, Recipe>>>> = {
  apt: APT,
  dnf: DNF,
  brew: BREW,
};

const PRELUDE: Readonly<Record<'apt' | 'dnf' | 'brew', readonly string[]>> = {
  apt: APT_PRELUDE,
  dnf: DNF_PRELUDE,
  brew: BREW_PRELUDE,
};

/** Ferretry runs these for a tool on a manager; `undefined` when Ferretry runs nothing (Nix, no manager, no recipe). */
function recipeOf(manager: ToolManager, id: ToolId): Recipe | undefined {
  return manager === 'apt' || manager === 'dnf' || manager === 'brew' ? TABLE[manager][id] : undefined;
}

/** The shell lines of one tool on a system manager, exactly as they run; `undefined` when it has no recipe there. */
export const recipeLinesOf = (manager: ToolManager, id: ToolId): readonly string[] | undefined =>
  recipeOf(manager, id)?.lines;

/** The commands Ferretry would run for one tool, as the page shows them, and where it comes from. */
export function commandOf(
  manager: ToolManager,
  id: ToolId,
): { readonly command: string; readonly from: readonly string[] } | undefined {
  const recipe = recipeOf(manager, id);
  return recipe === undefined ? undefined : { command: recipe.lines.join('\n'), from: recipe.from };
}

/** The shell text of one press: prelude, each wanted tool's lines in the page's order, end marker. `undefined` when no tool has a recipe. */
export function scriptFor(manager: ToolManager, ids: readonly ToolId[]): string | undefined {
  if (manager !== 'apt' && manager !== 'dnf' && manager !== 'brew') return undefined;
  const wanted = TOOL_IDS.filter(id => ids.includes(id) && recipeOf(manager, id) !== undefined);
  if (wanted.length === 0) return undefined;
  const lines = [...PRELUDE[manager], ...wanted.flatMap(id => recipeOf(manager, id)?.lines ?? []), ...END];
  return `${lines.join('\n')}\n`;
}

/** The line a person runs first when they run the tools by hand (`apt` needs its lists fresh); none for the others. */
export const handFirstOf = (manager: ToolManager): string | undefined =>
  manager === 'apt' ? 'sudo apt-get update' : undefined;

/** The lines after the last tool's own lines, for the "What runs" disclosure. */
export const endOf = (manager: ToolManager): readonly string[] =>
  manager === 'apt' || manager === 'dnf' || manager === 'brew' ? END : [];

/** The prelude lines of a manager, for the "What runs" disclosure (shown once above the tools' own lines). */
export const preludeOf = (manager: ToolManager): readonly string[] =>
  manager === 'apt' || manager === 'dnf' || manager === 'brew' ? PRELUDE[manager] : [];

/**
 * The ONE line a person runs in their own terminal for a tool Ferretry does not (or cannot) get, or the second way beside the field.
 * Never a guess: a machine with no known manager is told so.
 */
export function byHandOf(manager: ToolManager, id: ToolId): string {
  const label = TOOL_INFO[id].label;
  if (manager === 'apt') {
    if (id === 'chrome')
      return 'sudo install -d -m 0755 /etc/apt/keyrings && sudo /usr/lib/apt/apt-helper download-file https://dl.google.com/linux/linux_signing_key.pub /etc/apt/keyrings/google-chrome.asc && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/google-chrome.asc] https://dl.google.com/linux/chrome/deb/ stable main" | sudo tee /etc/apt/sources.list.d/google-chrome.list && { sudo apt-get update ; sudo apt-get install -y google-chrome-stable ; }';
    if (id === 'x11') return 'sudo apt-get install -y xvfb x11vnc';
    if (id === 'fonts') return 'sudo apt-get install -y fonts-liberation';
    return `sudo apt-get install -y ${id}`;
  }
  if (manager === 'dnf') {
    if (id === 'chrome')
      return "printf '%s\\n' '[google-chrome]' 'name=google-chrome' 'baseurl=https://dl.google.com/linux/chrome/rpm/stable/$basearch' enabled=1 gpgcheck=1 gpgkey=https://dl.google.com/linux/linux_signing_key.pub | sudo tee /etc/yum.repos.d/google-chrome.repo && sudo dnf install -y google-chrome-stable";
    if (id === 'x11') return 'sudo dnf install -y xorg-x11-server-Xvfb x11vnc';
    if (id === 'fonts') return 'sudo dnf install -y liberation-fonts';
    return `sudo dnf install -y ${id}`;
  }
  if (manager === 'brew') {
    if (id === 'chrome') return 'brew install --cask google-chrome';
    if (id === 'fonts') return 'brew install --cask font-liberation';
    return `brew install ${id}`;
  }
  if (manager === 'nix') {
    if (id === 'chrome') return nixInstallLine('chromium');
    if (id === 'x11') return nixInstallLine('xvfb', 'x11vnc');
    // Chrome looks in ~/.local/share/fonts, not in the Nix profile: the link shows it the profile's fonts.
    if (id === 'fonts')
      return `${nixInstallLine('liberation_ttf')} && mkdir -p ~/.local/share/fonts && ln -sfn ~/.nix-profile/share/fonts ~/.local/share/fonts/nix`;
    return nixInstallLine(id);
  }
  return `Install ${label} with your system’s package manager. Ferretry does not know which one this system uses.`;
}

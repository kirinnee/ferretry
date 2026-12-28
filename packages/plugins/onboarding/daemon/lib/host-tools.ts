/**
 * THE HOST TOOLS READ, pure over an injected probe: what this machine has of the tools Ferretry runs on, and the one sentence
 * for each that it lacks. Nothing here touches the machine; the daemon half hands in the probe (`kernel.paths`, one `xcode-select`
 * spawn), so every system's wording is provable on one host.
 *
 * Nothing is installed and nothing is run to find a tool: a name is looked up on the daemon's search path. A tool the check could
 * not look for says `unknown`, never `missing`.
 */
import { gitAdvice, PACKAGE_MANAGER_PROGRAMS } from '@ferretry/std';
import type { HostPlatform, HostToolRow, HostToolsView } from '../../contract/index.ts';

/** `xcode-select -p`: the Command Line Tools are there, are not, or the check could not run. */
export type CommandLineTools = 'installed' | 'absent' | 'unknown';

export interface HostProbe {
  readonly platform: HostPlatform;
  /** Where a bare command name resolves on the daemon's search path, or `undefined`. Runs nothing. */
  which(name: string): Promise<string | undefined>;
  /** `cloudflared` as the tunnel finds it: the operator's `FY_CLOUDFLARED`, else the search path. `unknown` for a named path that is unusable. */
  cloudflared(): Promise<{ readonly path: string } | 'absent' | 'unusable'>;
  /** Whether a folder exists (a Mac app bundle is one). */
  isDirectory(path: string): Promise<boolean>;
  /** The owner's home folder, for `~/Applications`. */
  home(): string;
  /** macOS only: whether the Command Line Tools are installed. Asked BEFORE `git`, whose `/usr/bin/git` is a stub that opens an install dialog. */
  commandLineTools(): Promise<CommandLineTools>;
}

/** The commands Chrome or Chromium goes by on Linux, in the order a machine most likely has them. Mirrors Browsers' own search. */
const CHROME_COMMANDS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome'] as const;
/** The app bundles Chrome or Chromium goes by on macOS (also under `~/Applications`). */
const CHROME_APPS = ['Google Chrome.app', 'Chromium.app'] as const;

/** The stub a stock Mac answers for `git` until the Command Line Tools are installed. */
const MAC_GIT_STUB = '/usr/bin/git';

const here = (
  label: string,
  line: string,
  found: string | undefined,
  row: Pick<HostToolRow, 'id' | 'needed'>,
): HostToolRow => ({
  ...row,
  label,
  state: 'present',
  line,
  ...(found === undefined ? {} : { found }),
});

const lacking = (label: string, line: string, fix: string, row: Pick<HostToolRow, 'id' | 'needed'>): HostToolRow => ({
  ...row,
  label,
  state: 'missing',
  line,
  fix,
});

const unknown = (label: string, line: string, row: Pick<HostToolRow, 'id' | 'needed'>): HostToolRow => ({
  ...row,
  label,
  state: 'unknown',
  line,
});

async function firstFound(probe: HostProbe, names: readonly string[]): Promise<string | undefined> {
  for (const name of names) {
    const path = await probe.which(name);
    if (path !== undefined) return path;
  }
  return undefined;
}

async function tmuxRow(probe: HostProbe): Promise<HostToolRow> {
  const row = { id: 'tmux', needed: 'required' } as const;
  const path = await probe.which('tmux');
  if (path !== undefined) return here('tmux', 'tmux is here. Claude Code and Codex ferrets run in it.', path, row);
  const fix =
    probe.platform === 'darwin'
      ? 'Install it with `brew install tmux`.'
      : probe.platform === 'linux'
        ? 'Install it with `sudo apt install tmux` (Debian, Ubuntu) or `sudo dnf install tmux` (Fedora).'
        : 'Install tmux with your system’s package manager.';
  return lacking('tmux', 'Claude Code and Codex ferrets need tmux, and it is not on this machine.', fix, row);
}

/** Which package managers are on the search path, looked up by name (nothing is run); a lookup the kernel refuses counts as absent. */
async function managersThere(probe: HostProbe): Promise<ReadonlySet<string>> {
  const found = await Promise.all(
    PACKAGE_MANAGER_PROGRAMS.map(async program => ({
      program,
      path: await probe.which(program).catch(() => undefined),
    })),
  );
  return new Set(found.filter(entry => entry.path !== undefined).map(entry => entry.program));
}

async function gitRow(probe: HostProbe): Promise<HostToolRow> {
  const row = { id: 'git', needed: 'optional' } as const;
  const path = await probe.which('git');
  const managers = await managersThere(probe);
  const there = (program: string): boolean => managers.has(program);
  if (probe.platform === 'darwin') {
    // `/usr/bin/git` on a Mac is a stub that opens the Xcode install dialog when run: ask `xcode-select -p`, never run git.
    if (path !== undefined && path !== MAC_GIT_STUB)
      return here('git', 'git is here. Branches, worktrees and pull requests use it.', path, row);
    const tools = await probe.commandLineTools();
    if (tools === 'installed')
      return here('git', 'git is here. Branches, worktrees and pull requests use it.', path ?? MAC_GIT_STUB, row);
    if (tools === 'unknown')
      return unknown('git', 'Could not tell whether git is here. Branches, worktrees and pull requests need it.', row);
    return lacking(
      'git',
      'Branches, worktrees and pull requests need git, and this Mac has only the stub that asks to install it.',
      `${gitAdvice(there, probe.platform)} Then check again.`,
      row,
    );
  }
  if (path !== undefined) return here('git', 'git is here. Branches, worktrees and pull requests use it.', path, row);
  return lacking(
    'git',
    'Branches, worktrees and pull requests need git, and it is not on this machine.',
    gitAdvice(there, probe.platform),
    row,
  );
}

async function chromeRow(probe: HostProbe): Promise<HostToolRow> {
  const row = { id: 'chrome', needed: 'optional' } as const;
  let found: string | undefined;
  if (probe.platform === 'darwin') {
    for (const folder of ['/Applications', `${probe.home()}/Applications`]) {
      for (const app of CHROME_APPS) {
        if (found === undefined && (await probe.isDirectory(`${folder}/${app}`))) found = `${folder}/${app}`;
      }
    }
  } else {
    found = await firstFound(probe, CHROME_COMMANDS);
  }
  if (found !== undefined) return here('Chrome', 'Chrome is here. Browser pages use it.', found, row);
  const fix =
    probe.platform === 'darwin'
      ? 'Install Google Chrome from google.com/chrome, or run `brew install --cask google-chrome`. Or set FY_CHROME_BIN to a Chrome program.'
      : probe.platform === 'linux'
        ? 'Install Chrome or Chromium (for example `sudo apt install chromium`). Or set FY_CHROME_BIN to a Chrome program.'
        : 'Install Google Chrome, or set FY_CHROME_BIN to a Chrome program.';
  return lacking('Chrome', 'Browser pages need Chrome or Chromium on this machine.', fix, row);
}

/** Linux only: Browsers draws a real sign-in window on a private X server, whatever display the machine has. */
async function x11Row(probe: HostProbe): Promise<HostToolRow> {
  const row = { id: 'x11', needed: 'optional' } as const;
  const names = ['Xvfb', 'x11vnc'] as const;
  const found = await Promise.all(names.map(async name => ({ name, path: await probe.which(name) })));
  const absent = found.filter(entry => entry.path === undefined).map(entry => entry.name);
  if (absent.length === 0)
    return here('Xvfb and x11vnc', 'Xvfb and x11vnc are here. A real sign-in window works.', found[0]?.path, row);
  return lacking(
    'Xvfb and x11vnc',
    `Signing in to a site in a real window needs Xvfb and x11vnc, and ${absent.join(' and ')} ${absent.length === 1 ? 'is' : 'are'} not on this machine.`,
    'Install them with `sudo apt install xvfb x11vnc` (Debian, Ubuntu) or `sudo dnf install xorg-x11-server-Xvfb x11vnc` (Fedora).',
    row,
  );
}

async function cloudflaredRow(probe: HostProbe): Promise<HostToolRow> {
  const row = { id: 'cloudflared', needed: 'optional' } as const;
  const located = await probe.cloudflared();
  if (typeof located === 'object')
    return here('cloudflared', 'cloudflared is here. The tunnel carrier can use it.', located.path, row);
  if (located === 'unusable')
    return lacking(
      'cloudflared',
      'FY_CLOUDFLARED names a program that cannot be run, so the tunnel carrier is off. Relay works without it.',
      'Point FY_CLOUDFLARED at the cloudflared program, or unset it.',
      row,
    );
  return lacking(
    'cloudflared',
    'The tunnel carrier needs cloudflared, and it is not on this machine. Relay works without it.',
    probe.platform === 'darwin'
      ? 'Install it with `brew install cloudflared`, or leave it: nothing else changes.'
      : 'Settings, Computer tools installs it ("Cloudflare tunnel"), or leave it: nothing else changes.',
    row,
  );
}

/** Every tool that applies to this system, in the card's order. A probe that throws on one tool makes that row `unknown`. */
export async function readHostTools(probe: HostProbe): Promise<HostToolsView> {
  const guarded = async (
    id: HostToolRow['id'],
    label: string,
    needed: HostToolRow['needed'],
    read: () => Promise<HostToolRow>,
  ) => {
    try {
      return await read();
    } catch {
      return unknown(label, `Could not look for ${label} on this machine.`, { id, needed });
    }
  };
  const tools: HostToolRow[] = [
    await guarded('tmux', 'tmux', 'required', () => tmuxRow(probe)),
    await guarded('git', 'git', 'optional', () => gitRow(probe)),
    await guarded('chrome', 'Chrome', 'optional', () => chromeRow(probe)),
    ...(probe.platform === 'linux' ? [await guarded('x11', 'Xvfb and x11vnc', 'optional', () => x11Row(probe))] : []),
    await guarded('cloudflared', 'cloudflared', 'optional', () => cloudflaredRow(probe)),
  ];
  return { platform: probe.platform, tools };
}

/**
 * THE TOOLS READ: what this machine has of the tools the page offers, how each missing one is got, and whether the way Ferretry
 * runs it needs a password. Pure over an injected probe (`HostProbe`, as `readHostTools`) plus two small asks: the programs of the
 * package managers on the search path, and what `sudo` says. Nothing is installed here and nothing is run to find a tool.
 *
 * Whether a tool is present is the SAME reading as the older `GET /v1/onboarding/host-tools` makes (`readHostTools`), so the two
 * never disagree; `jq` is looked up by name in addition (`gh` has no row: Ferretry brings its own), and `fonts` is asked of the machine (`ToolsEnvironment.fonts`).
 */
import type { NixLook, ToolGet, ToolId, ToolManager, ToolRow, ToolState, ToolsView } from '../../contract/index.ts';
import type { TunnelProgramView } from '@ferretry/plugin-connections/contract';
import { type HostProbe, readHostTools } from './host-tools.ts';
import { type NixInstaller, pinFolder } from './nix-pin.ts';
import {
  fromOf,
  isPlainPath,
  NIX_CHROMIUM_MB,
  HOME_ELSEWHERE,
  NIX_BY_HAND,
  HALF_BY_HAND,
  ODD_HOME,
  NIX_PACKAGES,
  nixCarries,
  nixLinesOf,
  rootTextOf,
} from './nix-recipes.ts';
import {
  byHandOf,
  commandOf,
  endOf,
  handFirstOf,
  MANAGER_PROGRAMS,
  managerFor,
  needsRoot,
  preludeOf,
  TOOL_INFO,
  toolsFor,
} from './tool-recipes.ts';

/**
 * How the daemon would run a root-needing install: it is already `root`, `sudo -n -k true` says yes without a password (`free`),
 * sudo would ask for one (`asks`), or it could not be told (`unknown`: no sudo, or the ask failed).
 */
export type Privilege = 'root' | 'free' | 'asks' | 'unknown';

/**
 * The fixed files Ferretry starts to ask who runs it and whether sudo wants a password, and that start the install through sudo. NEVER by
 * name: the daemon's search path has `~/.local/bin` first, where any ferret may write, and a planted `sudo` would be handed the password.
 * A computer without them (NixOS keeps sudo elsewhere) gets no field and only the line.
 */
export const SUDO_FILE = '/usr/bin/sudo';
export const ID_FILE = '/usr/bin/id';

export interface ToolsEnvironment {
  readonly probe: HostProbe;
  /** Asked only when a package manager that needs root applies and something is missing. */
  privilege(): Promise<Privilege>;
  /** The name of this computer and the user an install would run as: said above the password field, when there is one. */
  who?(): Promise<{ readonly computer: string; readonly user?: string }>;
  /** What this computer says about Nix (Linux and Mac); absent where Nix has no part. Asked again at every read ("Check again"). */
  nix?(chromeMissing: boolean): Promise<
    | {
        readonly look: NixLook;
        readonly download?: { readonly path: string; readonly installer: NixInstaller };
        /** Ferretry's own home folder, to see whether our fixed text can hold its name. */
        readonly home?: string;
        /** This daemon's home is not the default folder: no Nix way. */
        readonly elsewhere?: boolean;
      }
    | undefined
  >;
  /** The tunnel's program, asked of its owner (Connections); `undefined` while that is off: then only a Mac's Homebrew row is left. */
  tunnel?(): Promise<TunnelProgramView | undefined>;
  /** Linux only: whether this machine has any font a browser could draw text with. */
  fonts(): Promise<ToolState>;
}

/** Which tools of the older host-tools reading map to the new ids. `undefined`: look the name up directly. */
const HOST_ROW: Readonly<Partial<Record<ToolId, string>>> = {
  tmux: 'tmux',
  git: 'git',
  chrome: 'chrome',
  x11: 'x11',
  cloudflared: 'cloudflared',
};

async function managersThere(probe: HostProbe): Promise<ReadonlySet<string>> {
  const found = await Promise.all(
    MANAGER_PROGRAMS.map(async program => ({ program, path: await probe.which(program).catch(() => undefined) })),
  );
  return new Set(found.filter(entry => entry.path !== undefined).map(entry => entry.program));
}

/**
 * How a missing tool is got: Ferretry's own command when it can run it (without a password, or with the one the person types where sudo
 * asks), else the line for a terminal.
 */
function getFor(manager: ToolManager, id: ToolId, privilege: Privilege): ToolGet {
  const recipe = commandOf(manager, id);
  const runnable =
    recipe !== undefined &&
    (!needsRoot(manager) || privilege === 'root' || privilege === 'free' || privilege === 'asks');
  return runnable && recipe !== undefined
    ? { command: recipe.command, from: [...recipe.from] }
    : { byHand: byHandOf(manager, id) };
}

/** Said while the tunnel waits for its program and the program is here: an install never starts a tunnel by itself. */
const TUNNEL_WAITS = 'The tunnel is switched on and starts at the next try or restart.';

/**
 * The tunnel's row, from what its owner says. Homebrew stays a Mac's road and its copy is the person's own; everywhere else the row
 * carries the release Ferretry would load. No release for this computer: a sentence, never a dead button.
 */
function tunnelRow(said: TunnelProgramView, manager: ToolManager): ToolRow {
  const { label, use, need } = TOOL_INFO.cloudflared;
  const row = { id: 'cloudflared', label, use, need } as const;
  if (said.state === 'unusable')
    return {
      ...row,
      state: 'unknown',
      note: `FY_CLOUDFLARED names ${said.path}, which cannot run, so the tunnel stays off. Point it at cloudflared, or unset it.`,
    };
  if (said.state === 'here')
    return {
      ...row,
      state: 'present',
      ...(said.update === undefined ? {} : { load: { ...said.update } }),
      ...(said.waiting ? { note: TUNNEL_WAITS } : {}),
    };
  if (manager === 'brew')
    return {
      ...row,
      state: 'missing',
      get: getFor(manager, 'cloudflared', 'unknown'),
      hand: byHandOf(manager, 'cloudflared'),
      from: fromOf('cloudflared', manager),
    };
  const { release, changed } = said;
  const note =
    release === undefined
      ? 'Ferretry has no cloudflared for this computer. Cloudflare’s downloads page lists other ways to get it.'
      : changed === undefined
        ? undefined
        : `${changed.charAt(0).toUpperCase()}${changed.slice(1)}. Install it again.`;
  return {
    ...row,
    state: 'missing',
    from: { system: 'cloudflare' },
    ...(release === undefined ? {} : { load: { ...release }, sizeMb: { system: release.sizeMb } }),
    ...(note === undefined ? {} : { note }),
  };
}

export async function readTools(env: ToolsEnvironment): Promise<ToolsView> {
  const { probe } = env;
  const host = await readHostTools(probe);
  const manager = managerFor(probe.platform, await managersThere(probe));
  const stateOf = async (id: ToolId): Promise<ToolRow['state']> => {
    const hostRow = host.tools.find(row => row.id === HOST_ROW[id]);
    if (hostRow !== undefined) return hostRow.state;
    try {
      if (id === 'fonts') return await env.fonts();
      return (await probe.which(id)) === undefined ? 'missing' : 'present';
    } catch {
      return 'unknown';
    }
  };
  const tunnel = await env.tunnel?.().catch(() => undefined);
  // Without its owner only a Mac's row is left: Homebrew has a line for it.
  const ids = toolsFor(probe.platform).filter(
    id => id !== 'cloudflared' || tunnel !== undefined || probe.platform === 'darwin',
  );
  const states = await Promise.all(ids.map(async id => ({ id, state: await stateOf(id) })));
  // The tunnel's program needs neither the system's manager nor Nix, so its absence alone asks nothing of sudo and nothing of Nix.
  const anyMissing = states.some(
    entry => entry.state === 'missing' && (entry.id !== 'cloudflared' || manager === 'brew'),
  );
  // sudo is asked about only when a root-needing install could run and something is missing: a read of a complete machine asks nothing.
  const privilege: Privilege =
    anyMissing && needsRoot(manager) ? await env.privilege().catch(() => 'unknown') : 'unknown';
  const chromeMissing = states.some(entry => entry.id === 'chrome' && entry.state === 'missing');
  const seen = anyMissing ? await env.nix?.(chromeMissing).catch(() => undefined) : undefined;
  const elsewhere = seen?.elsewhere === true;
  const oddHome = elsewhere || (seen?.home !== undefined && !isPlainPath(seen.home));
  // The root lines of the way nix (for "What runs"): only where Nix has still to be installed, by apt or dnf; empty while Nix is there.
  const rootText =
    seen !== undefined &&
    !seen.look.there &&
    seen.look.fits &&
    seen.download !== undefined &&
    !oddHome &&
    isPlainPath(seen.download.path) &&
    (manager === 'apt' || manager === 'dnf')
      ? rootTextOf(manager, seen.download.path, seen.download.installer)
      : undefined;
  // A /nix that does not answer and that we did not begin: no press at all (any tool), the system's own line by hand.
  const halfByHand = seen?.look.half !== undefined && !seen.look.half.began;
  const nix =
    seen === undefined
      ? undefined
      : {
          ...seen.look,
          // A home whose name our fixed text cannot hold: Nix does not fit, with one sentence, and nothing reaches the text.
          ...(halfByHand
            ? { fits: false, reason: HALF_BY_HAND, way: 'system' as const }
            : oddHome
              ? {
                  fits: false,
                  reason: seen?.look.there === true ? NIX_BY_HAND : elsewhere ? HOME_ELSEWHERE : ODD_HOME,
                  way: 'system' as const,
                }
              : {}),
          prelude: [...(rootText?.prelude ?? [])],
          end: [...(rootText?.end ?? [])],
          // The folders as they really are here: Nix is the whole computer's /nix; Ferretry's own programs live under its own home.
          folder: {
            nix: '/nix',
            ...(seen.home === undefined || oddHome ? {} : { programs: `${seen.home}/nix/${pinFolder()}/profile` }),
          },
        };
  // Nix was THERE before: Chrome is then only OFFERED (never by itself). Where no system manager has Chrome, Chromium from Nix is offered.
  const nixWay = nix?.way === 'nix';
  // Nix is THERE but this home cannot use it: what Nix carries gets no press and no apt, only the Nix line by hand.
  const nixByHand = oddHome && seen?.look.there === true;
  const tools: ToolRow[] = states.map(({ id, state }) => {
    if (id === 'cloudflared' && tunnel !== undefined) return tunnelRow(tunnel, manager);
    const info = TOOL_INFO[id];
    const row = { id, label: info.label, use: info.use, need: info.need, state } as const;
    if (state !== 'missing') return row;
    const from = fromOf(id, manager);
    const sizeMb = id === 'chrome' && from.system === undefined ? { nix: NIX_CHROMIUM_MB } : undefined;
    const offered = id === 'chrome' && ((nix?.there === true && nixWay) || from.system === undefined);
    // Through Nix the command is the Nix lines of that tool (the same text that runs); a tool Nix does not carry keeps its system way.
    const viaNix = nixWay && nixCarries(id) ? nixLinesOf(id) : undefined;
    if (halfByHand) {
      const line = byHandOf(manager, id);
      return { ...row, get: { byHand: line }, hand: line, from, ...(offered ? { offered: true as const } : {}) };
    }
    if (nixByHand && nixCarries(id)) {
      const line = byHandOf('nix', id); // the same one line the person pastes, never our inner text with its helper and $P
      return {
        ...row,
        get: { byHand: line },
        hand: line,
        from,
        ...(offered ? { offered: true as const } : {}),
      };
    }
    const nixGet =
      nix === undefined
        ? undefined
        : viaNix !== undefined
          ? {
              command: viaNix.join('\n'),
              from: [`${(NIX_PACKAGES[id] ?? []).join(' + ')} from Nix (nixpkgs, pinned by Ferretry)`],
              // Nix itself still has to be installed: that is root work (a password where sudo asks).
              root: nix.there !== true,
            }
          : (() => {
              const sys = getFor(manager, id, privilege);
              return 'command' in sys ? { command: sys.command, from: sys.from, root: needsRoot(manager) } : undefined;
            })();
    return {
      ...row,
      ...(nixGet === undefined ? {} : { nixGet }),
      // The system's own text stays here (the page draws the Nix text from nixGet when it sends way nix).
      get: getFor(manager, id, privilege),
      // Nix there before us: the line to run by hand is the Nix line, never apt.
      ...(nix?.there === true
        ? { hand: byHandOf('nix', id) }
        : manager === 'none'
          ? {}
          : { hand: byHandOf(manager, id) }),
      from,
      ...(sizeMb === undefined ? {} : { sizeMb }),
      ...(offered ? { offered: true as const } : {}),
    };
  });
  // The system manager's refresh line comes first only when some line behind it IS the system's: before Nix lines alone it asks for a password for nothing.
  const systemLineBehind = tools.some(
    row => row.state === 'missing' && row.hand !== undefined && row.hand !== byHandOf('nix', row.id),
  );
  const handFirst = systemLineBehind ? handFirstOf(manager) : undefined;
  const asks =
    privilege === 'asks' && tools.some(row => row.state === 'missing' && row.get !== undefined && 'command' in row.get);
  return {
    platform: probe.platform,
    manager,
    tools,
    ...(handFirst === undefined ? {} : { handFirst }),
    prelude: [...preludeOf(manager)],
    end: [...endOf(manager)],
    ...(nix === undefined ? {} : { nix }),
    ...(asks ? { password: (await env.who?.()) ?? { computer: 'this computer' } } : {}),
  };
}

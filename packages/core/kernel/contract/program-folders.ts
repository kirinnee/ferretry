/**
 * WHERE THIS COMPUTER'S PROGRAMS ARE, named once: the folders Nix puts programs in, and the fixed folders a program that is handed a
 * credential may come from. The daemon's own search path, the setup's look at the tools and the `gh` that gets a token all read this
 * file: a list kept twice is how a `gh` the setup had just installed was "missing" for every ferret.
 */
import { PACKAGE_PROGRAM_PREFIXES, type PathsPort } from './ports/paths.ts';

/**
 * Ferretry's own Nix profile link lives OUTSIDE the Ferretry home (`~/.local/share/ferretry/nix`): programs are no data, and the home is the
 * folder that is copied and swapped when a person goes back to an older build, which would take the link's target with it.
 */
export const nixFolders = (home: string, ownDefault = true): readonly string[] => [
  // Only a daemon whose home is the default one names it: a second Ferretry neither writes nor searches there.
  ...(ownDefault ? [`${home}/.local/share/ferretry/nix/now/bin`] : []),
  `${home}/.nix-profile/bin`,
  '/nix/var/nix/profiles/default/bin',
  '/run/current-system/sw/bin',
];

/**
 * `~/.local/share/ferretry`, given ONLY when this daemon's home is the default folder: the kernel is asked whether `~/.ferretry` is the
 * state home (`stateHomeHolding` names the configured home for a path inside it). Anything else, or a throw: `undefined`.
 */
export async function ownDataHome(paths: Pick<PathsPort, 'home' | 'stateHomeHolding'>): Promise<string | undefined> {
  const standard = `${paths.home()}/.ferretry`;
  const held = await paths.stateHomeHolding(standard).catch(() => undefined);
  return held === standard ? `${paths.home()}/.local/share/ferretry` : undefined;
}

/** The fixed folders a program that is handed a credential may come from, and which of them must lead into the Nix store. */
export interface TrustedFolders {
  /** In the order they are searched. */
  readonly all: readonly string[];
  /** A link in one of these that leads anywhere but into `/nix/store` is no answer. */
  readonly nix: readonly string[];
}

/** Fixed names only: a `PATH` never adds one, because whoever can write a `PATH` could then choose the program. */
export async function trustedFolders(
  paths: Pick<PathsPort, 'home' | 'stateHomeHolding'>,
  user: string,
): Promise<TrustedFolders> {
  const nix = [
    ...nixFolders(paths.home(), (await ownDataHome(paths)) !== undefined),
    `/etc/profiles/per-user/${user}/bin`,
  ];
  return { all: [...PACKAGE_PROGRAM_PREFIXES.map(prefix => `${prefix}/bin`), ...nix, '/usr/bin', '/bin'], nix };
}

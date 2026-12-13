/**
 * Where `nix` is looked for, by ABSOLUTE folder, before the daemon's `PATH`: a service unit freezes its `PATH` when it is
 * written, so a Nix installed afterwards (the official multi-user installer puts it in
 * `/nix/var/nix/profiles/default/bin`) would stay "missing" until the unit was rewritten. Pure: nothing is read here.
 *
 * Order (first hit wins): the multi-user profile, the person's profile, the XDG state profile, NixOS's system profile,
 * NixOS's per-user profile. The daemon's `PATH` comes after these (`kernel.paths.which` searches `directories` first).
 */

/** What the list depends on: plain facts the caller already holds. */
export interface NixLocationFacts {
  /** The person's home folder; empty or relative: the folders under it are left out. */
  readonly home: string;
  /** `XDG_STATE_HOME`; unset, empty or relative: `~/.local/state`. */
  readonly xdgStateHome?: string | undefined;
  /** The login name (`USER`); unset or not a plain name: NixOS's per-user folder is left out. */
  readonly user?: string | undefined;
}

const under = (folder: string, relative: string): string => `${folder.replace(/\/+$/u, '')}/${relative}`;
const PLAIN_USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/u;

/** The folders to search for `nix`, in order, each once. */
export function nixDirectories(facts: NixLocationFacts): readonly string[] {
  const home = facts.home.startsWith('/') ? facts.home : '';
  const xdg = facts.xdgStateHome?.trim() ?? '';
  const stateHome = xdg.startsWith('/') ? xdg : home === '' ? '' : under(home, '.local/state');
  const user = facts.user?.trim() ?? '';
  const directories = [
    '/nix/var/nix/profiles/default/bin',
    ...(home === '' ? [] : [under(home, '.nix-profile/bin')]),
    ...(stateHome === '' ? [] : [under(stateHome, 'nix/profile/bin')]),
    '/run/current-system/sw/bin',
    ...(PLAIN_USER.test(user) ? [`/etc/profiles/per-user/${user}/bin`] : []),
  ];
  return [...new Set(directories)];
}

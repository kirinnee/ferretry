/**
 * THE SEARCH PATH WITH NIX AT THE END: the folders Nix puts programs in (Ferretry's own profile link, the person's own Nix profile, the
 * default one of a multi-user Nix) are added BEHIND the daemon's own path, and only those that exist, so a program the person already
 * has stays the one used. Read once at the start; the daemon's own look for programs asks again at every read (Onboarding).
 */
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

/** A name with a colon cannot stand on a path: it is left out. */
export function withNixFolders(path: string, home: string, ownDefault = true): string {
  const have = new Set(path.split(':'));
  // Always, at the END, without asking whether they exist: a Nix put in AFTER the start is found without a restart, and a missing folder on a path does no harm.
  const extra = nixFolders(home, ownDefault).filter(folder => !folder.includes(':') && !have.has(folder));
  return extra.length === 0 ? path : `${path}:${extra.join(':')}`;
}

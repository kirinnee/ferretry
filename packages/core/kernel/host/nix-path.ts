/**
 * THE SEARCH PATH WITH NIX AT THE END: the folders Nix puts programs in (Ferretry's own profile link, the person's own Nix profile, the
 * default one of a multi-user Nix) are added BEHIND the daemon's own path, and only those that exist, so a program the person already
 * has stays the one used. Read once at the start; the daemon's own look for programs asks again at every read (Onboarding).
 */
import { existsSync } from 'node:fs';

export const nixFolders = (fyHome: string, home: string): readonly string[] => [
  `${fyHome}/nix/now/bin`,
  `${home}/.nix-profile/bin`,
  '/nix/var/nix/profiles/default/bin',
  '/run/current-system/sw/bin',
];

export function withNixFolders(
  path: string,
  fyHome: string,
  home: string,
  exists: (folder: string) => boolean = existsSync,
): string {
  const have = new Set(path.split(':'));
  const extra = nixFolders(fyHome, home).filter(folder => !have.has(folder) && exists(folder));
  return extra.length === 0 ? path : `${path}:${extra.join(':')}`;
}

/**
 * WHERE PROGRAMS FROM NIX ARE LOOKED FOR, at the END of the search (a program the person already has stays the one used):
 * Ferretry's own profile link, the person's own Nix profile and the default one a multi-user Nix makes. Only a folder that exists
 * counts, and it is looked at again at every read, so a Nix the person put in after the daemon started is found at "Check again".
 */

/** The folders in the order they are tried. */
/** Ferretry's own folder comes only when this daemon's home is known (`undefined`: no folder of ours is looked in). */
export const nixBinDirs = (dataHome: string | undefined, home: string): readonly string[] => [
  ...(dataHome === undefined ? [] : [`${dataHome}/nix/now/bin`]),
  `${home}/.nix-profile/bin`,
  '/nix/var/nix/profiles/default/bin',
  '/run/current-system/sw/bin',
];

/**
 * A program's place: the ordinary search first, then (only when that finds nothing) the Nix folders that exist. The ordinary search
 * is asked without them because a `directories` list is searched FIRST by the kernel.
 */
export async function whichWithNix(
  name: string,
  search: (name: string, directories?: readonly string[]) => Promise<string | undefined>,
  folders: readonly string[],
  isDirectory: (path: string) => Promise<boolean>,
): Promise<string | undefined> {
  const found = await search(name);
  if (found !== undefined) return found;
  const present: string[] = [];
  for (const folder of folders) if (await isDirectory(folder).catch(() => false)) present.push(folder);
  return present.length === 0 ? undefined : await search(name, present);
}

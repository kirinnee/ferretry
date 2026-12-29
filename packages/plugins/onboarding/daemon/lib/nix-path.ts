/**
 * WHERE PROGRAMS FROM NIX ARE LOOKED FOR, at the END of the search (a program the person already has stays the one used):
 * the kernel's one list (`nixFolders`: Ferretry's own profile link, the person's own Nix profile, the default one). Only a folder that exists
 * counts, and it is looked at again at every read, so a Nix the person put in after the daemon started is found at "Check again".
 */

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

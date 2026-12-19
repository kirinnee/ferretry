import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';

type NeutralRoot = Pick<RootHandle, 'resolve' | 'lstat' | 'remove' | 'makeDirectory' | 'setMode' | 'list'>;

/** While it is being emptied the folder is the owner's to change; once empty it is narrowed to read and enter only. */
const WORKING_MODE = 0o700;
const EMPTY_MODE = 0o500;

/**
 * The neutral folders (docs/mcp-scopes.md › The neutral launch): one folder per server definition under this plugin's own
 * kernel-made `downloads` root (`<home>/state/mcp/downloads/neutral-<key>`), which is never a checkout. Each call makes sure the
 * folder is there, is a real folder (a link or file at the name is removed), holds nothing (a server that wrote into it last time
 * leaves nothing for the next one) and is `0500` — so a program started in it cannot add a file to the folder it is started in.
 * Returns its absolute path.
 */
export function rootNeutralFolders(root: () => NeutralRoot): (key: string) => Promise<string> {
  return async key => {
    const held = root();
    const base = held.resolve('.');
    if (!base.ok) throw new Error('mcp: the neutral folder could not be located');
    const parent = base.value.replace(/\/\.?$/u, '');
    const folder = `${parent}/neutral-${key}` as FencedPath;
    const found = await held.lstat(folder);
    if (found !== undefined && found.kind !== 'directory') await held.remove(folder);
    if (found === undefined || found.kind !== 'directory') await held.makeDirectory(folder, { mode: WORKING_MODE });
    await held.setMode(folder, WORKING_MODE);
    for (const entry of await held.list(folder)) await held.remove(`${folder}/${entry}` as FencedPath);
    await held.setMode(folder, EMPTY_MODE);
    return folder;
  };
}

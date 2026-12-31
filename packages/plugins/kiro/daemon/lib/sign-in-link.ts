/**
 * THE LINKS TO AN OWN ACCOUNT'S SIGN-IN, made anew at every start: Logins lends the file and its renewal lock through the kernel (to this
 * plugin alone, used once) and the kernel links each into `<folder>/kiro-cli/` of an agent home. Kiro reads and writes the account through
 * them; nothing here opens one or learns where it is.
 */
import type { FencedPath, FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import type { LentSignIn } from '@ferretry/plugin-logins/contract';
import {
  KIRO_ACCOUNT_DATA,
  KIRO_HOME_ENV,
  KIRO_REFRESH_LOCK,
  KIRO_SIGN_IN_FILE,
  KIRO_SIGN_IN_FOLDER,
} from './environment.ts';

/** Takes whatever stands at a name out of this folder: a link as a link, so what it points at is never touched. */
const takeOut = async (root: RootHandle, at: FencedPath): Promise<void> => {
  const found = await root.lstat(at);
  if (found?.kind === 'symlink') await root.unlink(at);
  else if (found !== undefined) await root.remove(at);
};

export async function linkSignIn(
  kernel: Pick<KernelPorts, 'roots'>,
  place: { readonly folder: string; readonly ferret?: FerretId },
  lent: LentSignIn,
): Promise<void> {
  const subfolder = `${place.folder}/${KIRO_SIGN_IN_FOLDER}`;
  const all = kernel.roots.root('agent-homes');
  const folder = all.resolve(subfolder);
  if (!folder.ok) throw new Error('The private Kiro folder could not be placed');
  await all.makeDirectory(folder.value, { mode: 0o700 });
  const root = kernel.roots.root('agent-homes', {
    ...(place.ferret === undefined ? {} : { ferret: place.ferret }),
    subfolder,
  });
  // The lock first: whoever finds the sign-in finds the lock that belongs to it.
  for (const [name, credential] of [...Object.entries(lent.files), [KIRO_SIGN_IN_FILE, lent.credential] as const]) {
    const at = root.resolve(name);
    if (!at.ok) throw new Error('The private Kiro folder could not be placed');
    // What stands there is this folder's own: the link of the start before (it may be another account's), or a file Kiro made without one.
    await takeOut(root, at.value);
    await root.linkCredential(credential, at.value);
  }
}

/**
 * The ferret ended: its folder may lie for days, so what leads to the account goes now. That takes a file along which Kiro (or anybody at
 * the ferret's shell) put in the link's place, a copy that a later sign-out of the account would not reach.
 */
export async function releaseSignIn(kernel: Pick<KernelPorts, 'roots'>, ferret: FerretId): Promise<void> {
  const subfolder = `${ferret}/${KIRO_ACCOUNT_DATA}/${KIRO_SIGN_IN_FOLDER}`;
  const all = kernel.roots.root('agent-homes');
  const folder = all.resolve(subfolder);
  if (!folder.ok || (await all.lstat(folder.value))?.kind !== 'directory') return;
  const root = kernel.roots.root('agent-homes', { ferret, subfolder });
  for (const { name } of await root.entries(folder.value)) {
    const at = root.resolve(name);
    if (at.ok && (name.startsWith(KIRO_SIGN_IN_FILE) || name === KIRO_REFRESH_LOCK)) await takeOut(root, at.value);
  }
}

/**
 * A ferret on a key must find no browser sign-in in its own data folder: Kiro spends that one before the key, without a word. One that was
 * made there by hand is taken out of this ferret's folder; nobody else's is touched. Answers whether there was one. A folder on the way that
 * is a link leads Kiro to somebody else's: it goes, as a link. What cannot be looked at THROWS: not known is not no.
 */
export async function dropSignIn(
  kernel: Pick<KernelPorts, 'roots'>,
  ferret: FerretId,
  signedIn: (data: string) => Promise<'yes' | 'no' | 'unknown'>,
): Promise<boolean> {
  const all = kernel.roots.root('agent-homes');
  const folder = `${ferret}/${KIRO_HOME_ENV.XDG_DATA_HOME}`;
  // Each by its own name and from the top, so nothing is ever looked at through a link.
  for (const name of [folder, `${folder}/${KIRO_SIGN_IN_FOLDER}`]) {
    const at = all.resolve(name);
    if (!at.ok) throw new Error('The private Kiro folder could not be placed');
    const found = await all.lstat(at.value);
    if (found?.kind === 'symlink') {
      await all.unlink(at.value);
      return true;
    }
    if (found?.kind !== 'directory') return false;
  }
  const data = kernel.roots.root('agent-homes', { ferret, subfolder: folder });
  const base = data.resolve('');
  const files = [KIRO_SIGN_IN_FILE, `${KIRO_SIGN_IN_FILE}-wal`, `${KIRO_SIGN_IN_FILE}-shm`].flatMap(name => {
    const at = data.resolve(`${KIRO_SIGN_IN_FOLDER}/${name}`);
    return at.ok ? [at.value] : [];
  });
  const [file] = files;
  if (!base.ok || file === undefined) throw new Error('The private Kiro folder could not be placed');
  const there = await data.lstat(file);
  if (there === undefined || (there.kind === 'file' && (await signedIn(base.value)) === 'no')) return false;
  for (const at of files) await takeOut(data, at);
  return true;
}

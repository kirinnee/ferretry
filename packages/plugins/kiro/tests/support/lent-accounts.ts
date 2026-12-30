/**
 * How Logins lends the sign-in of an own account, over the REAL kernel: the account's folder, its two files, each handed out once to Kiro alone.
 * Logins' own adapter is judged by its own rows (`tool-login-folder.test.ts`); here only what this plugin does with a loan is.
 */
import type { RootsPort } from '@ferretry/kernel/contract';
import type { LentSignIn } from '@ferretry/plugin-logins/contract';

export async function lendAccount(roots: RootsPort, id: string): Promise<LentSignIn | undefined> {
  const root = roots.root('credentials');
  const at = (file = '') => {
    const place = root.resolve(`kiro.${id}${file}`);
    if (!place.ok) throw new Error('the folder of an account could not be placed');
    return place.value;
  };
  await root.ensurePrivateDirectory(at());
  const entries = await root.entries(at(), { strict: true });
  if (entries.some(entry => entry.kind !== 'file' || entry.links !== 1)) return undefined;
  const lend = async (file: string) => {
    if (!entries.some(entry => entry.name === file))
      await root.publish(at(`/${file}`), new Uint8Array(), { exclusive: true, mode: 0o600 });
    return await roots.shareCredential({ folder: `kiro.${id}`, file, receiver: 'kiro' });
  };
  return { credential: await lend('data.sqlite3'), files: { '.refresh.lock': await lend('.refresh.lock') } };
}

import type { KeyPlacement } from '../../lib/secrets/key-placement.ts';
import { parseVaultDocument } from './file-secret-document-store.ts';
import type { RemovableSealedFiles, SealedFiles } from './kernel-sealed-files.ts';
import { FileSecretKey, WebCryptoSecretCipher } from './webcrypto-secret-cipher.ts';

/**
 * The sealed files as the store, the cipher and every sealed document see them: the key file's two doors go through
 * {@link KeyPlacement} (so the key may rest in a keychain), everything else is the plain files. Nothing downstream
 * changes: `FileSecretKey` and `FileSecretDocumentStore` still read and write "the key file".
 */
export function placedKeyFiles(raw: RemovableSealedFiles, placement: KeyPlacement): SealedFiles {
  return {
    readText: async file => (file === 'key' ? await placement.readKey() : await raw.readText(file)),
    writeText: async (file, text) => {
      if (file === 'key') await placement.writeKey(text);
      else await raw.writeText(file, text);
    },
  };
}

/**
 * Opens the store with exactly this key, or throws: the first sealed entry is decrypted under it (AES-GCM authenticates,
 * so a wrong or damaged key fails). A store with nothing sealed has nothing to open. The key is the READ-BACK key a
 * keychain answered, so this is the proof the file may be taken away.
 */
export async function vaultOpensWith(raw: RemovableSealedFiles, keyText: string): Promise<void> {
  const text = await raw.readText('vault');
  if (text === undefined) return;
  const first = Object.entries(parseVaultDocument(text).entries)[0];
  if (first === undefined) return;
  const onlyThisKey: SealedFiles = {
    readText: async file => (file === 'key' ? keyText : undefined),
    writeText: () => Promise.reject(new Error('the check holds one key and writes nothing')),
  };
  await new WebCryptoSecretCipher(new FileSecretKey(onlyThisKey)).openAll({ [first[0]]: first[1] });
}

import type { KeyPlacement } from '../../lib/secrets/key-placement.ts';
import type { SealedFiles } from './kernel-sealed-files.ts';

/**
 * The sealed files as the store, the cipher and every sealed document see them: the key file's two doors go through
 * {@link KeyPlacement} (so a new key may be born in a keychain), everything else is the plain files. Nothing downstream
 * changes: `FileSecretKey` and `FileSecretDocumentStore` still read and write "the key file".
 */
export function placedKeyFiles(raw: SealedFiles, placement: KeyPlacement): SealedFiles {
  return {
    readText: async file => (file === 'key' ? await placement.readKey() : await raw.readText(file)),
    writeText: async (file, text) => {
      if (file === 'key') await placement.writeKey(text);
      else await raw.writeText(file, text);
    },
  };
}

/**
 * THE OFFLINE COPY'S SEAL: AES-GCM over the copied text with a NON-EXTRACTABLE per-machine key (WebCrypto).
 *
 * THE HONEST LIMIT (docs/security.md): the browser keeps the key in the same database as the data, so this is a speed
 * bump, not a vault. It stops a casual read of the raw IndexedDB files and a page-less backup of them. It does NOT stop
 * script running on this origin (which can ask the key to decrypt) or anyone holding the unlocked phone.
 *
 * The additional data names the daemon and the ferret, so a row copied under another name does not open.
 */

const KEY_USAGES: KeyUsage[] = ['encrypt', 'decrypt'];

/** A fresh key for one machine; `extractable: false`, so no script can read its bytes back. */
export const newCopyKey = (subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<CryptoKey> =>
  subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, KEY_USAGES);

/** One sealed row body. */
export interface Sealed {
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly data: ArrayBuffer;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const seal = async (
  key: CryptoKey,
  plain: string,
  binding: string,
  crypto: Crypto = globalThis.crypto,
): Promise<Sealed> => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(binding) },
    key,
    encoder.encode(plain),
  );
  return { iv, data };
};

/** The words, or `null` when this key and binding cannot open the row. Never throws. */
export const unseal = async (
  key: CryptoKey,
  sealed: Sealed,
  binding: string,
  crypto: Crypto = globalThis.crypto,
): Promise<string | null> => {
  try {
    return decoder.decode(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: sealed.iv, additionalData: encoder.encode(binding) },
        key,
        sealed.data,
      ),
    );
  } catch {
    return null;
  }
};

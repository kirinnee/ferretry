/**
 * THE HELD STORE'S SEAL: AES-GCM over the held text with a NON-EXTRACTABLE per-daemon key (WebCrypto).
 *
 * THE HONEST LIMIT (docs/security/held-reads.md): the browser keeps the key in the same database as the data, so this is a speed
 * bump, not a vault. It stops a casual read of the raw IndexedDB files and a page-less backup of them, and it makes a row
 * that was written WITHOUT the key fail to open (an edited or backed-up file, a row swapped between entries or machines,
 * a foreign format: each is a miss). It does NOT stop script running on this origin: that script can ask the stored key
 * to seal a row of its own, and the row IS drawn (a declared GAP, the same as it can ask the key to decrypt), nor anyone
 * holding the unlocked phone.
 *
 * The additional data names the daemon AND the read, so a row copied under another daemon's name, or onto another read's
 * row, does not open.
 */

const KEY_USAGES: KeyUsage[] = ['encrypt', 'decrypt'];

/** A fresh key for one daemon; `extractable: false`, so no script can read its bytes back. */
export const newHeldKey = (subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<CryptoKey> =>
  subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, KEY_USAGES);

/** One sealed body. */
export interface Sealed {
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly data: ArrayBuffer;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** What a row is bound to: the daemon and the read's key. A NUL cannot occur in a daemon id, so the pair is unambiguous. */
export const bindingOf = (daemonId: string, readKey: string): string => `${daemonId}\u0000${readKey}`;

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

/**
 * The row's id: a hex SHA-256 of the binding, so the route and its parameters (a ferret id, a chat id) are not in the
 * clear in the database file. It is a name, not a secret: the binding inside the seal is what proves the row.
 */
export async function rowIdOf(binding: string, crypto: Crypto = globalThis.crypto): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(binding));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

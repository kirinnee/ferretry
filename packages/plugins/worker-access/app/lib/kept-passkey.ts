import { type CredentialsPort, localKey } from '@ferretry/app';

/**
 * THE PASSKEY FOR WORKER COMPUTERS, as this page remembers it. Nothing of it is ever sent: its id must not reach a daemon, for an app that
 * was not updated still signs a challenge of any length, and a daemon that knew the id could have a yes signed as an "unlock".
 */
export interface KeptPasskey {
  readonly id: string;
  /** The word for the worker and its short form. Absent where another device made it and this one only signed with it. */
  readonly key?: { readonly text: string; readonly mark: string };
}

export interface YesPasskeyPorts {
  readonly credentials: CredentialsPort;
  readonly origin: string;
  readonly random: (bytes: number) => Uint8Array;
  readonly store: { read(): KeptPasskey | undefined; write(kept: KeptPasskey): void };
}

const KEY = localKey('worker-access', 'passkey');

/** The page's own store. A browser that keeps nothing forgets the id, and then offers the person what it has. */
export const keptPasskey: YesPasskeyPorts['store'] = {
  read: () => {
    try {
      const kept = JSON.parse(globalThis.localStorage.getItem(KEY) ?? 'null') as Partial<KeptPasskey> | null;
      if (typeof kept?.id !== 'string') return undefined;
      const { text, mark } = kept.key ?? {};
      return typeof text === 'string' && typeof mark === 'string'
        ? { id: kept.id, key: { text, mark } }
        : { id: kept.id };
    } catch {
      return undefined;
    }
  },
  write: kept => {
    try {
      globalThis.localStorage.setItem(KEY, JSON.stringify(kept));
    } catch {
      // Kept nowhere: the next yes offers the person every passkey of this address.
    }
  },
};

/** This browser's own. */
export const browserPasskeys = (): YesPasskeyPorts => ({
  credentials: {
    create: options => navigator.credentials.create(options),
    get: options => navigator.credentials.get(options),
  },
  origin: globalThis.location.origin,
  random: bytes => crypto.getRandomValues(new Uint8Array(bytes)),
  store: keptPasskey,
});

import { type CredentialsPort, localKey } from '@ferretry/app';

/** THE PASSKEY FOR WORKER COMPUTERS, as this page remembers it. Nothing of it is ever sent: its id stays on the page. */
export interface KeptPasskey {
  /** The one the prompt offers: the last a worker took. */
  readonly id: string;
  /** A worker refused it: the next prompt offers every passkey again, for that worker may know another one of the person's. */
  readonly offerAll?: boolean;
  /** The word for the worker and its short form, of the passkey THIS device made. Absent where another device made it. */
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
const keptPasskey: YesPasskeyPorts['store'] = {
  read: () => {
    try {
      const kept = JSON.parse(globalThis.localStorage.getItem(KEY) ?? 'null') as Partial<KeptPasskey> | null;
      if (typeof kept?.id !== 'string') return undefined;
      const { text, mark } = kept.key ?? {};
      return {
        id: kept.id,
        ...(kept.offerAll === true ? { offerAll: true } : {}),
        ...(typeof text === 'string' && typeof mark === 'string' ? { key: { text, mark } } : {}),
      };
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

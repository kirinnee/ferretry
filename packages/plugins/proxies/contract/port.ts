import { definePort, type OwnSecret, type OwnSecretRefusal } from '@ferretry/kernel/contract';
import type { MachineSwitch } from './wire.ts';

/** One pool entry with its credentials resolved. The secrets are masked everywhere but `reveal()`: for in-daemon use only. */
export interface ResolvedProxy {
  readonly name: string;
  readonly scheme: 'http' | 'socks5';
  /** `scheme://host:port`, never a credential. */
  readonly url: string;
  readonly credentials?: { readonly username: OwnSecret; readonly password: OwnSecret };
}

/** A proxy that cannot be used right now, and why. It names the secret, never a value, so a caller fails closed with a sentence. */
export interface UnusableProxy {
  readonly name: string;
  readonly scheme: 'http' | 'socks5';
  /** The address, as for a usable one: it is never a credential. */
  readonly url: string;
  readonly secret: string;
  readonly why: OwnSecretRefusal;
}

export type ProxyResolution =
  | { readonly ok: true; readonly proxy: ResolvedProxy }
  | { readonly ok: false; readonly unusable: UnusableProxy };

/**
 * Proxies' port: what the pool and the machine switch say NOW (the files in effect, asked at each call), for other
 * plugins' daemon halves. No route returns a secret value; this is the one door and it stays inside the daemon.
 */
export interface ProxiesApi {
  /** The machine switch in effect (`via: 'off'` by default). */
  machine(): MachineSwitch;
  /** The entry `name`, resolved; `undefined` when the pool has none by that name. */
  resolve(name: string): Promise<ProxyResolution | undefined>;
  /** Every entry of the pool, resolved, in name order. */
  pool(): Promise<readonly ProxyResolution[]>;
}
export const ProxiesPort = definePort<ProxiesApi>('proxies');

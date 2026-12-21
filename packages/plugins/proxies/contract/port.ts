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
  /** Resolves the machine choice for one worker launch, including current consent. No policy is sent separately. */
  workerProxy?(
    worker: string,
  ): Promise<{ readonly proxy?: ResolvedProxy; readonly onDown: 'stop' | 'direct'; readonly valid: () => boolean }>;
  /** Invalidates inherited browsers synchronously when a switch, pool entry or consent changes. */
  onWorkerProxyChange?(listener: () => void): () => void;
  /** The entry `name`, resolved; `undefined` when the pool has none by that name. */
  resolve(name: string): Promise<ProxyResolution | undefined>;
  /** Every entry of the pool, resolved, in name order. */
  pool(): Promise<readonly ProxyResolution[]>;
  /**
   * The environment a process a ferret starts must carry NOW: the forwarder as `HTTP(S)_PROXY` / `ALL_PROXY` and
   * `NO_PROXY` for the machine itself, while the machine switch is on with scope `ferrets`; `{}` when it is off. It
   * holds the forwarder's own sign-in (never a proxy credential), so it is for a child's environment only. It REJECTS when
   * the forwarder cannot start: a caller must refuse the launch, never start the process around the proxy.
   */
  ferretEnvironment(): Promise<Readonly<Record<string, string>>>;
}
export const ProxiesPort = definePort<ProxiesApi>('proxies');

import { type BrowsersConfig, isRemoteBrowserMachine } from '../contract/index.ts';

/** The sentence a remote browser's page ends with when its identity leaves the worker (a close reason: short). */
export const LEFT_THE_WORKER_SENTENCE =
  'this identity moved off its machine or changed its proxy, so its browser was closed';

export interface RemotePlacementPorts {
  /** The configuration IN EFFECT now (a held edit is not in effect, so it is not read here and closes nothing). */
  readonly read: () => BrowsersConfig | undefined;
  /** Hears the version in effect move (`kernel.config.watch`). */
  readonly watch: (listener: () => void) => () => void;
  /** Closes one identity's browser: over the link too when it runs on a worker, so its proxy sign-in leaves that worker's memory. */
  readonly close: (identity: string, sentence: string) => Promise<void>;
  /** Hears a close that failed, so it is said and not an unhandled rejection. */
  readonly failed: (error: unknown) => void;
}

/**
 * Where each identity's browser lives, and what it signs in to: the identities on ANOTHER machine, each as one comparable text
 * of its machine and the proxy it goes through (its own, else the machine's). A change to either is a different placement.
 */
export function remotePlacements(config: BrowsersConfig | undefined): ReadonlyMap<string, string> {
  const placements = new Map<string, string>();
  for (const [identity, setting] of Object.entries(config?.identities ?? {}))
    if (isRemoteBrowserMachine(setting.machine))
      placements.set(
        identity,
        JSON.stringify({
          machine: setting.machine,
          proxy: setting.proxy ?? config?.proxy,
          direct: setting.proxyDirect,
          pool: setting.pool,
          proxyMode: setting.proxyMode,
        }),
      );
  return placements;
}

/**
 * Secrets condition 3: a proxy sign-in sent to a worker is dropped when the identity LEAVES that worker. When an identity that
 * lived on a worker is moved to another machine (or to this one), changes its proxy, or is removed, its browser is closed on
 * the worker, which drops the sign-in with the process, and the page ends with a sentence. The next start is a fresh launch
 * under the new placement. Judged on the configuration in effect, so an edit held for the owner closes nothing.
 */
export function closeLeavingRemotes(ports: RemotePlacementPorts): () => void {
  let last = remotePlacements(ports.read());
  return ports.watch(() => {
    const now = remotePlacements(ports.read());
    const before = last;
    last = now;
    for (const [identity, placement] of before)
      if (now.get(identity) !== placement) ports.close(identity, LEFT_THE_WORKER_SENTENCE).catch(ports.failed);
  });
}

/**
 * ASK THE BROWSER TO KEEP THIS ORIGIN'S STORAGE (`navigator.storage.persist()`).
 *
 * Without it the machine list (`fy:app:daemons`) and the device keys (IndexedDB `fy-access`) are best-effort and a
 * browser under storage pressure may evict them, so a paired device silently loses its pairings. We ask once the
 * device holds something worth keeping: at start when a machine is stored, and after each pairing.
 *
 * It is a request, never a gate: no prompt of ours, no waiting, no throwing. A browser that lacks the API, refuses, or
 * rejects changes nothing. Nothing is recorded; the answer is not a secret but nothing here needs it.
 */
import type { DaemonListSnapshot } from '../daemons/daemon-list.ts';

/** The one piece of `navigator` this reads. */
export interface StorageNavigator {
  readonly storage?: { readonly persist?: () => Promise<boolean> } | undefined;
}

/** Asks the browser to keep the storage. Fire and forget: every failure is swallowed. */
export function keepStorage(navigator: StorageNavigator): void {
  try {
    void navigator.storage?.persist?.()?.catch(() => {});
  } catch {
    // an unsupported or throwing browser: the storage stays best-effort
  }
}

/** The list, as far as this module needs it. */
export interface PairedListView {
  snapshot(): DaemonListSnapshot;
  subscribe(listener: () => void): () => void;
}

/** What identifies a pairing: a re-pair mints a new device, so it changes this even when the machine stays. */
const pairings = (snapshot: DaemonListSnapshot): string =>
  snapshot.daemons
    .map(entry => `${entry.daemon}:${entry.deviceId}`)
    .sort()
    .join(',');

/**
 * Asks now when a machine is stored, and again whenever a pairing is added or replaced (not on a select or rename).
 * Returns the unsubscribe.
 */
export function keepStorageForPairings(list: PairedListView, navigator: StorageNavigator): () => void {
  let known = pairings(list.snapshot());
  if (known !== '') keepStorage(navigator);
  return list.subscribe(() => {
    const next = pairings(list.snapshot());
    if (next === known) return;
    const grew = next !== '' && next.split(',').some(entry => !known.split(',').includes(entry));
    known = next;
    if (grew) keepStorage(navigator);
  });
}

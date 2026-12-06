/**
 * THE "CONNECTED" TOAST'S ONE-SHOT MEMORY.
 *
 * Pairing ends with a real document load (`pair-page.tsx`'s `openDocument`), so the page that knows a machine was just
 * paired is gone before the next one draws. The screen leaves one line in this tab's session storage, the machine's
 * display name and nothing else (never a code, a key or an address); the toast view on the next document takes it once
 * and shows it. Storage that is unavailable means no toast, never an error: the pairing itself is already done.
 */

const KEY = 'fy:access:paired-toast';

/** How long the toast stays up on its own. */
export const PAIRED_TOAST_MS = 5000;

const session = (): Storage | undefined => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
};

/** Leaves the machine's name for the next document's toast. */
export function rememberPairedToast(machine: string): void {
  try {
    session()?.setItem(KEY, machine);
  } catch {
    /* No toast: the pairing is already done. */
  }
}

/** What this document has already taken from storage: React replays an initializer, and the line may be read only once. */
let taken: string | undefined | null = null;

/** The machine just paired with, once per document; `undefined` when nothing was left (or it was already dismissed). */
export function takePairedToast(): string | undefined {
  if (taken !== null) return taken;
  try {
    const store = session();
    const machine = store?.getItem(KEY) ?? undefined;
    if (machine !== undefined) store?.removeItem(KEY);
    taken = machine === undefined || machine === '' ? undefined : machine;
  } catch {
    taken = undefined;
  }
  return taken;
}

/** The toast went away: a later mount of its view in this document shows nothing. */
export function dismissPairedToast(): void {
  taken = null;
}

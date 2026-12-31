/**
 * THE HISTORY STEP OF FULL SCREEN. Going into full screen for a document pushes one entry (the address does not change) and MARKS it, so every layer that
 * leaves the item can tell that a step of ours stands on top of the item's own: it takes that step out first (one popstate) and only then goes on, so an
 * answer given in full screen leaves no entry behind and one X is still one X. The entry keeps the item's own `fyIndex` (the shell's overlay counts
 * steps by it), and the mark survives a reload.
 */
const MARK = 'fyFull';

type Entry = { readonly [key: string]: unknown } | null;

/** The entry the page stands on is full screen's own step. */
export const standsOnFullEntry = (): boolean => {
  const state = window.history.state as Entry;
  return state !== null && typeof state === 'object' && state[MARK] === true;
};

/** Pushes the marked entry: the item's own state, copied, plus the mark. */
export const pushFullEntry = (): void => {
  const state = window.history.state as Entry;
  window.history.pushState({ ...(state ?? {}), [MARK]: true }, '');
};

/** Goes on only after full screen's step is out of the stack: at once where none stands, else after ONE popstate. */
export const takeFullEntryOut = (then: () => void): void => {
  if (!standsOnFullEntry()) {
    then();
    return;
  }
  window.addEventListener('popstate', () => then(), { once: true });
  window.history.back();
};

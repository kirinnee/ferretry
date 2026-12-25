/**
 * THE LOOK OF THIS DEVICE, as the page sees it: one {@link LookStore} over this browser's storage, the sentence the person is
 * owed when a face ended, and the two functions Conversation's button calls (`chooseFace`, `undoFace`).
 *
 * `chooseFace` is for ONE caller: the **Use this look** button under a preview, from a person's press. Nothing in the app calls
 * it on mount, on reload, for an old chat, or because another device chose.
 */
import { useSyncExternalStore } from 'react';
import { type Look, type LookStorage, LookStore, type StartNote } from './look-store.ts';

const browserStorage = (): Storage | undefined => {
  try {
    return typeof globalThis.localStorage === 'undefined' ? undefined : globalThis.localStorage;
  } catch {
    // A privacy setting that makes even touching storage throw: the look then lives for this page only.
    return undefined;
  }
};

/** Storage read at the moment of each call, so a page whose storage appears later (a test's DOM) is not left without it. */
const lateStorage: LookStorage = {
  getItem: key => browserStorage()?.getItem(key) ?? null,
  setItem: (key, value) => {
    const storage = browserStorage();
    if (storage === undefined) throw new Error('no storage');
    storage.setItem(key, value);
  },
  removeItem: key => browserStorage()?.removeItem(key),
};

/** The number of this tab: in its session storage, so a reload keeps it and another window has its own. */
const TAB_KEY = 'fy.face.tab.v1';
let pageTab: string | undefined;
const tabNumber = (): string => {
  try {
    const kept = globalThis.sessionStorage?.getItem(TAB_KEY);
    if (kept !== null && kept !== undefined && kept !== '') return kept;
    const made = crypto.randomUUID().slice(0, 8);
    globalThis.sessionStorage?.setItem(TAB_KEY, made);
    return made;
  } catch {
    pageTab ??= crypto.randomUUID().slice(0, 8);
    return pageTab;
  }
};

/** The one store of this page. A test makes its own `LookStore` with a fake storage and clock. */
export const lookStore = new LookStore(lateStorage, () => Date.now(), tabNumber);

/** Why the app is in the Normal look although a face is kept, for the line that says so (and offers Try again). */
export type LookNotice =
  | { readonly kind: 'start'; readonly note: StartNote }
  | { readonly kind: 'ended'; readonly why: string; readonly words?: string }
  | { readonly kind: 'gone' }
  /** A person left the look by pressing Normal look: the line that offers the way back and the way to delete what is kept. */
  | { readonly kind: 'left' };

let notice: LookNotice | undefined;
const noticeListeners = new Set<() => void>();

const currentNotice = (): LookNotice | undefined => notice;

export function setNotice(next: LookNotice | undefined): void {
  notice = next;
  for (const listener of [...noticeListeners]) listener();
}

const subscribeNotice = (listener: () => void): (() => void) => {
  noticeListeners.add(listener);
  return () => void noticeListeners.delete(listener);
};

export const useLookNotice = (): LookNotice | undefined =>
  useSyncExternalStore(subscribeNotice, currentNotice, currentNotice);

const subscribeLook = (listener: () => void): (() => void) => lookStore.subscribe(listener);
const readLook = (): Look | undefined => lookStore.look();

/** The kept look, live. Compare by field: a new object is made on every read of a parsed value, so read through `useActiveFace`. */
export function useActiveFace(): string | undefined {
  return useSyncExternalStore(
    subscribeLook,
    () => lookStore.active(),
    () => undefined,
  );
}

/** The text of the face kept on this device, in use or not (for "Try again" and its name). */
export function useKeptFace(): string | undefined {
  return useSyncExternalStore(
    subscribeLook,
    () => readLook()?.file,
    () => undefined,
  );
}

/** Who says which computer is in front when a look is chosen: the layer of the app registers it. */
let computerNow: () => string | undefined = () => undefined;
export function setComputerReader(read: () => string | undefined): () => void {
  computerNow = read;
  return () => {
    computerNow = () => undefined;
  };
}

/** The look goes with the computer it came from: not in this device's list = taken away, and the line says so. */
export function dropIfComputerGone(paired: readonly string[]): void {
  if (lookStore.forgetIfGone(paired)) setNotice({ kind: 'gone' });
}

/** Pressed **Use this look**: this file is the front of the app on this device. Does nothing for a file the app cannot read. */
export function chooseFace(file: string): void {
  if (!lookStore.choose(file)) return;
  lookStore.keepComputer(computerNow());
  setNotice(undefined);
}

/** Pressed **Undo**: the face before, or the Normal look when there was none. */
export function undoFace(): void {
  lookStore.undo();
  setNotice(undefined);
}

/** In the session storage of THIS tab: the look was on the screen when the tab last said. A reload keeps it; another tab or window never has it. */
const SHOWN_KEY = 'fy.face.shown.v1';

/**
 * Deletes everything this device keeps of a look, all six names: the file and the computer it came from, the start mark and the count of
 * opens (local storage), and this tab's own number and "on the screen" flag (session storage).
 */
export function forgetLook(): void {
  lookStore.clear();
  try {
    globalThis.sessionStorage?.removeItem(SHOWN_KEY);
    globalThis.sessionStorage?.removeItem(TAB_KEY);
  } catch {
    // a browser that refuses storage keeps nothing here either
  }
}

/** The tab says whether the look is on its screen now (not away at another page of the app). */
export function noteShownInTab(on: boolean): void {
  try {
    if (on) globalThis.sessionStorage?.setItem(SHOWN_KEY, '1');
    else globalThis.sessionStorage?.removeItem(SHOWN_KEY);
  } catch {
    // a browser that refuses storage: a reload then opens the page it stands on, as for a link
  }
}

/**
 * Whether THIS page is a reload of a tab in which the look was on the screen: then the look is shown again, whatever page of the app the
 * reload stands on. A link, a notification and a hand-typed address are new navigations and never are (the page they open comes first).
 */
export function reloadShowsLook(): boolean {
  try {
    const entry = globalThis.performance?.getEntriesByType?.('navigation')?.[0] as
      | PerformanceNavigationTiming
      | undefined;
    return entry?.type === 'reload' && globalThis.sessionStorage?.getItem(SHOWN_KEY) === '1';
  } catch {
    return false;
  }
}

let started: ReturnType<LookStore['decideStart']> | undefined;
/** `/look` however the host spells it: with the app's own prefix or a closing slash. */
const isLookAddress = (path: string | undefined): boolean =>
  path === '/look' || path === '/look/' || path === '/app/look' || path === '/app/look/';

/**
 * The address the DOCUMENT was loaded with: the navigation entry of the browser does not change with pushState, and this module may be
 * evaluated (a late chunk) after the router has already moved on. The page's own location is the fallback.
 */
const loadedPath = (): string | undefined => {
  try {
    const entry = globalThis.performance?.getEntriesByType?.('navigation')?.[0];
    if (entry !== undefined) return new URL(entry.name).pathname;
  } catch {
    // fall through to the location
  }
  return globalThis.location?.pathname;
};

/**
 * What this page opened in, decided ONCE per page (a second call, a re-render or React's double render gets the same answer and
 * counts nothing twice). The sentence for a bad start is set here.
 */
export function startOfPage(pathname: string): ReturnType<LookStore['decideStart']> {
  if (started !== undefined) return started;
  // `/look` is the way back and must always work: the address the page was LOADED at counts, also when the router has already moved on.
  started = lookStore.decideStart(isLookAddress(loadedPath()) || isLookAddress(pathname) ? '/look' : pathname);
  // `/look` with a look KEPT shows the line that offers Try again, Dismiss and Remove this look: with the look off nothing else in the app
  // can delete its text. With nothing kept there is nothing to offer and no line.
  if (
    started.mode === 'normal' &&
    started.note !== undefined &&
    (started.note !== 'address' || lookStore.look() !== undefined)
  ) {
    notice = { kind: 'start', note: started.note };
  }
  return started;
}

/** For tests: the next call decides again. */
export function resetStartOfPage(): void {
  started = undefined;
  notice = undefined;
}

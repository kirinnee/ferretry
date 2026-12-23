import { parseReleaseManifest, RELEASE_MANIFEST_FILE } from '../release/manifest.ts';
import { APP_STORAGE } from '../storage/names.ts';

/**
 * WHETHER THIS SITE HAS A NEWER APP YET, for the page of a machine that is newer than the app (`machine-stop.ts`). A
 * machine can get its new build before the site has the app that goes with it; a reload then brings the same app again.
 * The site's list of files says which it is: it names every script the site serves, so a script this page runs that is
 * not on the list means the site has another app by now. The list is read here only as a hint: what a reload installs is
 * still decided by the service worker, which checks the signature.
 */
export type SiteApp =
  /** The site serves the app this page runs: a reload brings the same one. */
  | { readonly kind: 'same' }
  /** The site serves another app, built from `commit`: a reload gets it. */
  | { readonly kind: 'other'; readonly commit: string }
  /** No answer, or no list (a developer's own server): nothing is known. */
  | { readonly kind: 'unknown' };

export interface AppSite {
  look(): Promise<SiteApp>;
  /** Reloads for the app of `commit`, at most once in this tab: `false` when that was tried and this page came back. */
  reloadFor(commit: string): boolean;
}

/** How often the page looks while the new app is not there yet. */
export const LOOK_EVERY_MS = 30_000;

export interface AppSiteBrowser {
  readonly fetch: (url: string, init: { readonly cache: 'no-store' }) => Promise<Response>;
  /** The path of the module script this page was started with, `undefined` when there is none. */
  readonly script: () => string | undefined;
  readonly storage: () => Pick<Storage, 'getItem' | 'setItem'>;
  readonly reload: () => void;
}

export const appSite = (browser: AppSiteBrowser): AppSite => ({
  async look() {
    try {
      const script = browser.script();
      const answer = await browser.fetch(`/${RELEASE_MANIFEST_FILE}`, { cache: 'no-store' });
      const list = answer.ok ? parseReleaseManifest(new Uint8Array(await answer.arrayBuffer())) : null;
      if (script === undefined || list === null) return { kind: 'unknown' };
      return Object.hasOwn(list.files, script.replace(/^\//u, ''))
        ? { kind: 'same' }
        : { kind: 'other', commit: list.commit };
    } catch {
      return { kind: 'unknown' };
    }
  },
  reloadFor(commit) {
    try {
      const storage = browser.storage();
      if (storage.getItem(APP_STORAGE.reloadedFor) === commit) return false;
      storage.setItem(APP_STORAGE.reloadedFor, commit);
    } catch {
      return false; // Without the note a reload could repeat for ever; the button is still there.
    }
    browser.reload();
    return true;
  },
});

export const browserAppSite: AppSite = appSite({
  fetch: (url, init) => globalThis.fetch(url, init),
  script: () => {
    const source = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
    return source === undefined ? undefined : new URL(source, window.location.href).pathname;
  },
  storage: () => window.sessionStorage,
  reload: () => window.location.reload(),
});

/**
 * Looks now and then every {@link LOOK_EVERY_MS} until another app is there, and reloads for it. `onWaiting(true)` says
 * the site was asked and has no other app yet; an unanswered look changes nothing. Returns the stop.
 */
export function watchForNewerApp(
  site: AppSite,
  onWaiting: (waiting: boolean) => void,
  timer: { set(run: () => void, ms: number): unknown; clear(id: unknown): void } = {
    set: (run, ms) => setTimeout(run, ms),
    clear: id => clearTimeout(id as ReturnType<typeof setTimeout>),
  },
): () => void {
  let stopped = false;
  let next: unknown;
  const look = async (): Promise<void> => {
    const found = await site.look();
    if (stopped) return;
    if (found.kind === 'same') onWaiting(true);
    if (found.kind === 'other') {
      if (site.reloadFor(found.commit)) return;
      onWaiting(false);
    }
    next = timer.set(() => void look(), LOOK_EVERY_MS);
  };
  void look();
  return () => {
    stopped = true;
    timer.clear(next);
  };
}

import type { ReleaseRequestMessage } from '../release/keeper.ts';
import { APP_STORAGE } from '../storage/names.ts';

/**
 * WHETHER A RELOAD BRINGS ANOTHER APP, for the page of a machine that is newer than the app (`machine-stop.ts`). A
 * machine can get its new build before the site has the app that goes with it; a reload then brings the same app again.
 *
 * It asks the question itself: it reads the app's own page the way a reload would and looks which start script it names.
 * The service worker answers that read from the release it has verified and installed, exactly as it answers a page load
 * (`ReleaseKeeper.respond`); with no worker the site answers both. So a newer app the site has and the worker does not
 * (still installing, or refused) is rightly "the same app again". Nothing is decided here about what is trusted.
 */
export type SiteApp =
  /** A reload brings the app this page runs. */
  | { readonly kind: 'same' }
  /** A reload brings another app, the one started by `script`. */
  | { readonly kind: 'other'; readonly script: string }
  /** No answer, or a page that is not the app: nothing is known. */
  | { readonly kind: 'unknown' };

export interface AppSite {
  /** Ends by its own deadline, and at once when `left` aborts. Never throws. */
  look(left: AbortSignal): Promise<SiteApp>;
  /** Reloads for the app of `script`: once for one app, {@link MOST_OWN_RELOADS} times in this tab. `false`: not done. */
  reloadFor(script: string): boolean;
}

/** The page every address of the app is answered with (`public/_redirects`). */
const APP_PAGE = '/app/';
/** How often the page looks while the new app is not there yet. */
export const LOOK_EVERY_MS = 30_000;
/** The page is a few KB; a request that has not ended by then is no answer. */
const PAGE_DEADLINE_MS = 10_000;
const PAGE_MOST_BYTES = 1024 * 1024;
/** Installing a release downloads it, so the worker gets longer. Its work goes on behind a look that gave up. */
const WORKER_DEADLINE_MS = 60_000;
/**
 * How long a person who pressed Reload waits for the new app before the page is loaded all the same. Fetching one takes 1 s on a fast line, 6 s at
 * 8 Mbit/s and 14 s at 1.6 Mbit/s; the worker's answer ends the wait at once.
 */
export const NEWEST_WAIT_MS = 25_000;
/** A site whose page keeps changing may not keep this tab reloading; the button still works. */
export const MOST_OWN_RELOADS = 3;

/** One message to the worker, with the port its answer comes back on. */
export type AskWorker = (message: ReleaseRequestMessage, port: MessagePort) => void;

/** This site's own page and nothing else: no cache, no credentials, and a redirect (to anywhere) is a failure. */
interface PageRequest {
  readonly cache: 'no-store';
  readonly credentials: 'omit';
  readonly redirect: 'error';
  readonly signal: AbortSignal;
}

export interface AppSiteBrowser {
  readonly fetch: (url: string, init: PageRequest) => Promise<Response>;
  /** The path of the module script this page was started with, `undefined` when there is none. */
  readonly script: () => string | undefined;
  /**
   * The worker that will answer a reload, `undefined` when there is none. `answersUs` is false on a page that was loaded
   * past its worker (a hard reload): what we read then comes from the site, and is not what the next load gets.
   */
  readonly worker: () => Promise<{ readonly ask: AskWorker; readonly answersUs: boolean } | undefined>;
  readonly storage: () => Pick<Storage, 'getItem' | 'setItem'>;
  readonly reload: () => void;
}

/** `work`, or `undefined` when it failed, took longer than `ms`, or the page was left. Its signal aborts in both cases. */
async function within<T>(
  ms: number,
  left: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  // Not `AbortSignal.any`: an iOS before 17.4 has none.
  const bounded = new AbortController();
  let end = (): void => undefined;
  const ended = new Promise<undefined>(resolve => {
    end = () => {
      bounded.abort();
      resolve(undefined);
    };
  });
  if (left.aborted) return undefined;
  const timer = setTimeout(end, ms);
  left.addEventListener('abort', end, { once: true });
  try {
    return await Promise.race([work(bounded.signal).catch(() => undefined), ended]);
  } finally {
    clearTimeout(timer);
    left.removeEventListener('abort', end);
  }
}

async function readAtMost(answer: Response, most: number): Promise<Uint8Array | undefined> {
  const reader = answer.body?.getReader();
  if (reader === undefined) return undefined;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > most) {
      await reader.cancel();
      return undefined;
    }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
}

/** Has the worker check the site and install what is new. Its answer is not needed: the page it then serves is the answer. */
const checked = async (ask: AskWorker, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) return;
  await new Promise<void>(resolve => {
    const channel = new MessageChannel();
    signal.addEventListener('abort', () => channel.port1.close(), { once: true });
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    ask({ type: 'fy-release-check' }, channel.port2);
  });
};

/** The path of the module script an app page starts, or `undefined` for a page that starts none. */
const startScript = (page: string): string | undefined => {
  for (const [tag] of page.matchAll(/<script\b[^>]*>/giu))
    if (/\btype="module"/iu.test(tag)) return /\bsrc="(\/[^"/][^"]*)"/iu.exec(tag)?.[1];
  return undefined;
};

const triedIn = (storage: Pick<Storage, 'getItem'>): readonly string[] =>
  (storage.getItem(APP_STORAGE.reloadedFor) ?? '').split(' ').filter(script => script !== '');

export const appSite = (browser: AppSiteBrowser): AppSite => ({
  async look(left) {
    const own = browser.script();
    if (own === undefined) return { kind: 'unknown' };
    const found = await within(PAGE_DEADLINE_MS, left, async () => ({ worker: await browser.worker() }));
    if (found === undefined || found.worker?.answersUs === false) return { kind: 'unknown' };
    const { worker } = found;
    // A check that failed or outlasted its time changes nothing: the page the worker serves now is still the answer.
    if (worker !== undefined) await within(WORKER_DEADLINE_MS, left, async signal => await checked(worker.ask, signal));
    const page = await within(PAGE_DEADLINE_MS, left, async signal => {
      const request = { cache: 'no-store', credentials: 'omit', redirect: 'error', signal } as const;
      const answer = await browser.fetch(APP_PAGE, request);
      return answer.ok ? await readAtMost(answer, PAGE_MOST_BYTES) : undefined;
    });
    const script = page === undefined ? undefined : startScript(new TextDecoder().decode(page));
    if (script === undefined) return { kind: 'unknown' };
    return script === own ? { kind: 'same' } : { kind: 'other', script };
  },
  reloadFor(script) {
    try {
      const storage = browser.storage();
      const tried = triedIn(storage);
      if (tried.includes(script) || tried.length >= MOST_OWN_RELOADS) return false;
      storage.setItem(APP_STORAGE.reloadedFor, [...tried, script].join(' '));
    } catch {
      return false; // Without the note a reload could repeat for ever; the button is still there.
    }
    browser.reload();
    return true;
  },
});

const thisBrowser: AppSiteBrowser = {
  fetch: (url, init) => globalThis.fetch(url, init),
  script: () => {
    const source = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
    return source === undefined ? undefined : new URL(source, window.location.href).pathname;
  },
  worker: async () => {
    const container = globalThis.navigator?.serviceWorker;
    const worker = (await container?.getRegistration())?.active;
    return worker == null
      ? undefined
      : { ask: (message, port) => worker.postMessage(message, [port]), answersUs: container.controller !== null };
  },
  storage: () => window.sessionStorage,
  reload: () => window.location.reload(),
};

export const browserAppSite: AppSite = appSite(thisBrowser);

/**
 * THE PRESS ON A RELOAD THAT PROMISES THE NEW APP. The worker answers a plain load from the release it holds and lets it wait for a newer
 * one only when the site was not asked lately (`RELEASE_RECENT_CHECK_MS`), so a plain reload soon after a release brings the old app again.
 * Here the worker looks and installs first, then the page is loaded: at the latest after `ms`, and also when nothing could be asked.
 */
export async function reloadForNewest(
  browser: Pick<AppSiteBrowser, 'worker' | 'reload'> = thisBrowser,
  ms: number = NEWEST_WAIT_MS,
): Promise<void> {
  await within(ms, new AbortController().signal, async signal => {
    const worker = await browser.worker();
    // Also one this page was loaded past (`answersUs`): it answers the next load.
    if (worker !== undefined) await checked(worker.ask, signal);
  });
  browser.reload();
}

/**
 * What the page may say. `unknown`: nothing is known (not asked yet, no answer, or another app that a reload did not
 * bring). `not-yet`: a reload brings this same app. `still-not-yet`: the same, just now, because the person pressed.
 */
export type NewerApp = 'unknown' | 'not-yet' | 'still-not-yet';

export interface NewerAppWatch {
  /** Looks at once; a look that is already running answers for this press too. */
  lookNow(): void;
  stop(): void;
}

export interface WatchTimer {
  set(run: () => void, ms: number): unknown;
  clear(id: unknown): void;
}

/**
 * Looks now and then every {@link LOOK_EVERY_MS}, and reloads when a reload brings another app. One look
 * without an answer keeps the last word; a second one in a row takes it back, for by then it is no longer known.
 */
export function watchForNewerApp(
  site: AppSite,
  tell: (known: NewerApp) => void,
  timer: WatchTimer = { set: (run, ms) => setTimeout(run, ms), clear: id => clearTimeout(id as number) },
): NewerAppWatch {
  const left = new AbortController();
  let next: unknown;
  let looking = false;
  let pressed = false;
  let unanswered = 0;
  const look = async (): Promise<void> => {
    if (looking || left.signal.aborted) return;
    looking = true;
    timer.clear(next);
    const found = await site.look(left.signal);
    looking = false;
    if (left.signal.aborted) return;
    unanswered = found.kind === 'unknown' ? unanswered + 1 : 0;
    if (found.kind === 'same') tell(pressed ? 'still-not-yet' : 'not-yet');
    else if (found.kind === 'other') {
      if (site.reloadFor(found.script)) return;
      tell('unknown');
    } else if (pressed || unanswered > 1) tell('unknown');
    pressed = false;
    next = timer.set(() => void look(), LOOK_EVERY_MS);
  };
  void look();
  return {
    lookNow: () => {
      pressed = true;
      void look();
    },
    stop: () => {
      left.abort();
      timer.clear(next);
    },
  };
}

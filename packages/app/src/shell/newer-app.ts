import { parseReleaseReply, type ReleaseRequestMessage } from '../release/keeper.ts';
import { parseReleaseManifest, RELEASE_MANIFEST_FILE } from '../release/manifest.ts';
import { APP_STORAGE } from '../storage/names.ts';

/**
 * WHETHER THIS SITE HAS A NEWER APP YET, for the page of a machine that is newer than the app (`machine-stop.ts`). A
 * machine can get its new build before the site has the app that goes with it; a reload then brings the same app again.
 *
 * Two questions, because the list is only a hint. The site's list of files names every script the site serves, so a
 * start script of ours that is not on it means the site has another app. Whether a RELOAD brings that app is the service
 * worker's word alone: its own check verifies the signature, installs the release and only then answers.
 */
export type SiteApp =
  /** The site serves the app this page runs: a reload brings the same one. */
  | { readonly kind: 'same' }
  /** The site serves another app; `ready` when a reload is sure to bring it (installed by the worker, or no worker). */
  | { readonly kind: 'other'; readonly commit: string; readonly ready: boolean }
  /** No answer, or no list (a developer's own server): nothing is known. */
  | { readonly kind: 'unknown' };

export interface AppSite {
  /** Ends by its own deadline, and at once when `left` aborts. Never throws. */
  look(left: AbortSignal): Promise<SiteApp>;
  /** Reloads for the app of `commit`: once for one release, {@link MOST_OWN_RELOADS} times in this tab. `false`: not done. */
  reloadFor(commit: string): boolean;
}

/** How often the page looks while the new app is not there yet. */
export const LOOK_EVERY_MS = 30_000;
/** The list is about 60 KB; a request that has not ended by then is no answer. */
export const LIST_DEADLINE_MS = 10_000;
const LIST_MOST_BYTES = 2 * 1024 * 1024;
/** Installing a release downloads it, so the worker gets longer. Its work goes on behind a look that gave up. */
export const WORKER_DEADLINE_MS = 60_000;
/** A site whose list keeps changing may not keep this tab reloading; the button still works. */
export const MOST_OWN_RELOADS = 3;

/** One message to the worker, with the port its answer comes back on. */
export type AskWorker = (message: ReleaseRequestMessage, port: MessagePort) => void;

/** This site's own file and nothing else: no cache, no credentials, and a redirect (to anywhere) is a failure. */
export interface ListRequest {
  readonly cache: 'no-store';
  readonly credentials: 'omit';
  readonly redirect: 'error';
  readonly signal: AbortSignal;
}

export interface AppSiteBrowser {
  readonly fetch: (url: string, init: ListRequest) => Promise<Response>;
  /** The path of the module script this page was started with, `undefined` when there is none. */
  readonly script: () => string | undefined;
  /**
   * The worker that will answer a reload, `undefined` when there is none and a reload reads the site itself. Asked of the
   * REGISTRATION: a page loaded past its worker (a hard reload) has no controller, and its next load has one again.
   */
  readonly worker: () => Promise<AskWorker | undefined>;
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

const reloadBringsIt = async (browser: AppSiteBrowser, signal: AbortSignal): Promise<boolean> => {
  const ask = await browser.worker();
  if (ask === undefined) return true;
  return await new Promise(resolve => {
    const channel = new MessageChannel();
    signal.addEventListener('abort', () => channel.port1.close(), { once: true });
    channel.port1.onmessage = event => {
      channel.port1.close();
      const reply = parseReleaseReply(event.data);
      const status = reply?.type === 'fy-release-outcome' ? reply.outcome?.status : undefined;
      // The two answers that mean "what I serve IS what the site has now, and its signature is good".
      resolve(status === 'current' || status === 'updated');
    };
    ask({ type: 'fy-release-check' }, channel.port2);
  });
};

const triedIn = (storage: Pick<Storage, 'getItem'>): readonly string[] =>
  (storage.getItem(APP_STORAGE.reloadedFor) ?? '').split(' ').filter(commit => commit !== '');

export const appSite = (browser: AppSiteBrowser): AppSite => ({
  async look(left) {
    const script = browser.script();
    const bytes = await within(LIST_DEADLINE_MS, left, async signal => {
      const answer = await browser.fetch(`/${RELEASE_MANIFEST_FILE}`, {
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal,
      });
      return answer.ok ? await readAtMost(answer, LIST_MOST_BYTES) : undefined;
    });
    const list = bytes === undefined ? null : parseReleaseManifest(bytes);
    if (script === undefined || list === null) return { kind: 'unknown' };
    if (Object.hasOwn(list.files, script.replace(/^\//u, ''))) return { kind: 'same' };
    const ready =
      (await within(WORKER_DEADLINE_MS, left, async signal => await reloadBringsIt(browser, signal))) === true;
    return { kind: 'other', commit: list.commit, ready };
  },
  reloadFor(commit) {
    try {
      const storage = browser.storage();
      const tried = triedIn(storage);
      if (tried.includes(commit) || tried.length >= MOST_OWN_RELOADS) return false;
      storage.setItem(APP_STORAGE.reloadedFor, [...tried, commit].join(' '));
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
  worker: async () => {
    const worker = (await globalThis.navigator?.serviceWorker?.getRegistration())?.active;
    return worker == null ? undefined : (message, port) => worker.postMessage(message, [port]);
  },
  storage: () => window.sessionStorage,
  reload: () => window.location.reload(),
});

/**
 * What the page may say. `unknown`: nothing is known (not asked yet, no answer, or another app that a reload did not
 * bring). `not-yet`: the site still has this app. `still-not-yet`: the same, just now, because the person pressed.
 */
export type NewerApp = 'unknown' | 'not-yet' | 'still-not-yet';

export interface NewerAppWatch {
  /** Looks at once; nothing when a look is already running. */
  lookNow(): void;
  stop(): void;
}

export interface WatchTimer {
  set(run: () => void, ms: number): unknown;
  clear(id: unknown): void;
}

/**
 * Looks now and then every {@link LOOK_EVERY_MS}, and reloads when a reload is sure to bring another app. One look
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
  let unanswered = 0;
  const look = async (pressed: boolean): Promise<void> => {
    if (looking || left.signal.aborted) return;
    looking = true;
    timer.clear(next);
    const found = await site.look(left.signal);
    looking = false;
    if (left.signal.aborted) return;
    unanswered = found.kind === 'unknown' ? unanswered + 1 : 0;
    if (found.kind === 'same') tell(pressed ? 'still-not-yet' : 'not-yet');
    else if (found.kind === 'other') {
      if (found.ready && site.reloadFor(found.commit)) return;
      tell('unknown');
    } else if (pressed || unanswered > 1) tell('unknown');
    next = timer.set(() => void look(false), LOOK_EVERY_MS);
  };
  void look(false);
  return {
    lookNow: () => void look(true),
    stop: () => {
      left.abort();
      timer.clear(next);
    },
  };
}

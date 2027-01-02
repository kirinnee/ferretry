import { PasswordWindows } from './password-windows.ts';
import { cdpOf, pageSession } from './adapters/page-cdp.ts';
import { ThrowawayContexts } from './throwaway-contexts.ts';
import { inputLocatorOf } from './adapters/input-locator.ts';
import { cssPixelSession } from './css-pixel-session.ts';
/**
 * The machine's agent-browser worker: a PROCESS of its own (lead decision, port-browsers r1 — today's
 * `bin/browser-worker.ts`), because Playwright's CDP WebSocket upgrade never completes under Bun's `node:http`
 * (`rebuild-ref scripts/release/compile-executable.ts:10-17`). The daemon half starts it through `kernel.spawn` —
 * Node over this file in a source checkout, the compiled worker beside the daemon in a build — and speaks today's
 * worker protocol over its pipes: one JSON request line on stdin, one JSON record line on stdout.
 *
 * The daemon leases and launches ONE Chrome over the machine's dedicated agent profile, and this process drives only
 * that Chrome, by the transport the daemon chose: `pipe` — the other ends of Chrome's DevTools pipe, handed over as
 * fds 3 (requests to Chrome) and 4 (replies and events from it), which nobody else on the host holds and which take
 * Chrome down with this process — or the loopback CDP endpoint URL Chrome listens on. Its arguments are the endpoint
 * and, optionally, the directory downloads are staged in. (GAP: the kernel cannot yet hand Chrome's pipe ends to a
 * second child, so the daemon refuses a pipe launch; this side is kept as today's.)
 *
 * THERE IS NO ACTIVE TAB. Every request that touches a page names it (`pageId`), every input — a
 * person's or an agent's — is dispatched to that page's own CDP session, and every screencast is
 * pinned to one page. So a person typing into one tab and an agent driving another never cross: the
 * person's keystrokes cannot land in the agent's page, and the agent's work never moves the person's
 * view. Requests on DIFFERENT pages run concurrently; requests on one page run in order; input is
 * never queued behind a slow page load.
 *
 * Each page opens in its OWN WINDOW, in the background, because Chrome only renders — and only
 * screencasts — a tab that is visible in its window: two tabs sharing a window could not both stream.
 * An INCOGNITO page gets its own cookies and storage in a browser context closed with the page.
 */
import { closeSync } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { createInterface } from 'node:readline';
import {
  BROWSER_MODIFIERS,
  cappedBrowserScale,
  type BrowserModifier,
  type BrowserMouseButton,
  type BrowserTarget,
} from '../../contract/wire/target.ts';
import type { BrowserInputEvent } from '../../contract/wire/browser.ts';
import { BrowserPageLifecycleRequestSchema } from '../../contract/wire/page-lifecycle.ts';
import { signOutBlockPatterns, signOutRefusal, signOutSiteOf } from '../pages/sign-out-urls.ts';
import {
  type Browser,
  type BrowserContext,
  type CDPSession,
  chromium as stockChromium,
  type Page,
  type WebSocket,
} from 'playwright-core';
import { CDP_PIPE_ENDPOINT, CDP_PIPE_FROM_CHROME_FD, CDP_PIPE_TO_CHROME_FD, CdpPipeTransport } from './cdp-pipe.ts';
import {
  BLANK_BODY_CHARS,
  isChallengedSubresource,
  recogniseBrowserChallenge,
  SubresourceChallenges,
} from '../challenges/recognise.ts';
import { ContextClipboardHelper, readClipboardOf } from './clipboard-read.ts';
import { copyPageOf } from './adapters/copy-page.ts';
import { readCopyElement } from './copy-read.ts';
import { DownloadStage } from './download-stage.ts';
import {
  describeInputDocument,
  type InputablePage,
  type InputCdpSession,
  InputFrameSessions,
  type InputSubject,
} from '../target/lib/fields.ts';
import { NavigationLedger, type NavigationSource, NavigationTotalsLedger } from '../target/lib/navigation-evidence.ts';
import { watchNavigationDocuments } from './navigation-documents.ts';
import type { PairingScreenState } from '../target/lib/pairing-screen.ts';
import { type InputWorkerPages, isInputMethod, serveInputMethod } from '../target/lib/worker-serve.ts';
import {
  browserElementParam,
  browserTargetParam,
  clickOn,
  printPdf,
  readPage,
  typeInto,
  uploadFiles,
} from '../pages/page-acts.ts';
import {
  ConsoleLog,
  NetworkLog,
  PageDialogs,
  PageEmulation,
  runLifecycleRequest,
  type WaitablePage,
} from './adapters/page-lifecycle.ts';
import { runPageScript } from './adapters/page-script.ts';
import { askChromeToClose } from './ask-chrome-to-close.ts';
import { disablePasskeys } from './passkeys.ts';
import { type PointerPosition, pointerAfter, pointerSequence } from '../pages/pointer.ts';
import { type PointerPage, performPointerAct, pointerActParam } from '../pages/pointer-acts.ts';
import type { PushNumberPage } from '../challenges/push-number-read.ts';
import { readFaviconVia } from './adapters/favicon-read.ts';
import type { SeenIcons } from './adapters/favicon-seen.ts';
import { ChromeIconStore, iconSourceFor } from './adapters/favicon-store.ts';
import { openIconWatch } from './adapters/favicon-watch.ts';
import { FaviconCache, type FaviconReading, iconOfPage } from './favicon.ts';
import { PageChangeAnnouncer } from './page-change.ts';
import { TARGET_POLL_MS, TargetWatch } from './target-watch.ts';
import { inspectedAround } from './capture/around.ts';
import { BrowserCapture, withheldPageStatus } from './capture/index.ts';
import { castMsParam } from './ack-pacer.ts';
import { PassingRuns, passesOver } from './passing-input.ts';
import { PageDocuments } from './page-documents.ts';
import { ELSEWHERE_ENVIRONMENT, refusedElsewhere, UNDER_A_YES, type WorkerMethod } from './elsewhere.ts';
import { workerFailure } from './refusals.ts';
import { Screencasts } from './screencasts.ts';
import { browserPageId } from '../pages/page-id.ts';

const endpoint = process.argv[2];
/** This worker drives a stealth identity's Chrome (`STEALTH_WORKER_ENVIRONMENT` in `client.ts`): patchright-core, with no `Runtime.enable`. */
const STEALTH = process.env.FY_BROWSER_WORKER_STEALTH === '1';
/** This worker runs on a computer that is not the daemon's: what may be asked of it is decided here (elsewhere.ts). */
const ROAD = process.env[ELSEWHERE_ENVIRONMENT];
const ELSEWHERE = ROAD !== undefined;
/** Before every page id this worker mints: empty for the default identity (its ids are what they always were), `<identity>-` for another's. */
const PAGE_PREFIX = process.env.FY_BROWSER_PAGE_PREFIX ?? '';
/** Chrome's own icon store, in this identity's profile (the worker serves one Chrome, so one profile): absent without the variable. */
const chromeIcons = new ChromeIconStore(process.env.FY_BROWSER_PROFILE);
/** What a stealth page's console log says first: the page's console cannot be read without the DevTools domain a page can detect. */
export const STEALTH_CONSOLE_NOTE =
  'the page console is not captured in a stealth browser: reading it needs the DevTools Runtime domain, which sites detect';
function newConsoleLog(page: Page): ConsoleLog {
  const log = new ConsoleLog(text => capture.masks(page).text(text));
  if (STEALTH) log.add('warning', STEALTH_CONSOLE_NOTE);
  return log;
}
function newNetworkLog(page: Page): NetworkLog {
  return new NetworkLog(
    Date.now,
    text => capture.masks(page).text(text),
    async () => await capture.inspect([page]),
    text => capture.masks(page).queryAllowed(text),
  );
}
/** Where downloads and PDFs are staged for the daemon; without it the worker stages nothing. */
const stageDirectory = process.argv[3];
const downloads = new DownloadStage({
  directory: stageDirectory,
  disk: {
    mkdirp: async directory => void (await mkdir(directory, { recursive: true, mode: 0o700 })),
    size: async file => (await stat(file)).size,
    remove: async file => await rm(file, { force: true }),
    write: async (file, bytes) => await writeFile(file, bytes, { mode: 0o600 }),
  },
  now: () => Date.now(),
  sleep: async milliseconds => await new Promise(resolve => setTimeout(resolve, milliseconds)),
});
const MAX_PAGES = 200;
const DEFAULT_VIEWPORT: Viewport = { width: 1280, height: 800 };
const MAX_ERROR_CHARS = 200;
const MAX_SCREENSHOT_CHARS = 24 * 1024 * 1024;
const MAX_URL_CHARS = 4_096;
/** How long the DevTools handshake over the pipe may take: a cold Chrome is still starting when it begins. */
const CONNECT_TIMEOUT_MS = 20_000;
const MAX_TITLE_CHARS = 500;
const TARGET_WAIT_MS = 10_000;

type Request = { readonly id: number; readonly method: string; readonly params: Readonly<Record<string, unknown>> };
type PageState = { readonly state: 'ready' | 'loading' | 'error'; readonly error?: string };
/** The size a page is laid out at, in CSS pixels, and (when above 1) how many device pixels each of them is drawn with. */
type Viewport = { width: number; height: number; scale?: number };

let browser: Browser | undefined;
let context: BrowserContext | undefined;
let browserSession: CDPSession | undefined;
let pageSerial = 0;
const pageIds = new WeakMap<Page, string>();
const pageStates = new WeakMap<Page, PageState>();
const openers = new WeakMap<Page, string>();
const targets = new WeakMap<Page, Promise<string>>();
/** Throwaway contexts (an incognito page's own; a secure ferret's one), each discarded with its last page (throwaway-contexts.ts). */
const throwaway = new ThrowawayContexts<Page, BrowserContext>(
  async () => {
    if (!browser) throw new Error('the browser is not connected');
    return await browser.newContext({ viewport: null });
  },
  popup => registerPage(popup),
);
/** Worker-private helper pages never become tools, tabs, listings or captures. */
const privateContexts = new WeakSet<BrowserContext>();
const queues = new Map<string, Promise<unknown>>();
const viewports = new Map<string, Viewport>();
/** Where the person's pointer last was on each page, so a bare press can be preceded by its arrival. */
const pointers = new Map<string, PointerPosition>();
const passing = new PassingRuns();
let global: Promise<unknown> = Promise.resolve();
/** What each page is holding, logging and emulating — all of it forgotten with the page. */
const dialogs = new PageDialogs();
const consoles = new Map<string, ConsoleLog>();
const networks = new Map<string, NetworkLog>();
/** Script and stylesheet loads answered with a challenge, per page, for the page's current document. */
const subresourceChallenges = new Map<string, SubresourceChallenges>();
const emulations = new Map<string, PageEmulation>();
/** Which DevTools session owns each frame the input bridge has looked at, per page. */
const inputSessions = new Map<string, InputFrameSessions>();
/** The last title a page answered with: `page.title()` hangs while a dialog is open. */
const titles = new WeakMap<Page, string>();
const TITLE_WAIT_MS = 750;
/** The acts that can be stuck behind a dialog the page opened. */
const DIALOG_RACED = new Set([
  'navigate',
  'click',
  'type',
  'read',
  'screenshot',
  'back',
  'forward',
  'reload',
  'evaluate',
]);

const capture = new BrowserCapture(
  pageSession,
  async () => {
    if (!browser) throw new Error('the browser is not connected');
    const own = await browser.newContext({ viewport: null, serviceWorkers: 'block' });
    privateContexts.add(own);
    await own.route('**/*', route => route.abort());
    return await own.newPage();
  },
  (work, milliseconds = 2000) => within(milliseconds, work),
  () => Date.now(),
  async milliseconds => await new Promise(resolve => setTimeout(resolve, milliseconds)),
  page => viewports.get(pageId(page))?.scale ?? 1,
);

const documents = new PageDocuments(Date.now);
const casts = new Screencasts({
  documents,
  now: Date.now,
  timers: { set: setTimeout, clear: clearTimeout },
  capture,
  id: pageId,
  session: pageSession,
  viewport: id => viewports.get(id) ?? DEFAULT_VIEWPORT,
  applyViewport,
  queue: queued,
  send,
});

/**
 * Chrome's DevTools pipe on fds 3 and 4, as the transport Playwright's `connectOverCDP` takes (today's): Node reads
 * them as sockets; under Bun (the compiled worker) `Bun.file(fd)` waits on the non-blocking ends properly.
 */
function chromePipe(): CdpPipeTransport {
  return typeof globalThis.Bun === 'undefined' ? nodeChromePipe() : bunChromePipe();
}

/** One message, one task: what Playwright does with its own connections (cdp-pipe.ts). */
const nextTask = (run: () => void): void => void setImmediate(run);

function nodeChromePipe(): CdpPipeTransport {
  const toChrome = new Socket({ fd: CDP_PIPE_TO_CHROME_FD, readable: false, writable: true });
  const fromChrome = new Socket({ fd: CDP_PIPE_FROM_CHROME_FD, readable: true, writable: false });
  const transport = new CdpPipeTransport(
    {
      write: bytes => void toChrome.write(bytes),
      close: () => void toChrome.end(() => toChrome.destroy()),
    },
    nextTask,
  );
  // A write that fails means Chrome is gone, and the read side reports that end.
  toChrome.on('error', () => undefined);
  fromChrome.on('data', (chunk: Buffer) => transport.receive(chunk));
  fromChrome.on('end', () => transport.ended());
  fromChrome.on('error', error => transport.ended(safeError(error)));
  return transport;
}

/** Neither `Bun.file` reader nor writer closes a descriptor it did not open, so closing fd 3 is explicit. */
function bunChromePipe(): CdpPipeTransport {
  const toChrome = Bun.file(CDP_PIPE_TO_CHROME_FD).writer();
  const transport = new CdpPipeTransport(
    {
      write: bytes => {
        toChrome.write(bytes);
        void toChrome.flush();
      },
      close: () => {
        void Promise.resolve(toChrome.end())
          .catch(() => undefined)
          .finally(() => closeSync(CDP_PIPE_TO_CHROME_FD));
      },
    },
    nextTask,
  );
  void (async () => {
    try {
      for await (const chunk of Bun.file(CDP_PIPE_FROM_CHROME_FD).stream()) transport.receive(chunk);
      transport.ended();
    } catch (error) {
      transport.ended(safeError(error));
    }
  })();
  return transport;
}

function send(record: unknown): void {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

/** Tells the daemon a page's title, address or icon may have moved (page-change.ts): a wake-up, at most about twice a second per page. */
const pageChanges = new PageChangeAnnouncer(pageId => send({ type: 'page-changed', pageId }), {
  // A clock that never goes back: a wall clock set back an hour would hold a waiting page's record for an hour.
  now: () => performance.now(),
  after: (delayMs, action) => {
    const timer = setTimeout(action, delayMs);
    return () => clearTimeout(timer);
  },
});
/** The pages by their DevTools target id, so a title or address change seen in Chrome reaches the page it belongs to. */
const pagesByTarget = new Map<string, Page>();

function safeError(error: unknown, page?: Page): string {
  const message = error instanceof Error ? error.message : String(error);
  try {
    return (
      (page ? capture.masks(page).text(message) : message).split(/\r?\n|\r/, 1)[0]?.slice(0, MAX_ERROR_CHARS) ||
      'unknown error'
    );
  } catch {
    return 'browser capture masks are unavailable';
  }
}

/** Runs work in order behind everything else queued under the same key. */
function queued<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = key === '' ? global : (queues.get(key) ?? Promise.resolve());
  const result = previous.then(work, work);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  if (key === '') global = settled;
  else {
    queues.set(key, settled);
    void settled.then(() => {
      if (queues.get(key) === settled) queues.delete(key);
    });
  }
  return result;
}

function requireContext(): BrowserContext {
  if (!context) throw new Error('Chrome exposed no persistent browser context');
  return context;
}

function pageId(page: Page): string {
  const known = pageIds.get(page);
  if (known) return known;
  const id = browserPageId(PAGE_PREFIX, ++pageSerial);
  pageIds.set(page, id);
  return id;
}

function setPageState(page: Page, state: PageState['state'], error?: unknown): void {
  const raw = error instanceof Error ? error.message : String(error);
  pageStates.set(page, {
    state,
    ...(error === undefined
      ? {}
      : { error: raw.length > MAX_ERROR_CHARS ? 'page error withheld: exceeds the safe capture limit' : raw }),
  });
}

function logOf<T>(logs: Map<string, T>, key: string, make: () => T): T {
  let log = logs.get(key);
  if (log === undefined) {
    log = make();
    logs.set(key, log);
  }
  return log;
}

/** Listeners that only ever record: a failure in one must not become a failure of the page. */
function watch(page: Page, key: string): void {
  const guarded =
    <A extends unknown[]>(handler: (...args: A) => void) =>
    (...args: A): void => {
      try {
        handler(...args);
      } catch {}
    };
  page.on(
    'dialog',
    guarded(dialog => dialogs.hold(key, dialog)),
  );
  page.on(
    'console',
    guarded(message =>
      logOf(consoles, key, () => newConsoleLog(page)).add(message.type(), message.text(), message.location()),
    ),
  );
  page.on(
    'pageerror',
    guarded(error => logOf(consoles, key, () => newConsoleLog(page)).add('error', error.message)),
  );
  page.on(
    'request',
    guarded(request => logOf(networks, key, () => newNetworkLog(page)).started(request)),
  );
  page.on(
    'response',
    guarded(response => logOf(networks, key, () => newNetworkLog(page)).responded(response.request(), response)),
  );
  // What Chrome fetched for the page's own tab icon is read from its own DevTools record (favicon-seen.ts) on a session of its own
  // (favicon-watch.ts: network emulation's bare Network.enable must not lift its buffer cap); the worker asks the network for nothing.
  void openIconWatch(page.context(), page, () => {
    // Chrome has just finished fetching an icon for this document: look again at once, and say so.
    faviconCaches.get(page)?.expire();
    pageChanges.note(key);
  })
    .then(seen => void seenIcons.set(page, seen))
    .catch(() => undefined);
  page.on(
    'response',
    guarded(response => {
      const request = response.request();
      const answer = { type: request.resourceType(), status: response.status(), headers: response.headers() };
      if (isChallengedSubresource(answer))
        logOf(subresourceChallenges, key, () => new SubresourceChallenges()).observe(
          request.url(),
          page.mainFrame().url(),
        );
    }),
  );
  // The record belongs to the COMMITTED document: a navigation only says what it asks for, and the record is cleared
  // when the main frame commits it — never for one that does not (an HTTP 204) or a same-document change.
  page.on(
    'request',
    guarded(request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame())
        logOf(subresourceChallenges, key, () => new SubresourceChallenges()).navigating(
          request.url(),
          request.redirectedFrom() !== null,
        );
    }),
  );
  page.on(
    'framenavigated',
    guarded(frame => {
      if (frame === page.mainFrame()) subresourceChallenges.get(key)?.committed(frame.url());
    }),
  );
  page.on(
    'requestfinished',
    guarded(
      request =>
        void logOf(networks, key, () => newNetworkLog(page))
          .finished(request)
          .catch(() => undefined),
    ),
  );
  page.on(
    'requestfailed',
    guarded(request =>
      logOf(networks, key, () => newNetworkLog(page)).failed(request, request.failure()?.errorText ?? 'request failed'),
    ),
  );
}

/** The agent browser's clipboard, read only here: a context of the worker's own that no tool can name (clipboard-read.ts). */
const clipboard = new ContextClipboardHelper(async () => {
  if (!browser) throw new Error('the browser is not connected');
  const own = await browser.newContext({ viewport: null });
  privateContexts.add(own);
  return own as never;
});

/** Lets a page write the clipboard for its own origin, as Chrome does; never read, never another origin. */
async function allowClipboardWrite(page: Page): Promise<void> {
  if (ROAD === UNDER_A_YES) return;
  try {
    const { protocol, origin } = new URL(page.url());
    if (protocol !== 'https:' && protocol !== 'http:') return;
    await page.context().grantPermissions(['clipboard-write'], { origin });
  } catch {
    // A page that cannot be granted it keeps Chrome's own rule (a click may still write).
  }
}

/**
 * Starts the page's navigation ledger. DevTools' own frame events feed it, and so do Playwright's for the frames that run in
 * another process (which the page's own session does not report); both only ever move its count forward. A page that
 * cannot be watched is a ledger that says it could not read where the page is (an origin nobody can match).
 */
function watchNavigation(page: Page): void {
  const ledger = new NavigationLedger(() => Date.now(), navigationTotals);
  navigationLedgers.set(page, ledger);
  watchNavigationDocuments(page, ledger);
  void pageSession(page)
    .then(async session => await ledger.attach(session as unknown as NavigationSource))
    .catch(() => ledger.lose());
}

/** A ledger that has seen nothing and says so: a page registered through no path this worker knows. */
function unwatched(): NavigationLedger {
  const ledger = new NavigationLedger(() => Date.now(), navigationTotals);
  ledger.lose();
  return ledger;
}

function registerPage(page: Page): void {
  if (privateContexts.has(page.context())) return;
  if (pageIds.has(page)) return;
  const key = pageId(page);
  // A normal page's Copy button works as in any Chrome: it may WRITE the clipboard, for its own origin only. READ is never granted
  // to an agent page (the worker reads in a context of its own, clipboard-read.ts).
  page.on('framenavigated', frame => {
    casts.documentChanged(key);
    if (frame === page.mainFrame()) {
      void allowClipboardWrite(page);
      pageChanges.note(key);
    }
  });
  // The page's DevTools target id, so what Chrome says of a tab's title or address finds this page (`Target.targetInfoChanged`, and the target watch below).
  void targetId(page)
    .then(id => {
      if (id !== '') pagesByTarget.set(id, page);
    })
    .catch(() => undefined);
  // Chrome says this for a new document alone, never for a step inside the same one.
  void pageSession(page)
    .then(async session => {
      session.on('Page.frameNavigated', ({ frame }) => {
        if (frame.parentId === undefined) casts.documentReplaced(page);
      });
      await session.send('Page.enable');
    })
    .catch(() => undefined);
  // The WebSockets the page holds open: the dummy probe will not type where a socket may carry each keystroke.
  const sockets = new Set<WebSocket>();
  openSockets.set(page, sockets);
  page.on('websocket', socket => {
    sockets.add(socket);
    socketsOpened.set(page, (socketsOpened.get(page) ?? 0) + 1);
    socket.on('close', () => sockets.delete(socket));
  });
  watchNavigation(page);
  watch(page, key);
  setPageState(page, 'ready');
  void page
    .opener()
    .then(opener => {
      if (opener) openers.set(page, pageId(opener));
    })
    .catch(() => undefined);
  page.on('download', download => {
    const protectedAtStart = capture.of(page).protectedInput();
    const cancel = async () => {
      await download.cancel().catch(() => undefined);
      await download.delete().catch(() => undefined);
    };
    void (async () => {
      const rawName = download.suggestedFilename();
      await capture.inspect([page]);
      const blocked = protectedAtStart || capture.of(page).protectedInput();
      downloads.accept(pageId(page), {
        suggestedFilename: () => (blocked ? 'withheld-sensitive-download' : capture.masks(page).text(rawName)),
        saveAs: async path => {
          if (blocked || capture.of(page).protectedInput()) {
            await cancel();
            throw new Error('sensitive download withheld');
          }
          await download.saveAs(path);
          if (capture.of(page).protectedInput()) {
            await rm(path, { force: true });
            await cancel();
            throw new Error('sensitive download withheld');
          }
        },
      });
    })().catch(() => {
      void cancel();
    });
  });
  page.on('request', request => {
    try {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) setPageState(page, 'loading');
    } catch {}
  });
  page.on('domcontentloaded', () => {
    if (pageStates.get(page)?.state !== 'error') setPageState(page, 'ready');
    pageChanges.note(key);
  });
  page.on('load', () => {
    if (pageStates.get(page)?.state !== 'error') setPageState(page, 'ready');
    pageChanges.note(key);
  });
  page.on('crash', () => setPageState(page, 'error', 'the page crashed'));
  // Every page, popups included, refuses the known sign-out addresses: the profile is shared, so no ferret may sign out.
  void pageSession(page)
    .then(async session => {
      await session.send('Network.enable');
      await session.send('Network.setBlockedURLs', {
        urlPatterns: signOutBlockPatterns().map(urlPattern => ({ urlPattern, block: true })),
      });
    })
    .catch(() => undefined);
  // Every page, popups included, finds no passkey: the owner's card supplies a password instead.
  void pageSession(page)
    .then(async session => await disablePasskeys(session as unknown as InputCdpSession))
    .catch(() => undefined);
  page.on('requestfailed', request => {
    try {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        setPageState(page, 'error', request.failure()?.errorText ?? 'navigation failed');
      }
    } catch {}
  });
  page.on('close', () => {
    const id = pageId(page);
    send({ type: 'page-closed', pageId: id });
    pageChanges.forget(id);
    for (const [target, known] of pagesByTarget) if (known === page) pagesByTarget.delete(target);
    viewports.delete(id);
    void casts.stop(id);
    documents.forget(id);
    pointers.delete(id);
    passing.forget(id);
    dialogs.drop(id);
    consoles.delete(id);
    networks.delete(id);
    subresourceChallenges.delete(id);
    emulations.delete(id);
    pairingHints.delete(id);
    inputSessions.get(id)?.release();
    inputSessions.delete(id);

    throwaway.closed(page.context());
  });
}

/** Every open page, in every context — the shared profile's and each incognito one. */
function livePages(): readonly Page[] {
  const pages = (browser?.contexts() ?? [])
    .filter(each => !privateContexts.has(each))
    .flatMap(each => each.pages())
    .filter(page => !page.isClosed());
  for (const page of pages) registerPage(page);
  return pages;
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${name} is required`);
  return value;
}

function dimension(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive`);
  return Math.round(value);
}

function targetPage(id: unknown): Page {
  const wanted = text(id, 'pageId');
  const page = livePages().find(candidate => pageIds.get(candidate) === wanted);
  if (!page) throw new Error('that page is no longer open');
  return page;
}

function displayUrl(raw: string, page: Page): string {
  return raw.length > MAX_URL_CHARS ? 'about:blank' : capture.masks(page).url(raw).slice(0, MAX_URL_CHARS);
}

/** Gives up on slow work after `ms` rather than hang a status behind a page that cannot answer. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the page did not answer in time')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function safeTitle(page: Page): Promise<string> {
  const known = titles.get(page) ?? '';
  if (dialogs.pending(pageId(page)) !== undefined) return known;
  try {
    const raw = await within(TITLE_WAIT_MS, page.title());
    const title = raw.length > MAX_TITLE_CHARS ? '[title withheld: exceeds the safe capture limit]' : raw;
    titles.set(page, title);
    return title;
  } catch {
    return known;
  }
}

const faviconCaches = new WeakMap<Page, FaviconCache>();
const seenIcons = new WeakMap<Page, SeenIcons>();
/** What is known of the page's icon right now (never waits for a look): none for a blank, internal or still-loading page. */
function faviconOf(page: Page): FaviconReading {
  const address = page.url();
  if (!/^https?:/.test(address) || pageStates.get(page)?.state === 'loading') return {};
  const seen = seenIcons.get(page);
  const loaderId = seen?.loaderId();
  if (seen === undefined || loaderId === undefined) return {};
  let cache = faviconCaches.get(page);
  if (cache === undefined) {
    // A look that ends with another icon (or another reason) than the one shown is told, so the tab row need not wait to be asked.
    cache = new FaviconCache(Date.now, () => {
      // A look that ends after its page closed has nobody to tell (and noting it would keep the id).
      if (!page.isClosed()) pageChanges.note(pageId(page));
    });
    faviconCaches.set(page, cache);
  }
  // The reading belongs to one committed document at one address: a navigation makes a new key, so it is never shown for another.
  return cache.of(
    `${loaderId}\n${address}`,
    async () =>
      await readFaviconVia(
        await cdpOf(page),
        within,
        // Incognito and a secure ferret's pages are watched too, but only a page of the profile's own context may read the profile's icon store.
        iconSourceFor(page.context() === context, seen, chromeIcons),
        loaderId,
        page.context().browser()?.version(),
      ),
  );
}

async function targetId(page: Page): Promise<string> {
  let id = targets.get(page);
  if (id === undefined) {
    id = pageSession(page).then(async session => {
      const info = (await session.send('Target.getTargetInfo')) as { targetInfo?: { targetId?: string } };
      return info.targetInfo?.targetId ?? '';
    });
    targets.set(page, id);
  }
  return await id;
}

/** Whether the page shows no (or almost no) visible text. Unknown (not blank) when it cannot be read in time. */
async function bodyIsBlank(page: Page): Promise<boolean> {
  try {
    const text = await within(TITLE_WAIT_MS, page.innerText('body', { timeout: TITLE_WAIT_MS }));
    return text.trim().length <= BLANK_BODY_CHARS;
  } catch {
    return false;
  }
}

/** Whether the page appears to be asking for a human check — read from what the browser already knows
 *  about it (address, title, frame addresses, challenged sub-requests). Only when a script or stylesheet was
 *  challenged does it also ask the page whether it shows any text. */
async function challengeOf(page: Page): Promise<{ challenge?: { provider: string } }> {
  try {
    const challenged = subresourceChallenges.get(pageId(page))?.urls() ?? [];
    const challenge = recogniseBrowserChallenge({
      url: page.url(),
      title: await safeTitle(page),
      frameUrls: page.frames().map(each => each.url()),
      challengedSubresources: challenged,
      ...(challenged.length === 0 ? {} : { blankBody: await bodyIsBlank(page) }),
    });
    return challenge === undefined ? {} : { challenge };
  } catch {
    return {};
  }
}

/** The page as the input bridge sees it: Playwright for the element, DevTools for the node. */
/**
 * Each page's navigation history (`registerPage`): fed by DevTools' frame events and Playwright's mirror of them, kept for
 * the page's whole life and answered with every document check, so the daemon sees a navigation or a frame swap that took
 * its documents away. Nothing a page script runs can write it.
 */
const navigationLedgers = new WeakMap<Page, NavigationLedger>();

/**
 * What this worker has counted across EVERY page it has watched, the closed and the departed too (`NavigationTotals`):
 * pairing links committed by origin and navigations it lost track of. Held here, not on any page, so a page that closes or
 * leaves the group takes none of it away; it only goes up, and only a fresh worker starts it again.
 */
const navigationTotals = new NavigationTotalsLedger();

/** Each page's last DOM look for the pairing-screen hint, kept for a page with a dialog open (see `InputSubject.hint`). */
const pairingHints = new Map<string, PairingScreenState>();

/** Each page's open WebSockets (`registerPage`). */
const openSockets = new WeakMap<Page, Set<WebSocket>>();
/** How many WebSockets each page has ever opened. */
const socketsOpened = new WeakMap<Page, number>();

function inputSubject(page: Page): InputSubject {
  const key = pageId(page);
  let sessions = inputSessions.get(key);
  if (sessions === undefined) {
    sessions = new InputFrameSessions();
    inputSessions.set(key, sessions);
  }
  return {
    pageId: key,
    page: {
      locator: (selector: string) => inputLocatorOf(page.locator(selector)),
      isClosed: () => page.isClosed(),
      url: () => page.url(),
      title: async () => await safeTitle(page),
      mainFrame: () => page.mainFrame(),
      frames: () => page.frames(),
      isFrameListWhole: async () => await capture.of(page).isFrameListWhole(),
      on: (event: 'request', listener: () => void) => page.on(event, listener),
      off: (event: 'request', listener: () => void) => page.off(event, listener),
      openSockets: () => openSockets.get(page)?.size ?? 0,
      socketsOpened: () => socketsOpened.get(page) ?? 0,
    } as unknown as InputablePage,
    cdp: {
      page: async () => (await pageSession(page)) as unknown as InputCdpSession,
      frame: async frame => (await page.context().newCDPSession(frame as never)) as unknown as InputCdpSession,
    },
    sessions,
    navigation: () => (navigationLedgers.get(page) ?? unwatched()).evidence(),
    hint: {
      frozen: () => dialogs.pending(key) !== undefined,
      last: () => pairingHints.get(key),
      keep: state => void pairingHints.set(key, state),
    },
    // The bounded wait for a title and the probe's second look (the thread's own timer).
    // read-scoped: none — a timer: it waits a number of milliseconds and reads nothing
    wait: async ms => await new Promise(resolve => setTimeout(resolve, ms)),
  };
}

/** How the one page input seam (`../target/lib/worker-serve.ts`) reaches the page a request names. */
const INPUT_PAGES: InputWorkerPages = {
  subject: id => inputSubject(targetPage(id)),
  session: async id => {
    const page = targetPage(id);
    return cssPixelSession(
      (await pageSession(page)) as unknown as InputCdpSession,
      viewports.get(pageId(page))?.scale ?? 1,
    );
  },
  pushPage: id => targetPage(id) as unknown as PushNumberPage,
};

/** A page that always exists, so a listing is never empty: Chrome's own first tab, or a new one. */
async function anyPage(): Promise<Page> {
  return livePages()[0] ?? (await requireContext().newPage());
}

async function snapshot(focus: Page, extra: Readonly<Record<string, unknown>> = {}): Promise<Record<string, unknown>> {
  const all = livePages().slice(0, MAX_PAGES);
  const shown = all.includes(focus) || focus.isClosed() ? all : [...all.slice(0, MAX_PAGES - 1), focus];
  const listed = shown.length === 0 ? [await anyPage()] : shown;
  const active = focus.isClosed() ? (listed[0] as Page) : focus;
  const state = pageStates.get(active) ?? { state: 'ready' as const };
  // The inspection comes before anything else is asked of the pages.
  const blind = (await capture.inspect(listed).catch(() => 'blind')) === 'blind'; // a dialog-frozen tab: withhold
  let canGoBack = false;
  let canGoForward = false;
  if (!focus.isClosed()) {
    try {
      const history = (await within(TITLE_WAIT_MS, (await pageSession(focus)).send('Page.getNavigationHistory'))) as {
        currentIndex?: number;
        entries?: unknown[];
      };
      canGoBack = (history.currentIndex ?? 0) > 0;
      canGoForward = (history.currentIndex ?? 0) < (history.entries?.length ?? 0) - 1;
    } catch {
      // A status can still be honest about tabs when CDP history is briefly unavailable.
    }
  }
  const pages = await Promise.all(
    listed.map(async item => {
      const identity = {
        id: pageId(item),
        // Popups inherit their throwaway context too; they must never acquire the shared profile's login scope.
        incognito: item.context() !== requireContext(),
        ...(openers.has(item) ? { openerId: openers.get(item) } : {}),
      };
      try {
        if (blind) throw new Error('a related tab could not be inspected for sensitive fields');
        const title = await safeTitle(item);
        const challenge = await challengeOf(item);
        return {
          ...identity,
          url: displayUrl(item.url() || 'about:blank', item),
          title: capture.masks(item).text(title).slice(0, MAX_TITLE_CHARS),
          ...challenge,
          ...iconOfPage(capture.binaryHeld(item), () => faviconOf(item)),
        };
      } catch {
        return { ...identity, url: 'about:blank', title: '[capture withheld]' };
      }
    }),
  );
  const current = pages.find(page => page.id === pageId(active));
  return {
    url: current?.url ?? 'about:blank',
    title: current?.title ?? '[capture withheld]',
    activePageId: pageId(active),
    pages,
    pageState: state.state,
    ...(state.state === 'error'
      ? {
          pageError:
            current?.title === '[capture withheld]'
              ? 'page capture withheld'
              : capture.masks(active).text(state.error ?? 'unknown error'),
        }
      : {}),
    canGoBack,
    canGoForward,
    ...(blind ? {} : extra),
  };
}

async function acted(page: Page, extra: Readonly<Record<string, unknown>> = {}): Promise<Record<string, unknown>> {
  const safe = await capture.inspectSafely(page);
  const pending = dialogs.pending(pageId(page));
  const dialog = pending === undefined || safe ? pending : { type: pending.type, message: '[capture withheld]' };
  const notices = await downloads.notices(pageId(page));
  const started = safe ? notices : notices.map(notice => ({ ...notice, name: 'withheld-download' }));
  let status: Record<string, unknown>;
  try {
    status = await snapshot(page, safe ? (capture.masks(page).data(extra) as Record<string, unknown>) : {});
  } catch {
    return withheldPageStatus(
      pageId(page),
      livePages()
        .slice(0, MAX_PAGES)
        .map(item => ({
          id: pageId(item),
          incognito: item.context() !== requireContext(),
          ...(openers.has(item) ? { openerId: openers.get(item) } : {}),
        })),
    );
  }
  return {
    ...status,
    actedPageId: pageId(page),
    ...(dialog === undefined ? {} : { dialog: capture.masks(page).data(dialog) }),
    ...(started.length === 0 ? {} : { downloads: capture.masks(page).data(started) }),
  };
}

/**
 * An act that a dialog can strand: a click that opens an `alert` does not return until the alert is
 * answered, and nor does the next `page.title()`. So the act races the dialog; when the dialog wins the
 * act's own outcome is dropped and the result reports the dialog instead, leaving the page's queue free
 * for the `browser.dialog` that answers it.
 */
async function racing(request: Request): Promise<Record<string, unknown>> {
  const page = targetPage(request.params.pageId);
  const key = pageId(page);
  if (dialogs.pending(key) === undefined) {
    const work = RENDERER_WRITES.has(request.method)
      ? capture.write(page, async () => await act(request))
      : act(request);
    work.catch(() => undefined);
    const opened = dialogs.opened(key);
    try {
      const outcome = await Promise.race([work.then(value => ({ value })), opened.promise.then(() => undefined)]);
      if (outcome !== undefined) return outcome.value;
    } finally {
      opened.cancel();
    }
  }
  const pending = dialogs.pending(key);
  if (request.method === 'screenshot')
    throw new Error(
      `a ${pending?.type ?? 'browser'} dialog is open on this page; answer it with browser.dialog before taking a screenshot`,
    );
  return await acted(page, request.method === 'read' || request.method === 'evaluate' ? { text: '' } : {});
}

/** One lifecycle request: a dialog answer, a bounded wait, a log read or an emulation. */
async function lifecycle(params: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const page = targetPage(params.pageId);
  const parsed = BrowserPageLifecycleRequestSchema.safeParse(params.request);
  if (!parsed.success) throw new Error(`invalid lifecycle request: ${parsed.error.issues[0]?.message ?? 'unknown'}`);
  const key = pageId(page);
  if (parsed.data.op === 'dialog' && dialogs.pending(key) === undefined) {
    const opened = dialogs.opened(key);
    try {
      await within(250, opened.promise).catch(() => undefined);
    } finally {
      opened.cancel();
    }
  }
  const reply = await runLifecycleRequest(
    {
      pageKey: key,
      mask: text => capture.masks(page).text(text),
      queryAllowed: text => capture.masks(page).queryAllowed(text),
      page: page as unknown as WaitablePage,
      dialogs,
      messages: logOf(consoles, key, () => newConsoleLog(page)),
      network: logOf(networks, key, () => newNetworkLog(page)),
      emulation: logOf(emulations, key, () => new PageEmulation()),
      targets: {
        session: await pageSession(page),
        setViewport: async viewport => await resizeTo(page, { ...viewport, ...scaleKept(page) }),
        url: () => page.url(),
        grantPermissions: async (permissions, origin) =>
          await page.context().grantPermissions([...permissions], { origin }),
        clearPermissions: async () => await page.context().clearPermissions(),
      },
    },
    parsed.data,
  );
  const safe = await capture.inspectSafely(page);
  return {
    ...(await acted(page)),
    lifecycle: safe ? capture.masks(page).data(reply) : { text: 'The dialog was answered; its message is withheld.' },
  };
}

async function resizeTo(page: Page, viewport: Viewport): Promise<void> {
  if (casts.watched(pageId(page))) await casts.start(page, viewport);
  else await capture.write(page, async () => await applyViewport(page, viewport));
}

/** Opens a page in its own background window — in the shared profile, or in a new incognito context. */
async function openPage(private_: boolean, secureKey?: string): Promise<Page> {
  if (private_ || secureKey !== undefined) {
    const page = await throwaway.open(secureKey);
    registerPage(page);
    return page;
  }
  if (!browserSession) throw new Error('the browser is not connected');
  const created = (await browserSession.send('Target.createTarget', {
    url: 'about:blank',
    newWindow: true,
    background: true,
  })) as { targetId?: string };
  const deadline = Date.now() + TARGET_WAIT_MS;
  for (;;) {
    for (const page of requireContext().pages())
      if (!page.isClosed() && (await targetId(page)) === created.targetId) {
        registerPage(page);
        return page;
      }
    if (Date.now() > deadline) throw new Error('Chrome opened a window that never appeared');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

/** A scale off the wire, or nothing; `applyViewport` holds it to the contract's bounds. */
function scaleParam(value: unknown): { scale?: number } {
  return typeof value === 'number' && Number.isFinite(value) ? { scale: value } : {};
}

/** The scale a page is drawn at now, so a resize that did not ask for one (an agent's emulation) does not undo a watching screen's. */
function scaleKept(page: Page): { scale?: number } {
  const scale = viewports.get(pageId(page))?.scale;
  return scale === undefined ? {} : { scale };
}

async function applyViewport(page: Page, viewport: Viewport): Promise<void> {
  // The ONE place the scale is decided (`cappedBrowserScale`): a worker that is handed a raw value (a remote one, an older daemon) lowers it
  // the same way the daemon does. The page reports it as `devicePixelRatio`; everything else keeps its CSS pixels.
  const scale = cappedBrowserScale(viewport.width, viewport.height, viewport.scale);
  viewports.set(pageId(page), { width: viewport.width, height: viewport.height, ...(scale > 1 ? { scale } : {}) });
  await (await pageSession(page)).send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: scale,
    mobile: false,
  });
}

/** One input event, to exactly the page it names — never to "whatever is active". A bare press first moves
 * the pointer to where it presses (`pointerSequence`), as a real pointer would have. */
async function input(page: Page, value: unknown, named: number | undefined): Promise<void> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('browser input is required');
  const session = await pageSession(page);
  const id = pageId(page);
  let received = value as BrowserInputEvent;
  const isWatched = casts.watched(id);
  const verdict = documents.verdict(id, received, isWatched, named);
  if (verdict === 'drop') return;
  const at = pointers.get(id);
  if (verdict === 'release' && received.kind === 'mouse' && at !== undefined) received = { ...received, ...at };
  // This may wait for a picture to be taken, so it is asked again right before it goes.
  const meant = documents.number(id);
  const passes = passesOver(received) && casts.watched(id) && (await capture.passable(page));
  // A run of these is one input to the cast; everything else is one each.
  const told = !passes || passing.begins(id, Date.now());
  if (told) casts.touched(id);
  const last = pointers.get(id);
  const next = pointerAfter(last, received);
  if (next !== undefined) pointers.set(id, next);
  // Every event is SENT before any reply is awaited: input is never queued, so awaiting the arrival first
  // would let the next event — this press's own release — reach Chrome ahead of the press.
  const send = async () => {
    if (documents.number(id) !== meant && documents.verdict(id, received, isWatched, meant) === 'drop') return;
    documents.sent(id, received);
    // Here and not before: a picture may be taken until the input has its turn, and its look would be the one from before it.
    capture.personTypes(page, received);
    await Promise.all(pointerSequence(last, received).map(event => dispatch(session, event)));
  };
  await (passes ? capture.pass(page, send) : capture.write(page, send));
  if (told) casts.changed(id);
}

async function dispatch(session: CDPSession, event: BrowserInputEvent): Promise<void> {
  if (event.kind === 'mouse')
    await session.send('Input.dispatchMouseEvent', {
      type: event.type,
      x: event.x,
      y: event.y,
      button: event.button ?? 'none',
      buttons: event.buttons ?? 0,
      clickCount: event.clickCount ?? 0,
      deltaX: event.deltaX ?? 0,
      deltaY: event.deltaY ?? 0,
      modifiers: event.modifiers ?? 0,
      pointerType: 'mouse',
    });
  else if (event.kind === 'key')
    await session.send('Input.dispatchKeyEvent', {
      type: event.type,
      key: event.key,
      code: event.code,
      text: event.type === 'keyDown' ? event.text : undefined,
      unmodifiedText: event.type === 'keyDown' ? event.unmodifiedText : undefined,
      windowsVirtualKeyCode: event.windowsVirtualKeyCode,
      nativeVirtualKeyCode: event.nativeVirtualKeyCode,
      modifiers: event.modifiers ?? 0,
      autoRepeat: event.autoRepeat ?? false,
      isKeypad: event.isKeypad ?? false,
    });
  else if (event.kind === 'insertText' && typeof event.text === 'string')
    await session.send('Input.insertText', { text: event.text });
  else throw new Error('unsupported browser input');
}

/** Requests that never wait in a queue: an input, a frame's acknowledgement, and the pace of a cast (a number that must not wait behind the page's own work). */
const UNQUEUED_METHODS: ReadonlySet<string> = new Set(['dispatchInput', 'ackFrame', 'screencastPace']);

/** Requests that touch one page run in that page's own queue; the rest in the global one. */
function keyOf(request: Request): string {
  const id = request.params.pageId;
  return typeof id === 'string' && !UNQUEUED_METHODS.has(request.method) ? id : '';
}

/** Requests that must not wait behind the page's other work, because that work may be what they unstick. */
function unqueued(request: Request): boolean {
  if (UNQUEUED_METHODS.has(request.method)) return true;
  if (request.method !== 'lifecycle') return false;
  const op = (request.params.request as { op?: unknown } | undefined)?.op;
  return op === 'dialog' || op === 'console' || op === 'network';
}

const RENDERER_WRITES = new Set(['navigate', 'evaluate', 'upload', 'back', 'forward', 'reload']);
async function run(request: Request): Promise<Record<string, unknown>> {
  if (request.method === 'lifecycle') {
    const work = async () => await lifecycle(request.params);
    return (request.params.request as { op?: unknown } | undefined)?.op === 'emulate'
      ? await capture.write(targetPage(request.params.pageId), work)
      : await work();
  }
  if (DIALOG_RACED.has(request.method)) return await racing(request);
  if (RENDERER_WRITES.has(request.method))
    return await capture.write(targetPage(request.params.pageId), async () => await act(request));
  if (request.method === 'newPage' && request.params.incognito !== true && request.params.secureContext === undefined)
    return await capture.writeContext(requireContext(), async () => await act(request));
  return await act(request);
}

const passwordWindows = new PasswordWindows(pageSession);

async function act(request: Request): Promise<Record<string, unknown>> {
  const params = request.params;
  if (typeof params.pageId === 'string' && request.method !== 'closePage')
    passwordWindows.check(targetPage(params.pageId));
  // The page input seam is one copy (`../target/lib/worker-serve.ts`): it parses every parameter and answers a word.
  if (isInputMethod(request.method)) {
    const page = targetPage(params.pageId);
    if (request.method === 'inputType') capture.rememberInput(page, params);
    const serve = async () => await serveInputMethod(INPUT_PAGES, request.method, params);
    if (request.method === 'inputShot') return await capture.fieldShot(page, serve);
    if (
      request.method === 'inputType' ||
      request.method === 'inputClear' ||
      request.method === 'inputProbe' ||
      request.method === 'captchaInject'
    )
      return await capture.write(page, serve);
    return await serve();
  }
  // Typed by the table in elsewhere.ts: a request with no row there does not compile here.
  switch (request.method as WorkerMethod) {
    case 'navigate': {
      const page = targetPage(params.pageId);
      const refused = signOutSiteOf(text(params.url, 'url'));
      if (refused !== undefined) throw new Error(signOutRefusal(refused));
      setPageState(page, 'loading');
      try {
        await page.goto(text(params.url, 'url'), { waitUntil: 'domcontentloaded', timeout: 45_000 });
        setPageState(page, 'ready');
      } catch (error) {
        setPageState(page, 'error', error);
        throw error;
      }
      return await acted(page);
    }
    case 'click': {
      const page = targetPage(params.pageId);
      const clicked = await capture.write(
        page,
        async () =>
          await clickOn(page, requiredTarget(params), {
            ...(isButton(params.button) ? { button: params.button } : {}),
            ...(params.double === true ? { double: true } : {}),
            ...(Array.isArray(params.modifiers) ? { modifiers: params.modifiers.filter(isModifier) } : {}),
          }),
      );
      // A click that starts a download hears of it a moment later; the act should be able to say so.
      await downloads.awaitStart(pageId(page), 250);
      return await acted(
        page,
        clicked.clickedIdentity === undefined ? {} : { clickedIdentity: clicked.clickedIdentity },
      );
    }
    case 'type': {
      const page = targetPage(params.pageId);
      const target = browserElementParam(params.target);
      if (target === undefined) throw new Error('target is required');
      await capture.rememberType(page, target, typeof params.text === 'string' ? params.text : '');
      const typed = await capture.write(
        page,
        async () =>
          await typeInto(page, target, typeof params.text === 'string' ? params.text : '', {
            ...(params.submit === true ? { submit: true } : {}),
            ...(params.slowly === true ? { slowly: true } : {}),
          }),
      );
      return await acted(
        page,
        typed.passwordField
          ? { passwordField: true }
          : typed.identifierHost === undefined
            ? {}
            : { identifierHost: typed.identifierHost },
      );
    }
    case 'copyRead': {
      const page = targetPage(params.pageId);
      const target = browserElementParam(params.target);
      const part = params.part;
      if (target === undefined || (part !== 'text' && part !== 'value' && part !== 'attribute'))
        throw new Error('a copy read needs a target and a part');
      const attribute = typeof params.attribute === 'string' ? params.attribute : undefined;
      return {
        read: await readCopyElement(
          copyPageOf(page, async () => await cdpOf(page)),
          async () => await describeInputDocument(inputSubject(page)),
          target,
          part,
          attribute,
        ),
      };
    }
    case 'clipboardClear': {
      return {
        cleared: await clipboard.clear().then(
          () => true,
          () => false,
        ),
      };
    }
    case 'clipboardRead': {
      const page = targetPage(params.pageId);
      return {
        read: await readClipboardOf(
          copyPageOf(page, async () => await cdpOf(page)),
          async () => await describeInputDocument(inputSubject(page)),
          clipboard,
        ),
      };
    }
    case 'pointer': {
      const page = targetPage(params.pageId);
      const act = pointerActParam(params.act);
      if (act.action === 'fill-form')
        for (const entry of act.fields) {
          const target =
            entry.ref === undefined
              ? { kind: 'selector' as const, selector: entry.selector ?? '' }
              : { kind: 'ref' as const, ref: entry.ref };
          if (entry.text !== undefined || entry.value !== undefined)
            await capture.rememberType(page, target, entry.text ?? entry.value ?? '');
        }
      const outcome = await capture.write(
        page,
        async () => await performPointerAct(page as unknown as PointerPage, act),
      );
      return await acted(
        page,
        outcome.passwordField
          ? { passwordField: true }
          : outcome.identifiers === undefined
            ? {}
            : { identifierFields: outcome.identifiers },
      );
    }
    case 'read': {
      const page = targetPage(params.pageId);
      const target = browserElementParam(params.target);
      // The snapshot names what can be clicked and typed into, each with a ref an act accepts; the
      // visible text is what a person reads.
      const read = await readPage(
        page,
        {
          ...(target === undefined ? {} : { target }),
          mode: params.mode === 'a11y' || params.mode === 'snapshot' ? params.mode : 'text',
          ...(typeof params.find === 'string' && params.find ? { find: params.find } : {}),
          ...(typeof params.depth === 'number' && Number.isSafeInteger(params.depth) && params.depth > 0
            ? { depth: params.depth }
            : {}),
          ...(params.boxes === true ? { boxes: true } : {}),
        },
        async text => await capture.read(page, text),
      );
      return await acted(page, { text: read });
    }
    case 'screenshot': {
      const page = targetPage(params.pageId);
      const target = browserElementParam(params.target);
      const shot = await capture.screenshot(page, {
        ...(target === undefined ? {} : { target }),
        ...(params.fullPage === true ? { fullPage: true } : {}),
        format: params.format === 'jpeg' ? 'jpeg' : 'png',
      });
      return await acted(page, {
        screenshotBase64: shot.base64.slice(0, MAX_SCREENSHOT_CHARS),
        screenshotFormat: shot.format,
      });
    }
    case 'upload': {
      const page = targetPage(params.pageId);
      const target = browserElementParam(params.target);
      if (target === undefined) throw new Error('target is required');
      const paths = Array.isArray(params.paths)
        ? params.paths.filter((item): item is string => typeof item === 'string')
        : [];
      await uploadFiles(page, await cdpOf(page), target, paths, params.mode === 'drop' ? 'drop' : 'input');
      return await acted(page);
    }
    case 'evaluate': {
      const page = targetPage(params.pageId);
      const target = browserElementParam(params.target);
      const ran = await runPageScript(
        page,
        await cdpOf(page),
        {
          source: text(params.source, 'source'),
          ...(target === undefined ? {} : { target }),
          ...(typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs)
            ? { timeoutMs: params.timeoutMs }
            : {}),
        },
        () => crypto.randomUUID(),
        async text => await capture.answered(page, text),
      );
      return await acted(page, { text: ran.text, ...(ran.origin === undefined ? {} : { scriptOrigin: ran.origin }) });
    }
    case 'download': {
      const page = targetPage(params.pageId);
      await capture.binary(page);
      const staged = await downloads.claim(
        pageId(page),
        typeof params.downloadId === 'string' ? params.downloadId : undefined,
      );
      await capture.binary(page);
      return await acted(page, { staged });
    }
    case 'pdf': {
      const page = targetPage(params.pageId);
      await capture.binary(page);
      const base64 = await printPdf(await cdpOf(page));
      const title = await safeTitle(page);
      await capture.binary(page);
      const staged = await downloads.stagePdf(pageId(page), base64, capture.masks(page).text(title));
      return await acted(page, { staged });
    }
    case 'back': {
      const page = targetPage(params.pageId);
      await page.goBack({ waitUntil: 'commit', timeout: 30_000 });
      return await acted(page);
    }
    case 'forward': {
      const page = targetPage(params.pageId);
      await page.goForward({ waitUntil: 'commit', timeout: 30_000 });
      return await acted(page);
    }
    case 'reload': {
      const page = targetPage(params.pageId);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
      return await acted(page);
    }
    case 'location':
      return await snapshot(typeof params.pageId === 'string' ? targetPage(params.pageId) : await anyPage());
    case 'newPage': {
      const page = await openPage(
        params.incognito === true,
        typeof params.secureContext === 'string' && params.secureContext !== '' ? params.secureContext : undefined,
      );
      return await passwordWindows.open(
        page,
        params,
        async () => {
          await applyViewport(page, DEFAULT_VIEWPORT);
          if (typeof params.url === 'string' && params.url)
            await page.goto(params.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
        },
        async () => await acted(page),
      );
    }
    case 'closePage': {
      const page = targetPage(params.pageId);
      await casts.stop(pageId(page));
      await page.close({ runBeforeUnload: false });
      return await acted(page);
    }
    case 'resize': {
      const page = targetPage(params.pageId);
      const viewport = {
        width: dimension(params.width, 'width'),
        height: dimension(params.height, 'height'),
        ...scaleParam(params.scale),
      };
      await resizeTo(page, viewport);
      return await acted(page);
    }
    case 'startScreencast':
      await casts.start(targetPage(params.pageId), {
        width: dimension(params.width, 'width'),
        height: dimension(params.height, 'height'),
        ...scaleParam(params.scale),
      });
      return {};
    case 'stopScreencast':
      await casts.stop(text(params.pageId, 'pageId'));
      return {};
    case 'screencastPace':
      // The time between pictures the page's cast wants, from the daemon: Chrome is held to it. Bounded; anything else is refused.
      casts.setPace(text(params.pageId, 'pageId'), castMsParam(params.castMs), params.crisp === true);
      return {};
    case 'ackFrame': {
      if (typeof params.ackId !== 'number') throw new Error('ackId is required');
      // Cast events are acknowledged exactly once on receipt, including a held event.
      return {};
    }
    case 'dispatchInput':
      await input(
        targetPage(params.pageId),
        params.input,
        typeof params.document === 'number' ? params.document : undefined,
      );
      return {};
    case 'close':
      await casts.close();
      await askConnectedChromeToClose();
      await browser?.close().catch(() => undefined);
      return {};
    default:
      throw new Error(`unknown browser worker method: ${request.method}`);
  }
}

/** The connected Chrome is asked to close itself and given a moment to end, so what it holds is written; the daemon ends it after, as before. */
async function askConnectedChromeToClose(): Promise<void> {
  const connected = browser;
  const session = browserSession;
  if (connected === undefined || session === undefined) return;
  await askChromeToClose(
    {
      isConnected: () => connected.isConnected(),
      send: async () => await session.send('Browser.close'),
      onGone: done => {
        connected.once('disconnected', done);
        return () => connected.off('disconnected', done);
      },
    },
    (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  );
}

function requiredTarget(params: Readonly<Record<string, unknown>>): BrowserTarget {
  const target = browserTargetParam(params.target);
  if (target === undefined) throw new Error('target is required');
  return target;
}

const isButton = (value: unknown): value is BrowserMouseButton =>
  value === 'left' || value === 'right' || value === 'middle';

const isModifier = (value: unknown): value is BrowserModifier =>
  typeof value === 'string' && (BROWSER_MODIFIERS as readonly string[]).includes(value);

function parse(line: string): Request {
  const value: unknown = JSON.parse(line);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('worker request must be an object');
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'number' || !Number.isSafeInteger(raw.id) || typeof raw.method !== 'string' || !raw.method)
    throw new Error('worker request is invalid');
  return {
    id: raw.id,
    method: raw.method,
    params:
      raw.params && typeof raw.params === 'object' && !Array.isArray(raw.params)
        ? (raw.params as Record<string, unknown>)
        : {},
  };
}

/** Where the page a request names is now, or nothing when it names none that is open. */
function addressOf({ params }: Request): string | undefined {
  return livePages()
    .find(page => pageIds.get(page) === params.pageId)
    ?.url();
}

async function answer(request: Request): Promise<void> {
  // Before everything else, for the requests part ways early (lifecycle, the page input seam, the rest).
  const refused = ELSEWHERE ? refusedElsewhere(request.method, request.params, addressOf(request), ROAD) : undefined;
  if (refused !== undefined) return send({ id: request.id, ok: false, error: refused });
  let page: Page | undefined;
  try {
    page = typeof request.params.pageId === 'string' ? targetPage(request.params.pageId) : undefined;
    const internal =
      isInputMethod(request.method) || ['copyRead', 'clipboardRead', 'clipboardClear'].includes(request.method);
    const dialog =
      request.method === 'lifecycle' && (request.params.request as { op?: unknown } | undefined)?.op === 'dialog';
    const content =
      !internal &&
      !dialog &&
      ['read', 'evaluate', 'screenshot', 'pdf', 'download', 'location', 'lifecycle'].includes(request.method);
    const work = async () => await run(request);
    const result = content && page ? await inspectedAround(capture, page, request.method, work) : await work();
    // Observations and sealed-copy values stay on their daemon-private seams; masking would falsify Vault facts.
    send({ id: request.id, ok: true, result: !internal && page ? capture.masks(page).data(result) : result });
    if (request.method === 'close') process.exit(0);
  } catch (error) {
    const inspected = page !== undefined && (await capture.inspectSafely(page));
    send({ id: request.id, ok: false, ...workerFailure(error, inspected, each => safeError(each, page)) });
  }
}

export async function startBrowserWorker(): Promise<void> {
  if (!endpoint) {
    send({ type: 'fatal', error: 'a CDP endpoint is required' });
    process.exitCode = 2;
    return;
  }
  try {
    // A stealth identity's Chrome is driven through patchright-core, the SAME Playwright release (1.62.1,
    // PLAYWRIGHT_REACHED_VERSION) with the `Runtime.enable` leak removed: it stays out of the stock path, so every other
    // launch drives exactly what it did. The two share one API and one internal layout, which `fields.ts` reaches into.
    const chromium: typeof stockChromium = STEALTH
      ? ((await import('patchright-core')).chromium as unknown as typeof stockChromium)
      : stockChromium;
    browser =
      endpoint === CDP_PIPE_ENDPOINT
        ? await chromium.connectOverCDP(chromePipe(), { timeout: CONNECT_TIMEOUT_MS })
        : await chromium.connectOverCDP(endpoint, { timeout: CONNECT_TIMEOUT_MS });
    context = browser.contexts()[0];
    if (!context) throw new Error('Chrome exposed no persistent browser context');
    browserSession = await browser.newBrowserCDPSession();
    // Chrome's report of a tab's new title or address. It fires for a navigation and a `pushState`, NOT for a script setting
    // `document.title`: that one is found by the target watch below.
    browserSession.on('Target.targetInfoChanged', ({ targetInfo }) => {
      const page = targetInfo.type === 'page' ? pagesByTarget.get(targetInfo.targetId) : undefined;
      if (page !== undefined) pageChanges.note(pageId(page));
    });
    await browserSession.send('Target.setDiscoverTargets', { discover: true });
    // A download a page begins is refused inside Chrome, so nothing of it touches that computer's disk.
    if (ROAD === UNDER_A_YES) await browserSession.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    const session = browserSession;
    const tabs = new TargetWatch(
      async () => (await session.send('Target.getTargets')).targetInfos,
      targetId => {
        const page = pagesByTarget.get(targetId);
        if (page !== undefined) pageChanges.note(pageId(page), true);
      },
      () => pagesByTarget.size > 0,
    );
    setInterval(() => void tabs.poll(), TARGET_POLL_MS).unref();
    context.on('page', page => registerPage(page));
    livePages();
    send({ type: 'ready' });
  } catch (error) {
    send({ type: 'fatal', error: safeError(error) });
    process.exitCode = 1;
    return;
  }
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', line => {
    let request: Request;
    try {
      request = parse(line);
    } catch (error) {
      send({ id: undefined, ok: false, error: safeError(error) });
      return;
    }
    // Input, frame acknowledgements and the dialog and log reads never wait: a person typing must not
    // queue behind a page load, nor a dialog answer behind the click that is stuck on that dialog.
    if (unqueued(request)) void answer(request);
    else void queued(keyOf(request), async () => await answer(request));
  });
  // The daemon went away (or closed our stdin): stop every screencast, close the browser connection, and exit.
  process.stdin.on('end', () => {
    void casts.close().finally(() => void browser?.close().finally(() => process.exit(0)));
  });
}

// `--host`: a worker machine's browser host (host.ts), which starts Chrome and then runs this program as the worker.
if (import.meta.main)
  await (process.argv[2] === '--host'
    ? (await import('./adapters/host-main.ts')).runBrowserHost(undefined, process.argv[3])
    : startBrowserWorker());

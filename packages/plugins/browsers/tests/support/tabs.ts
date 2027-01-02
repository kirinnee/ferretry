import type { BrowserAutomation } from '../../daemon/pages/automation.ts';
import type { BrowserClipboardRead } from '../../daemon/pages/copy-contracts.ts';
import type { NavigationEvidence, NavigationTotals } from '../../daemon/target/lib/navigation-evidence.ts';
import type {
  BrowserInputEvent,
  BrowserPageActionSnapshot,
  BrowserPageSnapshot,
  BrowserPageSummary,
  BrowserScreencastFrame,
} from '../../contract/wire/browser.ts';

export type Page = BrowserPageSummary & { pageState?: 'ready' | 'error' };

/**
 * A page that has been on `address` since it was first watched, at `at`, and nowhere else: one commit, one frame, no link
 * of the pairing grammar. Spread it and change a member to say the page has moved.
 */
export function cleanNavigation(address: string, at = 0): NavigationEvidence {
  let origin = '?';
  try {
    origin = new URL(address).origin;
  } catch {
    origin = '?';
  }
  return {
    seq: 1,
    origins: [{ origin, firstAt: at, lastSeq: 1 }],
    overflow: false,
    frames: [origin],
    taintSeq: 0,
    linked: false,
    watchedSince: at,
    documentAt: at,
    documents: 1,
    totals: { links: {}, lost: 0 },
  };
}

/**
 * The machine's agent browser, faked with REAL tabs and no active one: every act names its page,
 * every screencast streams one page, every input lands on the page it names. What a test reads back
 * is what each page received — so cross-talk between a person's tab and an agent's would show.
 */
export class Tabs {
  readonly calls: string[] = [];
  /** What a picture answers (base64); a test of a large picture sets it. */
  screenshotBase64 = 'iVBOR';
  /** What each `type` put where, in order. */
  readonly typed: { readonly pageId: string; readonly text: string }[] = [];
  /** What the browser says a `type` did (a password field, an identifier box on a host). */
  typeAnswer: Pick<BrowserPageActionSnapshot, 'passwordField' | 'identifierHost'> = {};
  readonly inputs: { readonly pageId: string; readonly input: BrowserInputEvent; readonly document?: number }[] = [];
  readonly casts = new Map<string, Set<(frame: BrowserScreencastFrame) => void>>();
  /** What each viewer of a page's stream wished its cast to keep (`setScreencastPace`), in order. */
  readonly paces: { readonly pageId: string; readonly castMs: number; readonly crisp: boolean }[] = [];
  pages: Page[] = [{ id: 'p0', url: 'about:blank', title: '' }];
  castFailure: Error | undefined;
  /** What each stream of a page is told when its picture stops (`emitStopped`). */
  private readonly stopped = new Map<
    (frame: BrowserScreencastFrame) => void,
    ((document?: number) => void) | undefined
  >();
  /** A dialog the worker reports on the page of every result, as a worker with a dialog open does. */
  dialog: { type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string } | undefined;
  /** Pages whose navigation evidence the browser does not give (an older or broken worker). */
  readonly navigationBroken = new Set<string>();
  /** The address a page is on, for its default navigation evidence. */
  private pageUrl(pageId: string): string {
    return this.pages.find(candidate => candidate.id === pageId)?.url ?? 'about:blank';
  }
  /** The browser cannot say which document a page shows. */
  documentFails = false;
  /** What a secure copy's read of one element found (an empty element by default). */
  copyAnswer:
    | {
        readonly ok: true;
        readonly value: string;
        readonly origin: string;
        readonly frameOrigin: string;
        readonly navigationId: string;
        readonly editable?: true;
      }
    | { readonly ok: false; readonly reason: 'missing' | 'empty' | 'changed' } = { ok: false, reason: 'empty' };
  /** What the browser's clipboard held when the worker read it (nothing by default). */
  clipboardAnswer: BrowserClipboardRead = { ok: false, reason: 'empty' };
  /** Held until a test lets go: a page read that takes as long as the test says, so the page's queue stays busy. */
  readGate: Promise<void> | undefined;
  /** The host the live page reports, when a case sets one. */
  documentHost: string | undefined;
  /** The origin the live page reports, when a case sets one. */
  documentOrigin: string | undefined;
  /** The hosts of the frames inside the live page, and whether one of them cannot be told. */
  frameHosts: readonly string[] | undefined;
  framesUnreadable = false;
  /** What a read of the page and its frames could show (the worker's `inputText`); unreadable when not set. */
  pageText: string | undefined;
  /** Whether the browser's clipboard is confirmed empty by a clear. */
  clearAnswer = true;
  /**
   * What each page says about a pairing code, as the worker's DOM search would answer it: `marked` when a live code is on
   * screen (the marker is in the document), `seen` how many times one has been. A page not listed shows none.
   */
  readonly pairing = new Map<string, { marked: boolean; seen: number }>();
  /**
   * What the browser's own frame events say each page has been (`daemon/target/lib/navigation-evidence.ts`): a page not
   * listed has been on its own address since the start and nowhere else. A case moves a page by setting its entry.
   */
  readonly navigation = new Map<string, NavigationEvidence>();
  /**
   * What the WORKER has counted across every page it has ever watched, the closed and the departed too: pairing links
   * committed by origin and navigations it lost track of. Every page answers with it, as the real worker does.
   */
  totals: NavigationTotals = { links: {}, lost: 0 };
  /** Called inside every act (after it began, before it answers): a page can start showing a code while it runs. */
  whileActing: ((call: string) => void) | undefined;
  /** While set, a click does not return: the page's queue is stuck behind it, as it is behind a dialog. */
  clickGate: Promise<void> | undefined;
  /** What a page in the error state says went wrong (the worker's first line of a failed navigation). */
  pageError = 'it broke';
  private minted = 0;
  /** The throwaway-context key each `newPage` was asked with, in order (`undefined`: the page asked for none). */
  readonly contexts: (string | undefined)[] = [];
  /** Appended to every id the browser mints, for a case that needs an id which echoes an address. */
  idSuffix = '';
  private exited!: (code: number) => void;
  readonly exit = new Promise<number>(resolve => {
    this.exited = resolve;
  });

  /**
   * The agent Chrome started again: its pages are gone and its worker numbers pages from the start, as a fresh worker
   * does — so a page opened now can carry an id an earlier page had.
   */
  restart(): void {
    this.pages = [{ id: 'p0', url: 'about:blank', title: '' }];
    this.minted = 0;
    this.casts.clear();
  }

  die(): void {
    this.exited(1);
  }

  private readonly closedListeners = new Set<(pageId: string) => void>();
  /** Chrome's own end, which takes its time: while a row holds it, this browser answers nothing any more, as the real one. */
  closes: Promise<void> | undefined;
  private closing = false;

  /** A person closes a tab in Chrome, without a daemon call or a fresh page snapshot. */
  chromeClose(pageId: string): void {
    this.pages = this.pages.filter(page => page.id !== pageId);
    for (const listener of this.closedListeners) listener(pageId);
  }

  private readonly changedListeners = new Set<(pageId: string) => void>();

  /** A page's title, address or icon moves in Chrome (the worker's `page-changed` record): no list is read. */
  chromeChange(pageId: string, patch: Partial<BrowserPageSummary> = {}): void {
    this.pages = this.pages.map(page => (page.id === pageId ? { ...page, ...patch } : page));
    for (const listener of this.changedListeners) listener(pageId);
  }

  /** Streams one frame from a page to whoever watches that page. */
  emit(pageId: string): void {
    for (const listener of this.casts.get(pageId) ?? []) listener({ dataBase64: 'AAAA', width: 1, height: 1, pageId });
  }

  /** The page’s live picture stopped, for whoever streams it. */
  emitStopped(pageId: string, document?: number): void {
    for (const listener of this.casts.get(pageId) ?? []) this.stopped.get(listener)?.(document);
  }

  private state(pageId?: string): BrowserPageSnapshot {
    const page = this.pages.find(candidate => candidate.id === pageId) ?? (this.pages[0] as Page);
    return {
      url: page.url,
      title: page.title,
      pages: this.pages.map(({ pageState: _state, ...summary }) => summary),
      activePageId: page.id,
      pageState: page.pageState ?? 'ready',
      ...(page.pageState === 'error' ? { pageError: this.pageError } : {}),
      canGoBack: page.pageState !== 'error',
      canGoForward: false,
    };
  }

  private acted(method: string, pageId: string): BrowserPageActionSnapshot {
    this.calls.push(`${method}:${pageId}`);
    this.whileActing?.(method);
    return { ...this.state(pageId), actedPageId: pageId };
  }

  readonly automation: BrowserAutomation = {
    unexpectedExit: this.exit,
    onPageClosed: listener => {
      this.closedListeners.add(listener);
    },
    onPageChanged: listener => {
      this.changedListeners.add(listener);
    },
    clearClipboard: async () => this.clearAnswer,
    inputText: async pageId => {
      this.calls.push(`inputText:${pageId}`);
      if (this.pageText === undefined) throw new Error('the page text cannot be read');
      return this.pageText;
    },
    navigate: async (pageId, url) => {
      this.pages = this.pages.map(page => (page.id === pageId ? { ...page, url } : page));
      return this.acted('navigate', pageId);
    },
    click: async pageId => {
      await this.clickGate;
      return { ...this.acted('click', pageId), ...(this.dialog === undefined ? {} : { dialog: this.dialog }) };
    },
    type: async (pageId, _target, text) => {
      this.typed.push({ pageId, text });
      return { ...this.acted('type', pageId), ...this.typeAnswer };
    },
    pointer: async (pageId, act) => this.acted(`pointer-${act.action}`, pageId),
    read: async (pageId, options) => {
      await this.readGate;
      return { ...this.acted(`read-${options?.mode ?? 'text'}`, pageId), text: 'hello' };
    },
    screenshot: async pageId => ({
      ...this.acted('screenshot', pageId),
      screenshotBase64: this.screenshotBase64,
      screenshotFormat: 'png' as const,
    }),
    upload: async pageId => this.acted('upload', pageId),
    download: async pageId => ({
      ...this.acted('download', pageId),
      staged: { path: '/stage/dl-1', name: 'report.csv', size: 3 },
    }),
    pdf: async pageId => ({
      ...this.acted('pdf', pageId),
      staged: { path: '/stage/pdf-1', name: 'page.pdf', size: 5 },
    }),
    evaluate: async (pageId, script) => ({ ...this.acted('evaluate', pageId), text: `ran:${script.source}` }),
    back: async pageId => this.acted('back', pageId),
    forward: async pageId => this.acted('forward', pageId),
    reload: async pageId => this.acted('reload', pageId),
    location: async pageId => {
      if (this.closing && this.closes !== undefined) throw new Error('Target page, context or browser has been closed');
      return this.state(pageId);
    },
    copyRead: async pageId => {
      this.calls.push(`copyRead:${pageId}`);
      return this.copyAnswer;
    },
    copyClipboard: async pageId => {
      this.calls.push(`copyClipboard:${pageId}`);
      return this.clipboardAnswer;
    },
    inputDocument: async pageId => {
      this.calls.push(`inputDocument:${pageId}`);
      if (this.documentFails) throw new Error('the page is gone');
      const pairing = this.pairing.get(pageId) ?? { marked: false, seen: 0 };
      return {
        navigationId: 'loader-1',
        ...(this.documentHost === undefined ? {} : { host: this.documentHost }),
        ...(this.documentOrigin === undefined ? {} : { origin: this.documentOrigin }),
        ...(this.frameHosts === undefined ? {} : { frameHosts: this.frameHosts }),
        ...(this.framesUnreadable ? { framesUnreadable: true as const } : {}),
        ...(pairing.marked ? { pairingScreen: true } : {}),
        pairingSeen: pairing.seen,
        ...(this.navigationBroken.has(pageId)
          ? {}
          : {
              navigation: {
                ...(this.navigation.get(pageId) ?? cleanNavigation(this.pageUrl(pageId))),
                totals: this.totals,
              },
            }),
      };
    },
    inputObserve: async pageId => {
      this.calls.push(`inputObserve:${pageId}`);
      return { ok: false, missing: 'value' };
    },
    inputRefind: async pageId => {
      this.calls.push(`inputRefind:${pageId}`);
      return { ok: false, missing: 'value' };
    },
    inputShot: async pageId => {
      this.calls.push(`inputShot:${pageId}`);
      return { pngBase64: 'AAAA', clip: { x: 0, y: 0, w: 1, h: 1 } };
    },
    inputType: async pageId => {
      this.calls.push(`inputType:${pageId}`);
      return 'typed';
    },
    newPage: async options => {
      this.minted += 1;
      this.contexts.push(options.secureContext);
      const id = `p${String(this.minted)}${this.idSuffix}`;
      this.pages.push({
        id,
        url: options.url ?? 'about:blank',
        title: '',
        incognito: options.incognito === true,
      });
      return this.acted(`new${options.incognito === true ? '-incognito' : ''}`, id);
    },
    closePage: async pageId => {
      this.pages = this.pages.filter(page => page.id !== pageId);
      this.casts.delete(pageId);
      return { ...this.state(), actedPageId: pageId };
    },
    resize: async (pageId, viewport) => this.acted(`resize-${String(viewport.width)}`, pageId),
    lifecycle: async (pageId, request) => ({
      ...this.acted(`lifecycle-${request.op}`, pageId),
      ...(this.dialog === undefined ? {} : { dialog: this.dialog }),
      lifecycle: { text: `did ${request.op}`, ...(request.op === 'wait' ? { matched: true } : {}) },
    }),
    startScreencast: async (pageId, _viewport, listener, stopped) => {
      if (this.castFailure !== undefined) throw this.castFailure;
      const set = this.casts.get(pageId) ?? new Set();
      set.add(listener);
      this.stopped.set(listener, stopped);
      this.casts.set(pageId, set);
    },
    stopScreencast: async (pageId, listener) => {
      this.casts.get(pageId)?.delete(listener);
    },
    setScreencastPace: (pageId, _listener, castMs, crisp) => {
      this.paces.push({ pageId, castMs, crisp });
    },
    dispatchInput: async (pageId, input, document) => {
      this.inputs.push({ pageId, input, ...(document === undefined ? {} : { document }) });
    },
    close: async () => {
      this.calls.push('close');
      this.closing = true;
      await this.closes;
    },
  };
}

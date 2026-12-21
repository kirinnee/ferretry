import { optionalElement, requiredElement, requiredTarget } from './act-target.ts';
import type { BrowserIdleTimer, Running, Viewer } from './runtime-state.ts';
import { openerGroup, sameOriginOrUnplaced } from './opener-group.ts';
import { type AskHeld, BrowserCloseGate, browserDied, protectedForGood } from './close-gate.ts';
import { WorkerLoss } from './worker-loss.ts';
import { PageLifetime } from './lifetime.ts';
import { loginEvidenceSource, recogniseLogin } from '../challenges/recognise.ts';
import type { BrowserLoginFacts } from '../../contract/port.ts';
import { pageOf, PageObservations } from './observations.ts';
import { mergeTotals, type NavigationEvidence, type NavigationTotals } from '../target/lib/navigation-evidence.ts';
import { instantFromEpochMs } from '@ferretry/std';
import {
  BROWSER_MAX_MACHINE_PAGES,
  BROWSER_MAX_PAGES,
  type BrowserStateView,
  DEFAULT_BROWSER_IDENTITY,
} from '../../contract/index.ts';
import type {
  BrowserAction,
  BrowserActionResult,
  BrowserInputEvent,
  BrowserPageActionSnapshot,
  BrowserPageSnapshot,
  BrowserPageSummary,
  BrowserScreencastFrame,
  BrowserStatus,
  BrowserViewport,
} from '../../contract/wire/browser.ts';
import {
  type BrowserDialogInfo,
  BrowserDialogInfoSchema,
  type BrowserPageLifecycleReply,
  type BrowserPageLifecycleRequest,
} from '../../contract/wire/page-lifecycle.ts';
import { type BrowserElementTarget, browserReadModeOf } from '../../contract/wire/target.ts';
import type { SurfaceOpener } from '../../contract/wire/surface.ts';
import type { BrowserAutomation, BrowserPageActed } from './automation.ts';
import type { BrowserCopyPort } from './copy-contracts.ts';
import type { BrowserInputFieldsPort } from '../target/lib/contracts.ts';
import { OpenFence, type PageAdmission } from './open-fence.ts';
import { CAPTURE_WITHHELD_TITLE, type BrowserUploadMode } from './page-acts.ts';
import type { PageScript } from '../../contract/wire/page-script.ts';
import type { ViewerAttachment, ViewerRef, ViewerTerminalSignal } from '../stream/viewer-contracts.ts';
import type { WorkerStagedFile } from '../worker/protocol.ts';
import { type BrowserSignInWatch, pageActLeavesSignIn, toolbarActLeavesSignIn } from '../target/sign-in/watch.ts';

const DEFAULT_BROWSER_VIEWPORT: BrowserViewport = { width: 1280, height: 800 };

export class BrowserSessionError extends Error {
  constructor(
    readonly code: 'not_found' | 'capacity' | 'conflict' | 'not_running' | 'launch_failed' | 'upstream_failed',
    message: string,
  ) {
    super(message);
    this.name = 'BrowserSessionError';
  }
}

/** Starts one identity's browser (the default identity's when none is named). */
export interface BrowserSessionLauncher {
  launch(viewport: BrowserViewport, identity?: string): Promise<BrowserAutomation>;
}

/**
 * How many pages are open across EVERY identity's browser: the caps are per session and per machine, not per identity, so
 * an identity's service asks this before it opens one. Absent, a service counts only its own browser.
 */
export interface BrowserPageQuota {
  session(sessionId: string): number;
  machine(): number;
}

/**
 * When the agent browser stops on its own: after this long with nobody watching any page and nobody
 * acting on one. A forgotten browser would otherwise hold the agent profile for ever.
 */
export interface BrowserIdlePolicy {
  readonly timeoutMs: number;
  after(milliseconds: number, action: () => void): BrowserIdleTimer;
}

/**
 * What a guard may ask of the page it runs for, from inside that page's queue: which document it shows now (the
 * main frame's loaderId), read straight from the browser, never by queueing behind itself. Nothing when the
 * browser cannot tell.
 */
export interface BrowserGuardPage {
  document(): Promise<string | undefined>;
  /** Fixed isolated-world login read, within the queued action; cannot type or invalidate sign-in provenance. */
  login?(names: readonly string[]): Promise<BrowserLoginFacts | undefined>;
  /** The host the page is on now, read from the live page inside its queue; `undefined` when it can't be read. */
  host?(): Promise<string | undefined>;
  /** The top-level origin the page is on now, read from the live page inside its queue; `undefined` when it can't be read. */
  origin?(): Promise<string | undefined>;
  /** The host of the page AND of every frame in it (`undefined` when any cannot be told), read inside its queue. */
  hosts?(): Promise<readonly (string | undefined)[] | undefined>;
  /** What a read of the page and its frames could show now (visible text, accessibility tree, markup), read inside its queue; `undefined` when it can't be read. */
  text?(): Promise<string | undefined>;
  /**
   * Whether the page — or any window of its opener group — shows a live pairing code (it, or a same-origin frame of it,
   * carries the pairing-screen marker), and how many codes have been shown in them so far: read from the live pages by a
   * DOM search, never a page script. Marked, with a count no document has, when the browser cannot say: a guard that
   * refuses on it FAILS CLOSED. Absent: nothing can ask, and a guard that needs it refuses.
   */
  pairingState?(): Promise<BrowserPairingState>;
}

/** The answer when the pages cannot be read, or one of them shows a code: marked, and counts no real group has. */
const UNREADABLE_PAIRING_STATE: BrowserPairingState = {
  marked: true,
  seen: -1,
  pages: -1,
  targets: [],
  totals: { links: {}, lost: 0 },
};

/** What the live pages say about a pairing code (see {@link BrowserGuardPage.pairingState}). */
export interface BrowserPairingState {
  readonly marked: boolean;
  /** The sum of the sighting counts of the page's group; `-1` when it could not be read. */
  readonly seen: number;
  /** How many pages the group had: a window that closed or opened meanwhile changes it. */
  readonly pages: number;
  /**
   * Each page of the group with where the BROWSER says it has been (`../target/lib/navigation-evidence.ts`): not a DOM
   * fact, so a navigation or a swapped frame cannot take it away. A page whose evidence cannot be had is an unreadable
   * group, never an entry without one.
   */
  readonly targets: readonly { readonly id: string; readonly nav: NavigationEvidence }[];
  /**
   * What the WORKER has counted across every page it has watched, the closed and the departed too (pairing links by
   * origin, navigations lost): the group's own pages say it, and so would any other. It only goes up, so a page that left
   * the group or closed meanwhile cannot take a change out of it.
   */
  readonly totals: NavigationTotals;
}

/**
 * Refuses an act from inside its page's own queue, immediately before it runs — a takeover that landed while it
 * waited, or an owner's value pending on or just typed into the page (the input bridge's holds).
 */
export type BrowserActGuard = (page: BrowserGuardPage) => Promise<void | BrowserActAfter>;

/**
 * What a guard hands back to run AFTER its act, in the same queue slot and before the act's answer (or its failure)
 * leaves: it may refuse, and then neither the answer nor the failure's own words are shown. The runtime calls it once,
 * whether the act succeeded or threw, with the page as it is by then.
 */
export type BrowserActAfter = (page: BrowserGuardPage) => Promise<void>;

/**
 * What a ferret's act on its WHOLE browser must pass for each page it touches, run inside that page's own queue and told
 * which page it is about to touch — so what was checked is exactly what the act then does, with no gap between them.
 */
export type BrowserPageGuard = (pageId: string, page: BrowserGuardPage) => Promise<void>;

/**
 * What a ferret's END (stopped, archived or removed) asks of the person's side: `held` says whether a person holds a page
 * now (a take-over the journal still records), asked of the journal of the ferret that OWNS the page (any ferret's, live
 * or ended; absent, the ending one's). The end closes NO page; at most it closes the whole browser, and only when nobody
 * but ferrets ever used it (`BrowserSubsystem.endSession`).
 */
export interface FerretEnd {
  readonly held: (pageId: string, owner?: string) => Promise<boolean>;
}

/** Whether a person holds a page of an owner's now: a take-over the hold journal still records (any ferret's, ended or not). */
export type BrowserHolds = (owner: string, pageId: string) => Promise<boolean>;

/** What a toolbar act may carry besides the action: a ferret's guard, and the page its caller already resolved. */
export interface BrowserActOptions {
  readonly guard?: BrowserPageGuard;
  /**
   * The page the caller resolved for this act (its hold target, its check). When the session now views another page the
   * act is refused with a conflict instead of landing on a page nobody checked.
   */
  readonly pinned?: string;
  /** Who a page this act opens belongs to, as the daemon attests it: a ferret's own page is its own, never a person's. */
  readonly openedBy?: SurfaceOpener;
  /** The credential behind this act is a PERSON's (the route read it from Gate): what they act on is theirs from now on. */
  readonly person?: boolean;
  /**
   * The screen this act comes from (`BROWSER_VIEWER_QUERY`), as its own caller holds it: its own page moves and answers,
   * no other screen's. A screen that is not attached to this session as this caller is refused before anything runs.
   */
  readonly viewer?: ViewerRef;
  /** Which identity's browser a page this act opens goes to (`./identities.ts`); absent, the one the session already uses. */
  readonly identity?: string;
  /**
   * The admission the route took as the request ARRIVED, before any await ({@link BrowserSubsystem.admission}); an open
   * (`start`, `open`, `new-page`) from a lifecycle that has ended since is refused, however long it waited. Absent, it is
   * taken when the act begins.
   */
  readonly admitted?: PageAdmission;
}

/** Told when a page of a session closes, whoever closed it (a tool, the toolbar, the session's end, the browser stopping). */
export interface BrowserPageClosed {
  closed(sessionId: string, pageId: string, lifetime?: string): void;
}

/**
 * The ferrets the browser serves: whether one exists, whether it has `ended` (stopped: it opens no page until it is
 * brought back) and the spoken name a page is grouped under (Ferrets' own).
 */
export interface BrowserSessionDirectory {
  get(
    sessionId: string,
  ): Promise<{ readonly name?: string; readonly secureBrowser?: boolean; readonly ended?: boolean } | undefined>;
}

/** How often a session's release asks the browser again for pages that appeared while it was closing others. */
const RELEASE_ROUNDS = 20;

/** What can be done to ONE named page: the agent tools' browser verbs. */
export type BrowserPageAction = Extract<
  BrowserAction,
  {
    readonly action:
      | 'navigate'
      | 'click'
      | 'type'
      | 'read'
      | 'screenshot'
      | 'back'
      | 'forward'
      | 'reload'
      | 'hover'
      | 'drag'
      | 'mouse'
      | 'press'
      | 'scroll'
      | 'select'
      | 'check'
      | 'fill-form'
      | 'highlight';
  }
>;

/** What a lifecycle request answered, and the dialog the page is waiting on afterwards, if it has one. */
export interface BrowserLifecycleOutcome {
  readonly reply: BrowserPageLifecycleReply;
  readonly dialog?: BrowserDialogInfo;
}

/**
 * What the FILE tools do to one page. Deliberately not part of {@link BrowserAction}: that is the wire a
 * person's toolbar posts, and a host path must never be something it can carry. These come only from the
 * daemon's own file service, which has already confined every path.
 */
export type BrowserFileAction =
  | {
      readonly action: 'upload';
      readonly target: BrowserElementTarget;
      /** Absolute paths the file service resolved and size-checked. */
      readonly paths: readonly string[];
      readonly mode: BrowserUploadMode;
    }
  | { readonly action: 'download'; readonly downloadId?: string }
  | { readonly action: 'pdf' };

/** A file act's answer: the usual status and page, plus the file the browser staged when the act made one. */
export interface BrowserFileResult {
  readonly status: BrowserActionResult['status'];
  readonly result: BrowserPageActionSnapshot;
  readonly staged?: WorkerStagedFile;
}

/** An agent's own script on one page: the page's status, the page as it is now, and what the script returned. */
export interface BrowserScriptResult {
  readonly status: BrowserActionResult['status'];
  readonly result: BrowserPageActed;
  readonly text: string;
  /** The origin of the world the script actually ran in, read before the agent's code ran; absent when unknown. */
  readonly scriptOrigin?: string;
}

/** How a named page is opened. */
export interface BrowserOpenOptions {
  readonly url?: string;
  /** Who opened it, as the daemon attests it: a label on the page, never proof that a person used the browser. */
  readonly openedBy?: SurfaceOpener;
  /** The credential behind this open is a PERSON's: the browser is used by a person from now on. */
  readonly person?: boolean;
  /** A throwaway context with its own cookies and storage, discarded when the page closes. */
  readonly incognito?: boolean;
  /** Which identity's browser opens it (`./identities.ts`); absent, the one the session already uses, else the default. */
  readonly identity?: string;
  /** The admission taken as the request arrived ({@link BrowserSubsystem.admission}); absent, it is taken on entry. */
  readonly admitted?: PageAdmission;
}

export interface BrowserSubsystem {
  /** Capture before awaiting an act: a worker-local page id may be reused. */
  pageLifetime(pageId: string): PageLifetime | undefined;
  /**
   * This session's view of the machine's browser: its own pages, and the one its person is viewing — the one the named
   * screen is viewing, when a screen is named (it must be attached to this session as the caller that holds it).
   */
  status(sessionId: string, viewer?: ViewerRef): Promise<BrowserStatus>;
  /**
   * Opens one live display for `caller` (the authenticated credential or device behind the stream) and mints its viewer
   * id: the screen is its own page from here, bound to that caller, and gone the moment the attachment is.
   */
  attachViewer(
    sessionId: string,
    onFrame: (frame: BrowserScreencastFrame) => void,
    onTerminal: (signal: ViewerTerminalSignal) => void,
    caller: string,
  ): Promise<ViewerAttachment>;
  /** A person's input goes to the page the NAMED live display is showing, and nowhere else. */
  dispatchHumanInput(sessionId: string, input: BrowserInputEvent, viewer: ViewerRef, page?: string): Promise<void>;
  /** A person's toolbar: everything acts on the page this session's person is viewing. */
  /**
   * One toolbar act. `options` carries the ferret's whole-browser guard and the page its caller resolved; `content` is the
   * pairing-screen guard an agent read of the page runs, inside the page's queue right after the `options` guard.
   */
  act(
    sessionId: string,
    action: BrowserAction,
    options?: BrowserActOptions,
    content?: BrowserActGuard,
  ): Promise<BrowserActionResult>;
  /**
   * Empties the browser's clipboard: `true` only when it was CONFIRMED empty. A browser that is not running holds none.
   */
  clearClipboard(): Promise<boolean>;
  /**
   * Opens a page with a human NAME in its own window, starting the browser when it is not running. A
   * name already in use in this session is refused, and so is a page past the session's or the
   * machine's cap — refused, never hidden.
   */
  openPage(sessionId: string, name: string, options?: BrowserOpenOptions): Promise<BrowserPageSummary>;
  /**
   * Acts on this session's page with this name (or id) — and on nothing else: no tab is activated, and
   * a person viewing another page is never moved. `guard` runs inside the page's own queue,
   * immediately before anything happens, and may refuse.
   */
  actOnPage(
    sessionId: string,
    key: string,
    action: BrowserPageAction,
    guard?: BrowserActGuard,
  ): Promise<BrowserActionResult>;
  /**
   * A page-lifecycle request on this session's page: answer its dialog, wait a moment for a condition,
   * read its console or network log, or emulate a device. A dialog answer and a log read are NOT queued
   * behind the page's other work — the work in front of them may be stuck on that very dialog.
   */
  lifecycleOnPage(
    sessionId: string,
    key: string,
    request: BrowserPageLifecycleRequest,
    guard?: BrowserActGuard,
  ): Promise<BrowserLifecycleOutcome>;
  /** Names a page of this session that has no name — a popup its page opened — and credits `openedBy` with it. */
  adoptPage(sessionId: string, key: string, name: string, openedBy?: SurfaceOpener): Promise<BrowserPageSummary>;
  /**
   * An agent's own script on this session's page (`browser.eval`), in an isolated world: the same
   * queue, guard and rules as {@link actOnPage}. Whether the owner allows it is the caller's to check.
   */
  scriptOnPage(
    sessionId: string,
    key: string,
    script: PageScript,
    guard?: BrowserActGuard,
  ): Promise<BrowserScriptResult>;
  /** The file tools' acts on this session's page: the same queue, guard and rules as {@link actOnPage}. */
  filesOnPage(
    sessionId: string,
    key: string,
    action: BrowserFileAction,
    guard?: BrowserActGuard,
  ): Promise<BrowserFileResult>;
  /**
   * The input bridge's look, picture or write on this session's page with this name (or id), run in the page's
   * own queue so no act of the agent lands between the bridge's check and its write. Refuses (`not_found`) a
   * page that is not this session's, or a browser that is not running: the bridge reads that as "gone".
   */
  inputOnPage<T>(
    sessionId: string,
    key: string,
    work: (fields: BrowserInputFieldsPort, pageId: string, lifetime?: PageLifetime) => Promise<T>,
  ): Promise<T>;
  /**
   * The host of this session's page `key` and of every frame in it, read from the live page and not through its queue (nothing
   * is acted on): for what a LISTING or a status may say of a page a sealed value covers. `undefined` when the browser is not
   * running or any host cannot be told (the caller then fails closed).
   */
  pageHosts(sessionId: string, key: string): Promise<readonly (string | undefined)[] | undefined>;
  /** Closes this session's page with this name (or id). An incognito page's whole context goes with it. */
  closePage(sessionId: string, key: string, guard?: BrowserActGuard): Promise<void>;
  /**
   * A person used the browser that holds this session's page `key` (a person's browser-tools call, a take-over landing):
   * the browser's persistent person mark is set, and no ferret's end or idle clock closes it. Never reset within a run.
   */
  personActedOn(sessionId: string, key: string): void;
  /**
   * Admission to open a page, taken as a request arrives and before anything it waits for (`BrowserOpenOptions.admitted`):
   * it refuses once the session has ended since, however late the open gets its turn.
   */
  admission(sessionId: string): PageAdmission;
  /** A session ended: every page it owns closes, and every incognito context it held is discarded. */
  releaseSession(sessionId: string, guard?: BrowserPageGuard): Promise<void>;
  /**
   * A session ended for good (its ferret stopped, was archived or removed): no page opens for it from now until it is
   * drained, and every open already asked for settles first. Then NO individual page is closed; the browser the ferret
   * used is closed as a whole only when no other live ferret has a page in it and the close gate finds nothing that
   * protects it (`./close-gate.ts`). Otherwise it is left running, and the idle clock asks the same gate later.
   */
  endSession(sessionId: string, ending?: FerretEnd): Promise<void>;
  /** Closes the browser. `sentence` is what the pages watching it are told (a short reason); absent, "browser stopped". */
  closeAll(sentence?: string): Promise<void>;
}

/** One identity's Chrome, shared by sessions over a dedicated agent profile. Each session owns its pages;
 * incognito pages use throwaway storage. Every act, input, stream and serial queue belongs to one page. */
/** Most live displays one session has at once: a full session refuses the next attach, it never drops one that is watching. */
export const MAX_VIEWERS_PER_SESSION = 64;

export class BrowserSessionService implements BrowserSubsystem {
  private run: Running | undefined;
  private starting: Promise<Running> | undefined;
  /** The only thing that closes this service's browser, whatever asked for it (`./close-gate.ts`). */
  private readonly gate = new BrowserCloseGate({
    current: () => this.run,
    opening: () => this.opening,
    acting: () => this.acting,
    ownerOf: (run, page) => this.ownerOf(run, page),
    refresh: async run => await this.refresh(run),
    ended: run => this.toldAll(run),
    forget: run => {
      if (this.run === run) this.run = undefined;
    },
  });
  /** What happens to a browser whose worker died while its Chrome runs on (`./worker-loss.ts`). */
  private readonly loss = new WorkerLoss({
    gate: this.gate,
    now: () => this.now(),
    held: () => this.askHeld(),
    settle: run => this.settleOwners(run),
    refresh: async run => await this.refresh(run),
    cast: async (run, viewer) => await this.cast(run, viewer),
    refused: sentence => new BrowserSessionError('upstream_failed', sentence),
  });
  /** Page opens (and starts) that have been asked for and have not answered yet, whoever asked. */
  private opening = 0;
  /** Opens (and starts) in flight, per session: an end waits for them and refuses new ones (`./open-fence.ts`). */
  private readonly fence = new OpenFence(() => new BrowserSessionError('not_running', 'this session has ended'));
  /** Work admitted to a page's queue (waiting or running) and not settled: the browser is in use while it is above zero. */
  private acting = 0;
  private readonly serial = new Map<string, Promise<void>>();
  /** Session id → the agent's spoken name (its first name, else its task title), as last read. */
  private readonly sessionNames = new Map<string, string>();
  /** Sessions started in secure browser mode, as Ferrets last said: every page they open is a throwaway one. */
  private readonly secure = new Set<string>();

  constructor(
    private readonly sessions: BrowserSessionDirectory,
    private readonly launcher: BrowserSessionLauncher,
    private readonly now: () => number,
    private readonly idle?: BrowserIdlePolicy,
    /** Told when an act may have changed who a page signs in, whoever made it (`../target/sign-in/watch.ts`). */
    private readonly signIns?: BrowserSignInWatch,
    /** Told when a page closes: the daemon half publishes `PageChanged` `closed`. A wake-up, so it never fails a close. */
    private readonly pageClosed?: BrowserPageClosed,
    /** The identity whose ONE browser this service runs (`./identities.ts` holds one service per identity). */
    private readonly identity: string = DEFAULT_BROWSER_IDENTITY,
    private readonly quota?: BrowserPageQuota,
    /** Whether a person holds a page of an owner's (the hold journal): asked before every reclaim. */
    private readonly holds?: BrowserHolds,
  ) {}

  admission(sessionId: string): PageAdmission {
    return this.fence.admit(sessionId);
  }

  personActedOn(_sessionId: string, _key: string): void {
    this.usedByPerson(this.run);
  }

  /** The ONE place the person mark is set from a person's own act. A browser already closed takes no mark: the act is refused. */
  private usedByPerson(run: Running | undefined): void {
    if (run !== undefined && !run.closed) run.personActed = true;
  }

  /** Whether this session has a page with this name or id in this identity's running browser. */
  owns(sessionId: string, key: string): boolean {
    return this.run !== undefined && this.page(this.run, sessionId, key) !== undefined;
  }

  ownsId(sessionId: string, key: string): boolean {
    return this.run !== undefined && this.owned(this.run, sessionId).some(page => page.id === key);
  }

  /** The machine-local profile only when this held page is positively known to use its shared context. */
  async profileOf(sessionId: string, key: string): Promise<string | undefined> {
    const page = this.run === undefined || this.run.closed ? undefined : this.page(this.run, sessionId, key);
    return page?.incognito === false ? this.identity : undefined;
  }

  /** How many pages this session has open in this identity's browser, as last reported. */
  sessionPageCount(sessionId: string): number {
    return this.run === undefined ? 0 : this.owned(this.run, sessionId).length;
  }

  /** How many session pages (popups included) this identity's browser has open, as last reported. */
  machinePageCount(): number {
    return this.run === undefined ? 0 : this.sessionPages(this.run);
  }

  async status(sessionId: string, viewer?: ViewerRef): Promise<BrowserStatus> {
    await this.requireSession(sessionId);
    const run = this.run;
    if (run === undefined) return this.stopped(sessionId);
    const viewed = this.viewedPage(run, sessionId, viewer);
    if (viewed !== undefined) {
      // A viewed page that closed inside Chrome cannot describe the list: ask for the list itself.
      await this.refresh(run, viewed).catch((error: unknown) => {
        // A browser no worker drives for now is told as it was last seen.
        if (run.undriven !== true) throw error;
      });
    }
    return this.project(run, sessionId, viewer);
  }

  async act(
    sessionId: string,
    action: BrowserAction,
    options: BrowserActOptions = {},
    content?: BrowserActGuard,
  ): Promise<BrowserActionResult> {
    const admitted = options.admitted ?? this.fence.admit(sessionId);
    const session = await this.requireSession(sessionId);
    const { guard, pinned, openedBy, viewer } = options;
    // A person's toolbar and address bar: they use this browser from now on. Asking for it to stop is not using it.
    if (options.person === true && action.action !== 'stop') this.usedByPerson(this.run);
    // A screen that is not this caller's, or no longer attached, is refused before anything runs or moves.
    if (viewer !== undefined) this.requireScreen(this.run, sessionId, viewer);
    if (action.action === 'stop') {
      // Only a browser this ferret has used is a person's to stop here: every identity's service hears the same stop.
      const used =
        this.run !== undefined &&
        (this.owned(this.run, sessionId).length > 0 || [...this.run.closedOwners.values()].includes(sessionId));
      // Every page the stop will close is asked FIRST: one that is not the caller's to close refuses the whole stop and
      // nothing is closed. Each is asked again in its own queue as it closes.
      if (guard !== undefined && this.run !== undefined) {
        const run = this.run;
        for (const page of this.owned(run, sessionId)) await guard(page.id, this.guardPage(run, page.id));
      }
      this.signIns?.forget(sessionId);
      await this.releaseSession(sessionId, guard);
      // The machine has ONE Chrome that every ferret's pages share. Asking it to stop is asking for it to be gone when
      // nothing else needs it: once no session holds a page and nobody is watching, it is closed at once (as v4's
      // per-ferret browser was) instead of idling on to its timeout. Another ferret's pages keep it running.
      // A page still being opened has no owner until Chrome answers, so it is counted from the moment its session asked
      // (`opening`), not from when it lands: stopping here would close Chrome under it.
      if (this.run !== undefined) await this.gate.reclaim(this.run, options.person === true && used ? 'stop' : 'empty');
      return { status: await this.status(sessionId) };
    }
    if (action.action === 'start' || action.action === 'open' || action.action === 'new-page') {
      this.assertLive(session);
      admitted();
      const settled = this.fence.begin(sessionId);
      this.opening += 1;
      try {
        const run = await this.ensure();
        if (options.person === true) this.usedByPerson(run);
        const viewed = this.viewedPage(run, sessionId, viewer);
        if (action.action !== 'new-page' && viewed !== undefined) this.assertPinned(pinned, viewed);
        if (action.action === 'new-page' || viewed === undefined) {
          const opened = await this.openIn(run, sessionId, {
            admitted,
            ...(action.action !== 'start' && action.url !== undefined ? { url: action.url } : {}),
            ...(action.action === 'new-page' && action.incognito === true ? { incognito: true } : {}),
          });
          if (openedBy !== undefined) run.openers.set(opened.actedPageId, openedBy);
          await this.view(run, sessionId, opened.actedPageId, viewer);
          return { status: this.project(run, sessionId, viewer), result: opened };
        }
        if (action.action === 'start' || action.url === undefined)
          return { status: this.project(run, sessionId, viewer) };
        const url = action.url;
        return await this.onPage(
          run,
          viewed,
          async () => {
            this.signIns?.cleared(sessionId, viewed);
            return await run.driver.navigate(viewed, url);
          },
          sessionId,
          guard,
          undefined,
          viewer,
        );
      } finally {
        settled();
        this.opening -= 1;
        await this.reclaimIfEmpty(this.run);
      }
    }
    const run = this.requireRunning();
    if (action.action === 'activate-page' || action.action === 'close-page') {
      const page = this.requirePage(run, sessionId, action.pageId);
      // A ferret's act waits its turn in the page's queue and is asked there; a person's never has, and still does not.
      const turn = async (work: () => Promise<void>): Promise<void> =>
        guard === undefined ? await work() : await this.exclusive(page.id, work);
      if (action.action === 'activate-page') {
        await turn(async () => {
          await guard?.(page.id, this.guardPage(run, page.id));
          await this.view(run, sessionId, page.id, viewer);
        });
        return { status: await this.status(sessionId, viewer), result: { ...run.snapshot, actedPageId: page.id } };
      }
      await turn(async () => {
        await guard?.(page.id, this.guardPage(run, page.id));
        this.signIns?.cleared(sessionId, page.id);
        await this.closeIn(run, sessionId, page.id);
      });
      return { status: await this.status(sessionId, this.stillShown(sessionId, viewer)) };
    }
    const viewed = this.viewedPage(run, sessionId, viewer);
    if (viewed === undefined) throw new BrowserSessionError('not_running', 'this session has no browser page open');
    this.assertPinned(pinned, viewed);
    // Who posted it is not known (the owner's address bar or a ferret's `fy browser`): anything but a read clears who
    // the page signs in, before it runs, so an act that fails partway leaves nothing behind either.
    return await this.onPage(
      run,
      viewed,
      async () => {
        if (!toolbarActLeavesSignIn(action)) this.signIns?.cleared(sessionId, viewed);
        return await this.perform(run, viewed, action);
      },
      sessionId,
      guard,
      content,
      viewer,
    );
  }

  async openPage(sessionId: string, name: string, options: BrowserOpenOptions = {}): Promise<BrowserPageSummary> {
    const admitted = options.admitted ?? this.fence.admit(sessionId);
    this.assertLive(await this.requireSession(sessionId));
    admitted();
    const settled = this.fence.begin(sessionId);
    this.opening += 1;
    try {
      const run = await this.ensure();
      // Marked before the page opens. The opener says nothing here: the machine's own sign-in page is labelled `local` too.
      if (options.person === true) this.usedByPerson(run);
      if (this.page(run, sessionId, name) !== undefined)
        throw new BrowserSessionError('conflict', `this session already has a browser page named ${name}`);
      const opened = await this.openIn(run, sessionId, { ...options, admitted });
      run.names.set(opened.actedPageId, name);
      if (options.openedBy !== undefined) run.openers.set(opened.actedPageId, options.openedBy);
      return this.named(run, opened.actedPageId);
    } finally {
      settled();
      this.opening -= 1;
      await this.reclaimIfEmpty(this.run);
    }
  }

  pageLifetime(pageId: string): PageLifetime | undefined {
    return this.run?.closed === false ? this.run.lifetimes.get(pageId) : undefined;
  }

  async actOnPage(
    sessionId: string,
    key: string,
    action: BrowserPageAction,
    guard?: BrowserActGuard,
  ): Promise<BrowserActionResult> {
    await this.requireSession(sessionId);
    const run = this.requireRunning();
    const page = this.requirePage(run, sessionId, key);
    return await this.exclusive(page.id, async () => {
      return await this.guarded(guard, run, page.id, async () => {
        // Cleared BEFORE an act that may change who the page signs in, and after ANY act that failed partway (a fill that
        // typed the email and then broke, an Enter that timed out after the page moved): the agent tools put a record
        // back only from what they saw a finished act do.
        if (!pageActLeavesSignIn(action)) this.signIns?.cleared(sessionId, page.id);
        let result: BrowserPageActionSnapshot;
        try {
          result = await this.perform(run, page.id, action);
        } catch (error) {
          this.signIns?.cleared(sessionId, page.id);
          throw error;
        }
        this.observe(run, pageOf(result));
        this.touch(run);
        return { status: this.project(run, sessionId), result };
      });
    });
  }

  async inputOnPage<T>(
    sessionId: string,
    key: string,
    work: (fields: BrowserInputFieldsPort, pageId: string, lifetime?: PageLifetime) => Promise<T>,
  ): Promise<T> {
    await this.requireSession(sessionId);
    const run = this.requireRunning();
    const page = this.requirePage(run, sessionId, key);
    return await this.exclusive(page.id, async () => {
      this.touch(run);
      const lifetime = run.lifetimes.get(page.id);
      if (lifetime?.live !== true) throw new Error('the page lifetime ended');
      return await work(run.driver, page.id, lifetime);
    });
  }

  async pageHosts(sessionId: string, key: string): Promise<readonly (string | undefined)[] | undefined> {
    const run = this.run;
    if (run === undefined || run.closed) return undefined;
    const page = this.requirePage(run, sessionId, key);
    return await this.guardPage(run, page.id).hosts?.();
  }

  /** Secure copy's read of one page, in that page's own queue (copy-contracts.ts). */
  async copyOnPage<T>(
    sessionId: string,
    key: string,
    {
      work,
      guard,
    }: { readonly work: (copy: BrowserCopyPort, pageId: string) => Promise<T>; readonly guard?: BrowserActGuard },
  ): Promise<T> {
    await this.requireSession(sessionId);
    const run = this.requireRunning();
    const page = this.requirePage(run, sessionId, key);
    return await this.exclusive(page.id, async () => {
      // The same in-queue check an agent's act gets: a takeover or a hold that landed while the copy waited wins.
      await guard?.(this.guardPage(run, page.id));
      this.touch(run);
      return await work(run.driver, page.id);
    });
  }

  async lifecycleOnPage(
    sessionId: string,
    key: string,
    request: BrowserPageLifecycleRequest,
    guard?: BrowserActGuard,
  ): Promise<BrowserLifecycleOutcome> {
    await this.requireSession(sessionId);
    const run = this.requireRunning();
    const page = this.requirePage(run, sessionId, key);
    const perform = async (): Promise<BrowserLifecycleOutcome> => {
      // Answering a dialog may let the page leave (a beforeunload) or hand it a typed answer (a prompt).
      if (request.op === 'dialog') this.signIns?.cleared(sessionId, page.id);
      const answered = await run.driver.lifecycle(page.id, request);
      this.observe(run, pageOf(answered));
      if (request.op === 'emulate') {
        const { viewport, reset } = request.emulation;
        if (reset === true) run.viewports.delete(page.id);
        if (viewport !== undefined) run.viewports.set(page.id, viewport);
      }
      this.touch(run);
      return { reply: answered.lifecycle, ...(answered.dialog === undefined ? {} : { dialog: answered.dialog }) };
    };
    // Not queued behind the page's other work, but still work in the browser: counted like any act, for the idle clock.
    if (request.op === 'dialog' || request.op === 'console' || request.op === 'network')
      return await this.counted(async () => await this.guarded(guard, run, page.id, perform));
    return await this.exclusive(page.id, async () => await this.guarded(guard, run, page.id, perform));
  }

  async adoptPage(sessionId: string, key: string, name: string, openedBy?: SurfaceOpener): Promise<BrowserPageSummary> {
    await this.requireSession(sessionId);
    const run = this.requireRunning();
    await this.refresh(run);
    const page = this.requirePage(run, sessionId, key);
    const named = run.names.get(page.id);
    if (named !== undefined) throw new BrowserSessionError('conflict', `that page already has the name ${named}`);
    if (this.page(run, sessionId, name) !== undefined)
      throw new BrowserSessionError('conflict', `this session already has a browser page named ${name}`);
    run.owners.set(page.id, sessionId);
    run.names.set(page.id, name);
    if (openedBy !== undefined) run.openers.set(page.id, openedBy);
    return this.named(run, page.id);
  }

  async filesOnPage(
    sessionId: string,
    key: string,
    action: BrowserFileAction,
    guard?: BrowserActGuard,
  ): Promise<BrowserFileResult> {
    await this.requireSession(sessionId);
    const run = this.requireRunning();
    const page = this.requirePage(run, sessionId, key);
    return await this.exclusive(page.id, async () => {
      return await this.guarded(guard, run, page.id, async () => {
        let staged: WorkerStagedFile | undefined;
        let result: BrowserPageActionSnapshot;
        if (action.action === 'upload')
          result = await run.driver.upload(page.id, action.target, action.paths, action.mode);
        else {
          const done =
            action.action === 'download'
              ? await run.driver.download(page.id, action.downloadId)
              : await run.driver.pdf(page.id);
          const { staged: file, ...snapshot } = done;
          staged = file;
          result = snapshot;
        }
        this.observe(run, pageOf(result));
        this.touch(run);
        return { status: this.project(run, sessionId), result, ...(staged === undefined ? {} : { staged }) };
      });
    });
  }

  async scriptOnPage(
    sessionId: string,
    key: string,
    script: PageScript,
    guard?: BrowserActGuard,
  ): Promise<BrowserScriptResult> {
    await this.requireSession(sessionId);
    const run = this.requireRunning();
    const page = this.requirePage(run, sessionId, key);
    return await this.exclusive(page.id, async () => {
      return await this.guarded(guard, run, page.id, async () => {
        // A script can type or choose an account on any page of the session: who they sign in is no longer known.
        this.signIns?.forget(sessionId);
        const { text, scriptOrigin, ...result } = await run.driver.evaluate(page.id, script);
        this.observe(run, pageOf(result));
        this.touch(run);
        return {
          status: this.project(run, sessionId),
          result,
          text,
          ...(scriptOrigin === undefined ? {} : { scriptOrigin }),
        };
      });
    });
  }

  async closePage(sessionId: string, key: string, guard?: BrowserActGuard): Promise<void> {
    await this.requireSession(sessionId);
    const run = this.requireRunning();
    const page = this.requirePage(run, sessionId, key);
    await this.exclusive(page.id, async () => {
      await guard?.(this.guardPage(run, page.id));
      await this.closeIn(run, sessionId, page.id);
    });
  }

  async releaseSession(sessionId: string, guard?: BrowserPageGuard): Promise<void> {
    const run = this.run;
    if (run === undefined) return;
    const asked = new Set<string>();
    // An act that was running in a page while it waited to close can open a popup: the browser is asked again, after
    // each pass, until it lists no page of this session that has not been closed once.
    for (let round = 0; round < RELEASE_ROUNDS && !run.closed; round += 1) {
      // A list that cannot be read leaves what is already known.
      await this.refresh(run).catch(() => undefined);
      const pages = this.owned(run, sessionId).filter(page => !asked.has(page.id));
      if (pages.length === 0) break;
      for (const page of pages) {
        asked.add(page.id);
        await this.exclusive(page.id, async () => {
          // A refusal is the caller's to hear; only a close that failed is let go, as a session's end always did.
          await guard?.(page.id, this.guardPage(run, page.id));
          await this.closeIn(run, sessionId, page.id).catch(() => undefined);
        });
      }
    }
    run.viewed.delete(sessionId);
  }

  async endSession(sessionId: string, ending?: FerretEnd): Promise<void> {
    await this.fence.end(sessionId, async () => await this.reclaimAfterEnd(sessionId, ending));
  }

  /**
   * A ferret ended. No page is closed. The browser it has pages in is offered to the close gate, unless another live ferret
   * has a page there too.
   */
  private async reclaimAfterEnd(sessionId: string, ending?: FerretEnd): Promise<void> {
    const run = this.run;
    if (run === undefined || run.closed || this.owned(run, sessionId).length === 0) return;
    // Every OTHER session with a page here is asked whether it is still live; a directory that cannot say counts as live.
    const others = this.otherOwners(run, sessionId);
    for (const other of others) {
      const live = await this.sessions.get(other).then(
        found => found !== undefined && found.ended !== true,
        () => true,
      );
      if (live) return;
    }
    await this.gate.reclaim(run, 'ended', {
      held: ending?.held ?? this.askHeld(),
      still: () => this.otherOwners(run, sessionId).every(other => others.includes(other)),
    });
  }

  private askHeld(): AskHeld | undefined {
    const holds = this.holds;
    return holds === undefined ? undefined : async (pageId, owner) => await holds(owner, pageId);
  }

  /** The sessions other than `sessionId` that own a page here now (a popup counts for its opener's session). */
  private otherOwners(run: Running, sessionId: string): readonly string[] {
    const found = new Set<string>();
    for (const page of run.snapshot.pages) {
      if (run.closedPages.has(page.id)) continue;
      const owner = this.ownerOf(run, page);
      if (owner !== undefined && owner !== sessionId) found.add(owner);
    }
    return [...found];
  }

  async attachViewer(
    sessionId: string,
    frame: (frame: BrowserScreencastFrame) => void,
    terminal: (signal: ViewerTerminalSignal) => void,
    caller: string,
  ): Promise<ViewerAttachment> {
    await this.requireSession(sessionId);
    const run = this.requireRunning();
    await this.loss.recover(run);
    // A new screen starts on the page the session's own view shows; from here its page is its own.
    const pageId = this.viewedPage(run, sessionId);
    if (pageId === undefined) throw new BrowserSessionError('not_running', 'this session has no browser page open');
    // A full session refuses the newcomer. A screen that is watching is never the one that pays for it.
    if ([...run.viewers].filter(each => each.sessionId === sessionId).length >= MAX_VIEWERS_PER_SESSION)
      throw new BrowserSessionError(
        'capacity',
        `this ferret's browser already has ${MAX_VIEWERS_PER_SESSION} screens watching it; close one to open another`,
      );
    const viewer: Viewer = { sessionId, id: crypto.randomUUID(), caller, pageId, frame, terminal };
    run.viewers.add(viewer);
    try {
      await this.cast(run, viewer);
    } catch (error) {
      run.viewers.delete(viewer);
      throw error;
    }
    let detached = false;
    return {
      viewerId: viewer.id,
      detach: () => {
        if (detached) return;
        detached = true;
        run.viewers.delete(viewer);
        void run.driver.stopScreencast(viewer.pageId, viewer.frame).catch(() => undefined);
        this.touch(run);
      },
    };
  }

  /**
   * A person's input goes to the page the NAMED live display is showing — the very page its screencast is on, read from the
   * attachment itself and never worked out again from what the session or a newer page says — and nowhere else.
   */
  async dispatchHumanInput(
    sessionId: string,
    input: BrowserInputEvent,
    viewer: ViewerRef,
    page?: string,
  ): Promise<void> {
    const run = this.requireRunning();
    const { pageId } = this.requireScreen(run, sessionId, viewer);
    // `page` is the page the person was looking at: a screen that has just been moved to another page, or to another
    // identity's Chrome, is not showing it any more, so what was meant for it is dropped and lands nowhere else.
    if (page !== undefined && page !== pageId) return;
    // A person typing or pressing in the live view (an account tile in a chooser, the "pick the account" hand-off) may be
    // signing someone else in: who the session's pages sign in is no longer known. A move, a wheel or a release is not.
    if (input.kind !== 'mouse' || input.type === 'mousePressed') this.signIns?.forget(sessionId);
    // Any input at all means a person used this browser: Ferretry will leave it running.
    this.usedByPerson(run);
    await run.driver.dispatchInput(pageId, input);
  }

  /** The machine browser as a whole: whether it runs, since when, and the proxy it started with. */
  overview(): BrowserStateView {
    if (this.gate.closing !== undefined) return { state: 'stopping' };
    const run = this.run;
    if (run === undefined) return { state: this.starting === undefined ? 'stopped' : 'starting' };
    return {
      state: 'running',
      startedAt: run.startedAt,
      ...(run.driver.proxy === undefined ? {} : { proxy: run.driver.proxy }),
    };
  }

  async closeAll(sentence?: string): Promise<void> {
    await this.gate.order(this.starting, sentence);
  }

  async clearClipboard(): Promise<boolean> {
    const run = this.run;
    // No browser, no clipboard of its: a restarted private browser starts empty.
    if (run === undefined) return true;
    return await run.driver.clearClipboard().catch(() => false);
  }

  /** The machine's browser, started on first need; concurrent first needs share one launch. */
  private async ensure(): Promise<Running> {
    for (;;) {
      while (this.gate.closing !== undefined) await this.gate.closing;
      const run = this.run;
      if (run === undefined) break;
      if (run.undriven !== true) return run;
      await this.loss.recover(run).catch((error: unknown) => {
        // One the gate closed meanwhile is replaced by a fresh one.
        if (!run.closed) throw error;
      });
    }
    this.starting ??= this.launch().finally(() => {
      this.starting = undefined;
    });
    return await this.starting;
  }

  private async launch(): Promise<Running> {
    let driver: BrowserAutomation | undefined;
    try {
      driver = await this.launcher.launch(DEFAULT_BROWSER_VIEWPORT, this.identity);
      let lost = false;
      driver.onWorkerLost?.(() => {
        lost = true;
        const run = this.run;
        if (run !== undefined && run.driver === driver) void this.loss.lost(run).catch(() => undefined);
      });
      const closedPages = new Set<string>();
      driver.onPageClosed?.(pageId => {
        closedPages.add(pageId);
        const run = this.run;
        if (run === undefined || run.closed || run.driver !== driver) return;
        const page = run.seen.get(pageId);
        if (page !== undefined) this.release(run, this.ownerOf(run, page), pageId);
        void this.reconcileClose(run, pageId).catch(() => undefined);
      });
      const initial = pageOf(await driver.location());
      const snapshot = { ...initial, pages: initial.pages.filter(page => !closedPages.has(page.id)) };
      const run: Running = {
        driver,
        startedAt: instantFromEpochMs(this.now()),
        snapshot,
        seen: new PageObservations(snapshot.pages),
        lifetimes: new Map(snapshot.pages.map(page => [page.id, new PageLifetime()])),
        closedPages,
        closed: false,
        closingPages: 0,
        viewers: new Set(),
        owners: new Map(),
        closedOwners: new Map(),
        names: new Map(),
        openers: new Map(),
        startup: new Map(snapshot.pages.map(page => [page.id, page.url])),
        launchBlank: new Set(
          snapshot.pages
            .filter(
              page =>
                page.url === 'about:blank' && page.title !== CAPTURE_WITHHELD_TITLE && page.openerId === undefined,
            )
            .map(page => page.id),
        ),
        personActed: false,
        viewed: new Map(),
        viewports: new Map(),
      };
      this.run = run;
      void driver.unexpectedExit.then(() => this.ended(run));
      if (lost) void this.loss.lost(run).catch(() => undefined);
      this.touch(run);
      return run;
    } catch (error) {
      // The launcher already handed us a live Chrome, even if its first snapshot never arrived. Its close also owns
      // the private X display; finish that teardown before this launch settles or shutdown/admission can pass it.
      if (driver !== undefined) await this.gate.discard(driver);
      if (this.run?.driver === driver) this.run = undefined;
      throw error instanceof BrowserSessionError
        ? error
        : new BrowserSessionError('launch_failed', error instanceof Error ? error.message : 'browser launch failed');
    }
  }

  /** A new page for this session, in its own window, inside both caps. */
  private async openIn(
    run: Running,
    sessionId: string,
    options: BrowserOpenOptions,
  ): Promise<BrowserPageActionSnapshot> {
    return await this.exclusive('', async () => {
      // A session whose end has begun opens nothing more, whatever launched the browser for it: neither one still
      // being applied nor one that came and went while this request waited its turn.
      this.fence.assertOpen(sessionId);
      options.admitted?.();
      // Read the pages fresh: a popup a click opened since the last act counts toward both caps.
      await this.refresh(run);
      if ((this.quota?.session(sessionId) ?? this.owned(run, sessionId).length) >= BROWSER_MAX_PAGES)
        throw new BrowserSessionError(
          'capacity',
          `this session already has ${String(BROWSER_MAX_PAGES)} browser pages open; close one before opening another`,
        );
      // Every page that belongs to a session counts — the popups an agent's clicks opened included.
      if ((this.quota?.machine() ?? this.sessionPages(run)) >= BROWSER_MAX_MACHINE_PAGES)
        throw new BrowserSessionError(
          'capacity',
          `this machine's browser already has ${String(BROWSER_MAX_MACHINE_PAGES)} pages open; close one before opening another`,
        );
      // Two steps, so a worker that dies at any point leaves no tab that counts as a person's: the tab is made BLANK, its owner
      // is written down, and only then does it go anywhere. One made and never told of is still blank (`observe`).
      run.unplacedOpen = true;
      const blank = await run.driver.newPage({
        // A secure ferret's pages share ONE throwaway context, kept until its last page closes; an explicit incognito page
        // of an ordinary ferret still gets its own, closed with its last page.
        ...(this.secure.has(sessionId)
          ? { incognito: true, secureContext: sessionId }
          : options.incognito === true
            ? { incognito: true }
            : {}),
      });
      run.owners.set(blank.actedPageId, sessionId);
      run.unplacedOpen = false;
      this.observe(run, pageOf(blank));
      const opened = options.url === undefined ? blank : await this.firstVisit(run, sessionId, blank, options.url);
      if (!run.viewed.has(sessionId)) run.viewed.set(sessionId, opened.actedPageId);
      this.touch(run);
      return opened;
    });
  }

  /** Sends a page just opened to its address. One that does not get there is closed: nobody is given it. */
  private async firstVisit(
    run: Running,
    sessionId: string,
    { actedPageId }: BrowserPageActionSnapshot,
    url: string,
  ): Promise<BrowserPageActionSnapshot> {
    try {
      const arrived = withoutDialog(await run.driver.navigate(actedPageId, url));
      this.observe(run, pageOf(arrived));
      return arrived;
    } catch (error) {
      // With its worker dead it cannot be closed here: it stays this ferret's, so it goes with the browser.
      await this.closeIn(run, sessionId, actedPageId).catch(() => undefined);
      throw error;
    }
  }

  private async closeIn(run: Running, sessionId: string, pageId: string): Promise<void> {
    // Native close events precede the request's reply. Keep the worker until all close replies arrive,
    // without queueing a person's Close behind an agent act it may need to unstick (e.g. a dialog).
    run.closingPages += 1;
    let reconciled = false;
    try {
      const result = await run.driver.closePage(pageId);
      // A successful daemon close confirms this id ended even when its answer carries an older page list.
      run.closedPages.add(pageId);
      this.observe(run, pageOf(result));
      // Keep the opener's ownership until a live list has attributed any newly reported popup.
      await this.refresh(run);
      reconciled = true;
      if (run.seen.has(pageId) || run.owners.has(pageId)) this.release(run, sessionId, pageId);
      this.touch(run);
    } finally {
      run.closingPages -= 1;
      if (reconciled) await this.reclaimIfEmpty(run);
    }
  }

  /** Native closes can precede the first list containing a popup. Reconcile before forgetting its opener. */
  private async reconcileClose(run: Running, pageId: string): Promise<void> {
    run.closingPages += 1;
    try {
      await this.refresh(run);
      const page = run.seen.get(pageId);
      if (page !== undefined) this.release(run, this.ownerOf(run, page), pageId);
    } catch {
      // An unreadable list cannot prove the profile is empty; a later refresh can reconcile its pages.
      return;
    } finally {
      run.closingPages -= 1;
    }
    await this.reclaimIfEmpty(run);
  }

  /** The disk lease is still owned by Chrome; its existing teardown releases it only after both children die. */
  private async reclaimIfEmpty(run: Running | undefined): Promise<void> {
    if (run !== undefined) await this.gate.reclaim(run, 'empty');
  }

  /** Capture ordering BEFORE the asynchronous list, whose enrichment can finish after a different page's act. */
  private async refresh(run: Running, viewed?: string): Promise<void> {
    await this.loss.recover(run);
    const before = run.seen.generation;
    const listed =
      viewed === undefined
        ? await run.driver.location()
        : await run.driver.location(viewed).catch(async () => await run.driver.location());
    this.observe(run, pageOf(listed), before);
  }

  /** Fresh lists end only older observations; act answers only add pages. Confirmed closes win both. */
  private observe(run: Running, next: BrowserPageSnapshot, before?: number): void {
    if (run.closed) return;
    next = { ...next, pages: next.pages.filter(page => !run.closedPages.has(page.id)) };
    // Blank only on positive evidence: a readable blank address. A page whose capture is withheld is reported as blank
    // whatever it shows, so it is never taken for one: an unowned tab that may be content keeps the browser open.
    if (run.unplacedOpen === true)
      for (const page of next.pages)
        if (
          page.url === 'about:blank' &&
          page.title !== CAPTURE_WITHHELD_TITLE &&
          page.openerId === undefined &&
          !run.seen.has(page.id)
        )
          run.startup.set(page.id, page.url);
    // A launch's own blank tab stays confirmed until a READABLE list shows it anywhere else. A withheld one says nothing.
    for (const page of next.pages)
      if (run.launchBlank.has(page.id) && page.title !== CAPTURE_WITHHELD_TITLE && page.url !== 'about:blank')
        run.launchBlank.delete(page.id);
    const gone = run.seen.record(next.pages, before);
    for (const page of next.pages) if (!run.lifetimes.has(page.id)) run.lifetimes.set(page.id, new PageLifetime());
    // Who owned each is read before any of them is forgotten: a popup is its opener's, and the opener may be gone too.
    const owners = gone.map(page => [page, this.ownerOf(run, page)] as const);
    for (const [page, owner] of owners) this.release(run, owner, page.id, false);
    run.snapshot = { ...next, pages: [...run.seen.values()] };
  }

  /** A page ended, however it ended: its records, its viewers, and who watches for a close all hear of it. */
  private release(run: Running, sessionId: string | undefined, pageId: string, confirmed = true): void {
    if (sessionId !== undefined) run.closedOwners.set(pageId, sessionId);
    // A live popup is its opener's only by lineage; with the opener gone nothing resolves its session, so a stop or a
    // crash would skip it and leave its takeover standing. It keeps its session's ownership on itself before the
    // opener's records go.
    if (sessionId !== undefined)
      for (const page of run.seen.values())
        if (page.openerId === pageId && !run.owners.has(page.id)) run.owners.set(page.id, sessionId);
    const lifetime = run.lifetimes.get(pageId);
    if (confirmed) run.closedPages.add(pageId);
    lifetime?.end();
    run.lifetimes.delete(pageId);
    run.seen.delete(pageId);
    run.owners.delete(pageId);
    run.names.delete(pageId);
    run.openers.delete(pageId);
    run.viewports.delete(pageId);
    for (const viewer of [...run.viewers])
      if (viewer.pageId === pageId) {
        run.viewers.delete(viewer);
        viewer.terminal({ code: 1000, reason: 'the page closed' });
      }
    if (sessionId === undefined) return;
    // The session's own view moves to the newest page left, or goes. A screen watching it was ended above, with its selection.
    if (run.viewed.get(sessionId) === pageId) {
      const next = this.owned(run, sessionId)
        .filter(page => page.id !== pageId)
        .at(-1);
      if (next === undefined) run.viewed.delete(sessionId);
      else run.viewed.set(sessionId, next.id);
    }
    this.told(sessionId, pageId, lifetime?.id);
  }

  /** Tells whoever watches that a page closed; a watcher that throws does not undo the close. */
  private told(sessionId: string, pageId: string, lifetime?: string): void {
    try {
      this.pageClosed?.closed(sessionId, pageId, lifetime);
    } catch {
      // A wake-up only: the port is the truth.
    }
  }

  /** Every page a session owned closed with the browser: the adopted ones, and the popups nobody adopted too. */
  private toldAll(run: Running): void {
    const owned = new Map(run.owners);
    for (const page of run.seen.values()) {
      const owner = this.ownerOf(run, page);
      if (owner !== undefined) owned.set(page.id, owner);
    }
    for (const lifetime of run.lifetimes.values()) lifetime.end();
    for (const [pageId, sessionId] of owned) this.told(sessionId, pageId, run.lifetimes.get(pageId)?.id);
  }

  /**
   * Points ONE screen at another of its session's pages, and moves its live display there — no other screen's. A call
   * that names no screen moves the session's own view and no display.
   */
  private async view(run: Running, sessionId: string, pageId: string, viewer?: ViewerRef): Promise<void> {
    const screen = viewer === undefined ? undefined : this.requireScreen(run, sessionId, viewer);
    if (screen === undefined) {
      run.viewed.set(sessionId, pageId);
      return;
    }
    if (screen.pageId === pageId) return;
    await run.driver.stopScreencast(screen.pageId, screen.frame).catch(() => undefined);
    // A screen that left while its stream was being moved is not cast to again.
    if (!run.viewers.has(screen)) return;
    screen.pageId = pageId;
    await this.cast(run, screen);
  }

  private async cast(run: Running, viewer: Viewer): Promise<void> {
    await run.driver.startScreencast(
      viewer.pageId,
      run.viewports.get(viewer.pageId) ?? DEFAULT_BROWSER_VIEWPORT,
      viewer.frame,
    );
  }

  private async onPage(
    run: Running,
    pageId: string,
    work: () => Promise<BrowserPageActionSnapshot>,
    sessionId: string,
    guard?: BrowserPageGuard,
    content?: BrowserActGuard,
    viewer?: ViewerRef,
  ): Promise<BrowserActionResult> {
    return await this.exclusive(pageId, async () => {
      // The page this act was resolved to, asked in ITS queue right before the act: nothing lands between the two. The
      // ferret's whole-browser guard runs first; the pairing-screen guard (`content`) right after, and its after-check
      // once the act is over.
      await guard?.(pageId, this.guardPage(run, pageId));
      const result = withoutDialog(await this.guarded(content, run, pageId, work));
      this.observe(run, pageOf(result));
      this.touch(run);
      return { status: this.project(run, sessionId, this.stillShown(sessionId, viewer)), result };
    });
  }

  private async perform(
    run: Running,
    pageId: string,
    action: Exclude<BrowserAction, { action: 'start' | 'open' | 'stop' | 'new-page' | 'activate-page' | 'close-page' }>,
  ): Promise<BrowserPageActionSnapshot> {
    switch (action.action) {
      case 'navigate':
        return await run.driver.navigate(pageId, action.url);
      case 'click':
        return await run.driver.click(pageId, requiredTarget(action), {
          ...(action.button === undefined ? {} : { button: action.button }),
          ...(action.double === true ? { double: true } : {}),
          ...(action.modifiers === undefined ? {} : { modifiers: action.modifiers }),
        });
      case 'type':
        return await run.driver.type(pageId, requiredElement(action), action.text, {
          ...(action.submit === true ? { submit: true } : {}),
          ...(action.slowly === true ? { slowly: true } : {}),
        });
      case 'read': {
        const target = optionalElement(action);
        return await run.driver.read(pageId, {
          ...(target === undefined ? {} : { target }),
          mode: browserReadModeOf(action),
          ...(action.find === undefined ? {} : { find: action.find }),
          ...(action.depth === undefined ? {} : { depth: action.depth }),
          ...(action.boxes === true ? { boxes: true } : {}),
        });
      }
      case 'screenshot': {
        const target = optionalElement(action);
        return await run.driver.screenshot(pageId, {
          ...(target === undefined ? {} : { target }),
          ...(action.fullPage === true ? { fullPage: true } : {}),
          ...(action.format === undefined ? {} : { format: action.format }),
        });
      }
      case 'hover':
      case 'drag':
      case 'mouse':
      case 'press':
      case 'scroll':
      case 'select':
      case 'check':
      case 'fill-form':
      case 'highlight':
        return await run.driver.pointer(pageId, action);
      case 'back':
        return await run.driver.back(pageId);
      case 'forward':
        return await run.driver.forward(pageId);
      case 'reload':
        return await run.driver.reload(pageId);
      case 'resize':
        run.viewports.set(pageId, { width: action.width, height: action.height });
        return await run.driver.resize(pageId, { width: action.width, height: action.height });
      case 'human-activity': {
        const snapshot = await run.driver.location(pageId);
        return { ...snapshot, actedPageId: pageId };
      }
    }
  }

  /** A worker died: its pages carry their owners themselves from now on, and who they sign in is no longer known. */
  private settleOwners(run: Running): void {
    for (const page of run.snapshot.pages) {
      const owner = this.ownerOf(run, page);
      if (owner === undefined || run.closedPages.has(page.id)) continue;
      run.owners.set(page.id, owner);
      this.signIns?.forget(owner);
    }
  }

  private ended(run: Running): void {
    if (run.closed || this.run !== run) return;
    this.run = undefined;
    browserDied(run, dead => this.toldAll(dead));
  }

  /** The session a page belongs to: its own record, or its opener's (a popup is its opener's). */
  private ownerOf(run: Running, page: BrowserPageSummary, depth = 0): string | undefined {
    const own = run.owners.get(page.id);
    if (own !== undefined || page.openerId === undefined || depth > 8) return own;
    const opener = run.seen.get(page.openerId);
    return opener === undefined ? run.closedOwners.get(page.openerId) : this.ownerOf(run, opener, depth + 1);
  }

  /** Pages that belong to some session (popups included) — what the machine cap counts. */
  private sessionPages(run: Running): number {
    return run.snapshot.pages.filter(page => !run.closedPages.has(page.id) && this.ownerOf(run, page) !== undefined)
      .length;
  }

  /** This session's pages, among the pages the browser reported last. */
  private owned(run: Running, sessionId: string): BrowserPageSummary[] {
    return run.snapshot.pages.filter(page => !run.closedPages.has(page.id) && this.ownerOf(run, page) === sessionId);
  }

  /** This session's page with this name or id — never another session's. */
  private page(run: Running, sessionId: string, key: string): BrowserPageSummary | undefined {
    const pages = this.owned(run, sessionId);
    return pages.find(page => page.id === key) ?? pages.find(page => run.names.get(page.id) === key);
  }

  private requirePage(run: Running, sessionId: string, key: string): BrowserPageSummary {
    const page = this.page(run, sessionId, key);
    if (page === undefined) throw new BrowserSessionError('not_found', `there is no browser page named ${key}`);
    return page;
  }

  /** The page the caller resolved is the page this session views now, or the act is refused rather than land elsewhere. */
  private assertPinned(pinned: string | undefined, viewed: string): void {
    if (pinned !== undefined && pinned !== viewed)
      throw new BrowserSessionError('conflict', 'the page this was meant for is no longer the one in view; try again');
  }

  private requireRunning(): Running {
    const run = this.run;
    // One that is closing takes nothing more, though its Chrome has not answered yet.
    if (run === undefined || run.closed) throw new BrowserSessionError('not_running', 'the browser is not running');
    return run;
  }

  /**
   * The page this call is viewing, if it still exists: the named screen's own page, else the session's own view — which,
   * when its page went, falls back to the session's newest.
   */
  private viewedPage(run: Running, sessionId: string, viewer?: ViewerRef): string | undefined {
    if (viewer !== undefined) {
      const { pageId } = this.requireScreen(run, sessionId, viewer);
      return this.owned(run, sessionId).some(page => page.id === pageId) ? pageId : undefined;
    }
    const viewed = run.viewed.get(sessionId);
    if (viewed !== undefined && this.owned(run, sessionId).some(page => page.id === viewed)) return viewed;
    const fallback = this.owned(run, sessionId).at(-1)?.id;
    if (fallback === undefined) run.viewed.delete(sessionId);
    else run.viewed.set(sessionId, fallback);
    return fallback;
  }

  /** The live display a call names, if it is attached to this session and is this caller's. */
  private screenOf(run: Running | undefined, sessionId: string, viewer: ViewerRef): Viewer | undefined {
    return [...(run?.viewers ?? [])].find(
      each => each.id === viewer.id && each.sessionId === sessionId && each.caller === viewer.caller,
    );
  }

  /** The same, refused alike whether the id is nobody's, another caller's, another session's or already gone. */
  private requireScreen(run: Running | undefined, sessionId: string, viewer: ViewerRef): Viewer {
    const screen = this.screenOf(run, sessionId, viewer);
    if (screen === undefined) throw new BrowserSessionError('not_found', 'this viewer is not attached');
    return screen;
  }

  /** The screen a call named, while it is still attached: an act that ended its own display answers for the session. */
  private stillShown(sessionId: string, viewer: ViewerRef | undefined): ViewerRef | undefined {
    return viewer !== undefined && this.screenOf(this.run, sessionId, viewer) !== undefined ? viewer : undefined;
  }

  /** One page as the wire shows it, carrying its name and opener when it has them. */
  /** What a guard may ask of one page: its document, straight from the driver. */
  /**
   * Runs one act inside its page's queue between its guard and the guard's after-check. The guard runs first and may
   * refuse; if it hands back an after-check, that runs once the act is over — success or failure — and a refusal there
   * replaces both (an act that read while a code came on screen shows nothing of what it read, nor of why it failed).
   */
  private async guarded<T>(
    guard: BrowserActGuard | undefined,
    run: Running,
    pageId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const page = this.guardPage(run, pageId);
    const after = await guard?.(page);
    let result: T;
    try {
      result = await work();
    } catch (error) {
      await after?.(page);
      throw error;
    }
    await after?.(page);
    return result;
  }

  private guardPage(run: Running, pageId: string): BrowserGuardPage {
    return {
      login: async names => {
        const read = await run.driver.evaluate(pageId, { source: loginEvidenceSource(names) });
        return recogniseLogin(JSON.parse(read.text ?? 'null'));
      },
      pairingState: async () => await this.pairingStateOf(run, pageId),
      document: async () =>
        await run.driver
          .inputDocument(pageId)
          .then(found => found.navigationId)
          .catch(() => undefined),
      host: async () =>
        await run.driver
          .inputDocument(pageId)
          .then(found => found.host)
          .catch(() => undefined),
      origin: async () =>
        await run.driver
          .inputDocument(pageId)
          .then(found => found.origin)
          .catch(() => undefined),
      hosts: async () =>
        await run.driver
          .inputDocument(pageId)
          .then(found =>
            found.host === undefined || found.framesUnreadable === true
              ? undefined
              : [found.host, ...(found.frameHosts ?? [])],
          )
          .catch(() => undefined),
      text: async () => await run.driver.inputText?.(pageId).catch(() => undefined),
    };
  }

  /**
   * What the page and every window that can reach it say about a pairing code. A script in a page reaches the pages
   * related to it by `window.opener` and by the popups it opened (same-origin ones fully), so the whole opener group is
   * asked, not only the page that was named: the page that is NOT marked may hold a handle on one that is. Anything that
   * cannot be read, including the group itself, is marked (fail closed).
   */
  private async pairingStateOf(run: Running, pageId: string): Promise<BrowserPairingState> {
    try {
      await this.refresh(run);
      // The opener group, and EVERY page of the browser on the named page's origin (or on one nobody can place): a window
      // with no opener can still be same-origin with a document that shows a code, and the lack of a link is no proof it
      // cannot reach it. Pages on other origins cannot script this one's documents and are left out.
      const named = run.snapshot.pages.find(candidate => candidate.id === pageId)?.url;
      const related = run.snapshot.pages
        .filter(candidate => sameOriginOrUnplaced(candidate.url, named))
        .map(each => each.id);
      const group = [...new Set([...openerGroup(run.snapshot.pages, pageId), ...related])];
      let seen = 0;
      let totals: NavigationTotals | undefined;
      const targets: { id: string; nav: NavigationEvidence }[] = [];
      for (const id of group) {
        const found = await run.driver.inputDocument(id);
        if (found.pairingScreen === true) return UNREADABLE_PAIRING_STATE;
        if (typeof found.pairingSeen !== 'number' || found.pairingSeen < 0) return UNREADABLE_PAIRING_STATE;
        if (found.navigation === undefined) return UNREADABLE_PAIRING_STATE;
        seen += found.pairingSeen;
        totals = totals === undefined ? found.navigation.totals : mergeTotals(totals, found.navigation.totals);
        targets.push({ id, nav: found.navigation });
      }
      // No page to ask is no totals to read: a look that cannot say what the worker has counted is a look that refuses.
      if (totals === undefined) return UNREADABLE_PAIRING_STATE;
      return { marked: false, seen, pages: group.length, targets, totals };
    } catch {
      return UNREADABLE_PAIRING_STATE;
    }
  }

  private named(run: Running, pageId: string): BrowserPageSummary {
    const page = run.snapshot.pages.find(candidate => candidate.id === pageId) as BrowserPageSummary;
    const name = run.names.get(page.id);
    const openedBy = run.openers.get(page.id);
    const owner = this.ownerOf(run, page);
    const ownerName = owner === undefined ? undefined : this.sessionNames.get(owner);
    return {
      ...page,
      ...(name === undefined ? {} : { name }),
      ...(openedBy === undefined ? {} : { openedBy }),
      ...(owner === undefined ? {} : { ownerSessionId: owner }),
      ...(ownerName === undefined ? {} : { ownerName }),
    };
  }

  private project(run: Running, sessionId: string, viewer?: ViewerRef): BrowserStatus & { readonly state: 'running' } {
    const pages = this.owned(run, sessionId).map(page => this.named(run, page.id));
    const base = {
      state: 'running' as const,
      sessionId,
      viewport: DEFAULT_BROWSER_VIEWPORT,
      viewers: [...run.viewers].filter(viewer => viewer.sessionId === sessionId).length,
      persistentProfile: true as const,
      profileKind: 'shared' as const,
      idleTimeoutSeconds: Math.round((this.idle?.timeoutMs ?? 0) / 1_000),
      startedAt: run.startedAt,
      capacity: { running: this.sessionPages(run), maximum: BROWSER_MAX_MACHINE_PAGES },
      ...(run.driver.proxy === undefined ? {} : { proxy: run.driver.proxy }),
    };
    const viewed = this.viewedPage(run, sessionId, viewer);
    const active = pages.find(page => page.id === viewed);
    if (active === undefined) return { ...base, pages: [] };
    const described = run.snapshot.activePageId === active.id;
    return {
      ...base,
      viewport: run.viewports.get(active.id) ?? DEFAULT_BROWSER_VIEWPORT,
      url: active.url,
      title: active.title,
      pages: pages as [BrowserPageSummary, ...BrowserPageSummary[]],
      activePageId: active.id,
      pageState: described ? run.snapshot.pageState : 'ready',
      ...(described && run.snapshot.pageError !== undefined ? { pageError: run.snapshot.pageError } : {}),
      canGoBack: described && run.snapshot.canGoBack,
      canGoForward: described && run.snapshot.canGoForward,
    };
  }

  private stopped(sessionId: string): BrowserStatus {
    return {
      state: 'stopped',
      sessionId,
      viewport: DEFAULT_BROWSER_VIEWPORT,
      viewers: 0,
      persistentProfile: true,
      profileKind: 'shared',
      idleTimeoutSeconds: Math.round((this.idle?.timeoutMs ?? 0) / 1_000),
      pages: [],
      capacity: { running: 0, maximum: BROWSER_MAX_MACHINE_PAGES },
    };
  }

  /**
   * Restarts the browser's idle clock. When it runs out the close gate decides; what it protects only for now (a screen, an
   * act in flight, a page nobody owns) starts the clock again.
   */
  private touch(run: Running): void {
    if (this.idle === undefined || run.closed) return;
    const idle = this.idle;
    run.idle?.cancel();
    const timer = idle.after(idle.timeoutMs, () => void this.reclaimIdle(run, timer));
    run.idle = timer;
  }

  private async reclaimIdle(run: Running, timer: BrowserIdleTimer): Promise<void> {
    // Anything that happened while the gate looked restarted the clock: `run.idle` is another timer.
    const still = (): boolean => run.idle === timer;
    const outcome = await this.gate.reclaim(run, 'idle', { held: this.askHeld(), still });
    if (still() && !protectedForGood(outcome)) this.touch(run);
  }

  /** A stopped ferret opens no page: nothing would ever close it. */
  private assertLive(session: { readonly ended?: boolean }): void {
    if (session.ended === true) throw new BrowserSessionError('not_running', 'this session has ended');
  }

  private async requireSession(sessionId: string): Promise<{ readonly ended?: boolean }> {
    const session = await this.sessions.get(sessionId);
    if (session === undefined) throw new BrowserSessionError('not_found', 'the session does not exist');
    const name = session.name;
    if (typeof name === 'string' && name !== '') this.sessionNames.set(sessionId, name);
    if (session.secureBrowser === true) this.secure.add(sessionId);
    else this.secure.delete(sessionId);
    return session;
  }

  /** Work on one page runs in order; work on different pages runs side by side. `''` is the browser. */
  private async exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
    return await this.counted(async () => await this.queued(key, work));
  }

  /**
   * Admitted: from here until it settles this work is in use of the browser, so an idle clock that runs out meanwhile
   * does not stop it, and the clock starts again when it ends (every act touches it). Whether it waits for a page's queue
   * (a dialog answer must not) is not the question.
   */
  private async counted<T>(work: () => Promise<T>): Promise<T> {
    this.acting += 1;
    if (this.run !== undefined) this.touch(this.run);
    try {
      return await work();
    } finally {
      this.acting -= 1;
      if (this.run !== undefined && !this.run.closed) this.touch(this.run);
    }
  }

  private async queued<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.serial.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>(resolve => {
      release = resolve;
    });
    this.serial.set(
      key,
      previous.then(() => next),
    );
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.serial.get(key) === next) this.serial.delete(key);
    }
  }
}

/** The dialog a worker reports is for an agent's tools; a person's response has no field for it. */
function withoutDialog<T extends BrowserPageActionSnapshot>(result: T): T {
  if (!('dialog' in result)) return result;
  const { dialog: _dialog, ...rest } = result as T & { dialog?: unknown };
  return rest as T;
}

/** The dialog an act's result carries, if the worker reported one the wire knows. */
export function pendingDialogOf(result: unknown): BrowserDialogInfo | undefined {
  const dialog = BrowserDialogInfoSchema.safeParse((result as { dialog?: unknown } | undefined)?.dialog);
  return dialog.success ? dialog.data : undefined;
}

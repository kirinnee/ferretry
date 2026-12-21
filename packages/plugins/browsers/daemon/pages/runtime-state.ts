import type { Instant } from '@ferretry/std';
import type { BrowserPageSnapshot, BrowserScreencastFrame, BrowserViewport } from '../../contract/wire/browser.ts';
import type { SurfaceOpener } from '../../contract/wire/surface.ts';
import type { ViewerTerminalSignal } from '../stream/viewer-contracts.ts';
import type { BrowserAutomation } from './automation.ts';
import type { PageLifetime } from './lifetime.ts';
import type { PageObservations } from './observations.ts';

/** A timer the composition root owns. */
export interface BrowserIdleTimer {
  cancel(): void;
}

/**
 * One live display, and with it the screen's whole selection: the page it shows is `pageId`, moved only together with
 * the screencast (`view`), so the page typed into is always the page being shown. It exists exactly as long as its
 * attachment — nothing of it outlives a detach.
 */
export interface Viewer {
  readonly sessionId: string;
  /** Minted by the daemon on attach; the only handle a call has on this screen. */
  readonly id: string;
  /** Whose stream it is (the authenticated credential or device): the only caller that may name `id`. */
  readonly caller: string;
  pageId: string;
  readonly frame: (frame: BrowserScreencastFrame) => void;
  readonly terminal: (signal: ViewerTerminalSignal) => void;
}

/** The machine's agent browser while it runs. Pages are in memory: they do not outlive it. */
export interface Running {
  /** Everything but its `close`: only the close gate ends a browser, so nothing else can be written that does. */
  readonly driver: Omit<BrowserAutomation, 'close'>;
  readonly startedAt: Instant;
  /** The last page list the browser reported, every session's pages together. */
  snapshot: BrowserPageSnapshot;
  /** All pages not seen go, with observation generations: an act's answer can carry an older list. */
  readonly seen: PageObservations;
  readonly lifetimes: Map<string, PageLifetime>;
  /** Worker page serials never repeat within a run: a late snapshot must not resurrect a closed page. */
  readonly closedPages: Set<string>;
  /** Set once, by the close gate (or when Chrome died): nothing lands on this browser any more. */
  readonly closed: boolean;
  closingPages: number;
  readonly viewers: Set<Viewer>;
  /** Page id → the session it belongs to. A popup belongs to its opener's session. */
  readonly owners: Map<string, string>;
  /** Closed opener ids never repeat within a run; late popup observations still need their ownership. */
  readonly closedOwners: Map<string, string>;
  /** Page id → human name. */
  readonly names: Map<string, string>;
  /** Page id → who opened it by name. */
  readonly openers: Map<string, SurfaceOpener>;
  /** Session id → the page that session's own view shows (a call that names no screen): where its toolbar goes. */
  readonly viewed: Map<string, string>;
  /** Page id → viewport. */
  readonly viewports: Map<string, BrowserViewport>;
  /**
   * The pages Chrome itself started with, and their addresses: still as it left them, nobody opened or used them. A blank tab an
   * open left behind without saying which it made (`unplacedOpen`) is the same: it counts for nothing until it goes somewhere.
   */
  readonly startup: Map<string, string>;
  /**
   * The tabs Chrome itself started with that were READ as blank when it launched, and not read anywhere else since: the daemon's
   * record, made at launch from a readable list and carried across every worker, so it stands when a replacement worker withholds
   * capture and reports every tab as blank. Only a launch's own tabs are ever in it (never a tab an open made, whose contents are
   * unknown once its reply is lost), and a readable list that shows one elsewhere takes it out for good. Nothing can have sent an
   * unowned tab anywhere since: a ferret acts only on pages it owns, and a person's input or window marks the browser.
   */
  readonly launchBlank: Set<string>;
  /** An open asked for a tab and was not told which one it is: under way, or its worker died first. */
  unplacedOpen?: boolean;
  /**
   * Whether an authenticated PERSON has ever used or held this browser: any input in a live view, an address-bar or toolbar act,
   * a person's browser-tools call, a take-over landing, or a hold the journal showed. Never read from who a page says it was
   * opened by: the machine's own sign-in page is labelled `local` and no person touched it. Never reset within a run, and
   * read by the one gate that closes browsers (`./close-gate.ts`).
   */
  personActed: boolean;
  /** The worker that drove this Chrome died and no other drives it yet (`./worker-loss.ts`). */
  undriven?: boolean;
  /** How many of its workers have died: a takeover during which this moved took over nothing. */
  lostWorkers?: number;
  /** The one try under way to start another worker over it, and when the next may start. */
  recovering?: Promise<void> | undefined;
  retryAt?: number;
  idle?: BrowserIdleTimer;
}

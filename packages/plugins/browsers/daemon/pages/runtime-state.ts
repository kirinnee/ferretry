import type { Instant } from '@ferretry/std';
import type { BrowserPageSnapshot, BrowserScreencastFrame, BrowserViewport } from '../../contract/wire/browser.ts';
import type { SurfaceOpener } from '../../contract/wire/surface.ts';
import type { ViewerTerminalSignal } from '../stream/viewer-contracts.ts';
import type { BrowserAutomation } from './automation.ts';
import type { PageLifetime } from './lifetime.ts';
import type { PageObservations } from './observations.ts';

/**
 * Who caused a page to appear, as the daemon saw it, and only when it is CERTAIN (`./popup-ownership.ts`): a ferret's own
 * act (`agent`, with `chain`: the pages it was opened from, nearest first, empty for a page the ferret opened itself) or
 * a person's (`person`). A page with no cause is uncertain and a ferret's end leaves it open.
 */
export type PageCause =
  | { readonly by: 'agent'; readonly sessionId: string; readonly chain: readonly string[] }
  | { readonly by: 'person' };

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
  readonly driver: BrowserAutomation;
  readonly startedAt: Instant;
  /** The last page list the browser reported, every session's pages together. */
  snapshot: BrowserPageSnapshot;
  /** All pages not seen go, with observation generations: an act's answer can carry an older list. */
  readonly seen: PageObservations;
  readonly lifetimes: Map<string, PageLifetime>;
  /** Worker page serials never repeat within a run: a late snapshot must not resurrect a closed page. */
  readonly closedPages: Set<string>;
  closed: boolean;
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
  /** Page id → how many ferret acts are running on it now (a person's input must not claim a popup one of them opened). */
  readonly agentActs: Map<string, number>;
  /**
   * Popup id → who caused it. Decided ONCE, when the popup is first observed, and never changed: not by a later read, a
   * hand-back, input, a snapshot or its opener closing.
   */
  readonly causes: Map<string, PageCause>;
  /** Pages a person ever sent input to (never forgotten within a run): a ferret's end keeps a popup of one, whatever else is known. */
  readonly touched: Set<string>;
  /** Session id → the page that session's own view shows (a call that names no screen): where its toolbar goes. */
  readonly viewed: Map<string, string>;
  /** Page id → viewport. */
  readonly viewports: Map<string, BrowserViewport>;
  idle?: BrowserIdleTimer;
}

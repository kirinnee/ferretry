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
  /** The live picture of this page stopped, or is of another document from here on (`BrowserAutomation.startScreencast`). */
  readonly pictureStopped: ((pageId: string, document?: number) => void) | undefined;
  /**
   * Where this screen's pointer button went down and was last seen, while it is held. A release that arrives over a picture of
   * another layout than the page has now is not dropped (that would leave the button down): it is sent here, never somewhere else.
   */
  heldPointer?: { readonly x: number; readonly y: number } | undefined;
  /** The time between pictures this screen wishes its page's cast to keep, once its stream said (`pictureMode`); carried to the next page it moves to. */
  castMs?: number | undefined;
  /** Whether it wishes crisp pictures while the page moves: said, kept and carried with `castMs`. */
  crisp?: boolean | undefined;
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
  /** The machine's own window was the last page: the browser stays until its idle clock, for a session that ends with the browser. */
  staysEmpty: boolean;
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
  idle?: BrowserIdleTimer;
}

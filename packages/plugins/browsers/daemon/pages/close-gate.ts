import type { BrowserPageSummary } from '../../contract/wire/browser.ts';
import type { BrowserAutomation } from './automation.ts';
import { CAPTURE_WITHHELD_TITLE } from './page-acts.ts';
import type { Running } from './runtime-state.ts';

/**
 * THE ONE PLACE A BROWSER IS CLOSED.
 *
 * THE INVARIANT: a browser a person ever used, holds or may be using is never closed by Ferretry. Only a browser nobody but
 * ferrets used is reclaimed (J-0130). Every path that ends a Chrome comes through here. `Running` hands out its driver without
 * `close` and its `closed` read-only, so nothing else compiles that ends one, and
 * `../../tests/unit/pages/close-gate-paths.test.ts` lists every caller and fails on one it does not know:
 *
 * - {@link BrowserCloseGate.reclaim}: FERRETRY decides (a ferret ended, the idle clock ran out, the last page went, an open
 *   failed, the worker that drives it died). It closes only a browser nothing protects ({@link Protection}).
 * - {@link BrowserCloseGate.order}: a PERSON decided about the whole browser (Stop in Settings, opening the sign-in window on its
 *   profile, moving its identity in `browsers.yaml`), or the daemon itself is stopping. It is never a decision about idleness.
 * - {@link BrowserCloseGate.discard}: a launch that failed before its browser was handed to anybody.
 *
 * ATOMIC: the last check and the flip to closed are one synchronous step, with no `await` between them. A person's mark either
 * lands before it, and the browser stays, or after it, and finds a closed browser: the mark is dropped, the act is refused as
 * "not running", and the next open starts a fresh Chrome.
 *
 * NOT THIS GATE'S: a Chrome a DEAD daemon left is ended at the next start (`../worker/control/adapters/profile-store.ts`), one a
 * ferret started in its own shell ends with that shell (`../leftovers.ts`), and a worker machine whose link to the daemon
 * dropped ends its Chrome itself (`../worker/host.ts`): it cannot tell a dropped link from a daemon that is gone for good.
 */

/**
 * Why a browser is being reclaimed. `stop` is a PERSON's own Stop of one ferret's browser: that person is the one who used it, so
 * their mark and their desktop window do not stand against them, but anything still open or in flight does. A ferret's stop is
 * `empty`. `lost`: the worker died. Whatever was in flight failed with it, so a ferret's own open pages do not keep it.
 */
export type ReclaimReason = 'ended' | 'idle' | 'empty' | 'stop' | 'lost';

/**
 * What keeps a browser running. The first three last as long as the browser does; the others pass, so an idle clock starts
 * again on them.
 *
 * - `window`: it draws on a person's own desktop (macOS, or a remote machine's screen). They can type into it with no Ferretry
 *   viewer, and nothing would tell the daemon: always protected.
 * - `person`: an authenticated person used it (`Running.personActed`), or took one of its pages over.
 * - `gone`: it is already closed, or another browser runs now.
 * - `watched`, `busy`: a screen is attached; an open, a close or an act is in flight.
 * - `unowned`: it shows a page no ferret owns. Nobody can say whose it is, so it is taken to be a person's.
 * - `pages`: a page is still open, for a reason that closes only an empty browser.
 * - `changed`, `unreadable`: what was checked moved meanwhile, or Chrome could not list its pages.
 */
export type Protection =
  | 'window'
  | 'person'
  | 'gone'
  | 'watched'
  | 'busy'
  | 'unowned'
  | 'pages'
  | 'changed'
  | 'unreadable';

/** Protections that outlast any wait: an idle clock does not start again on them. */
const FOR_GOOD: ReadonlySet<Protection | 'closed'> = new Set(['closed', 'gone', 'window', 'person'] as const);

export const protectedForGood = (outcome: Protection | 'closed'): boolean => FOR_GOOD.has(outcome);

/** Whether a person holds this page of this owner's (the hold journal). One that cannot be read keeps the browser for now. */
export type AskHeld = (pageId: string, owner: string) => Promise<boolean>;

export interface CloseGatePorts {
  /** The browser that runs now, if any. */
  readonly current: () => Running | undefined;
  /** Opens asked for and not settled. */
  readonly opening: () => number;
  /** Acts admitted and not settled, whether or not they wait for a page's queue. */
  readonly acting: () => number;
  /** The ferret a page belongs to, by its own record or its opener's. */
  readonly ownerOf: (run: Running, page: BrowserPageSummary) => string | undefined;
  /** Asks Chrome for its pages again, into `run.snapshot`. */
  readonly refresh: (run: Running) => Promise<void>;
  /** Tells whoever watches that every page of this browser ended. Called once, as it closes. */
  readonly ended: (run: Running) => void;
  /** Chrome is gone: the service forgets it. */
  readonly forget: (run: Running) => void;
}

export interface ReclaimOptions {
  readonly held?: AskHeld | undefined;
  /** What else must still be true at the final check (synchronous: it is part of it). */
  readonly still?: (() => boolean) | undefined;
}

/** How often a reclaim looks again at a browser whose pages keep changing before it leaves it alone. */
const LOOKS = 5;

export class BrowserCloseGate {
  private settling: Promise<void> | undefined;

  constructor(private readonly ports: CloseGatePorts) {}

  /** The close under way, if one is: a new browser waits for it. */
  get closing(): Promise<void> | undefined {
    return this.settling;
  }

  /**
   * Ferretry's own decision to close a browser: done only when nothing protects it, judged again after everything that had
   * to be waited for. Answers `closed`, or what kept it.
   */
  async reclaim(
    run: Running,
    reason: ReclaimReason,
    { held, still = () => true }: ReclaimOptions = {},
  ): Promise<Protection | 'closed'> {
    const asked = new Set<string>();
    for (let look = 0; look < LOOKS; look += 1) {
      const kept = this.protection(run, reason) ?? (still() ? undefined : 'changed');
      if (kept !== undefined) return kept;
      const unasked = this.livePages(run).filter(page => !asked.has(page.id));
      if (look > 0 && unasked.length === 0) {
        // The final check is the three lines above, and this is the flip: nothing may be awaited between them.
        await this.shut(run);
        return 'closed';
      }
      for (const page of unasked) {
        asked.add(page.id);
        const owner = this.ports.ownerOf(run, page);
        if (held === undefined || owner === undefined) continue;
        const holds = await held(page.id, owner).catch(() => undefined);
        if (holds === undefined) return 'unreadable';
        if (!holds) continue;
        // A hold seen once is a person using this browser: it stays for good, even after the page is handed back.
        run.personActed = true;
        return 'person';
      }
      // Chrome is asked last, so a popup nobody has listed yet is judged like every other page. One no worker drives cannot be
      // asked, and that alone must not keep it for ever: the pages it last listed are what is judged.
      try {
        await this.ports.refresh(run);
      } catch {
        if (run.undriven !== true) return 'unreadable';
      }
    }
    return 'changed';
  }

  /** A person's decision about the whole browser, or the daemon's own stop. `starting` is a launch to let finish first. */
  async order(starting?: Promise<unknown>, sentence?: string): Promise<void> {
    if (this.settling !== undefined) return await this.settling;
    const run = this.ports.current();
    if (starting === undefined) {
      if (run !== undefined && !run.closed) await this.shut(run, sentence);
      return;
    }
    await this.track(
      starting
        .catch(() => undefined)
        .then(async () => {
          const launched = this.ports.current();
          if (launched !== undefined && !launched.closed) await this.end(launched, sentence);
        }),
    );
  }

  /** A browser whose launch failed: nobody was ever given it. Its close also ends its private display. */
  async discard(driver: BrowserAutomation): Promise<void> {
    await driver.close().catch(() => undefined);
  }

  /** What keeps this browser from being reclaimed for this reason right now. */
  private protection(run: Running, reason: ReclaimReason): Protection | undefined {
    if (run.closed || this.ports.current() !== run) return 'gone';
    if (reason !== 'stop') {
      if (run.driver.onDesktop === true) return 'window';
      if (run.personActed) return 'person';
    }
    if (run.viewers.size > 0) return 'watched';
    // Nothing is in flight on a browser no worker drives: what still waits, waits for a worker that did not start.
    if (run.undriven !== true && (this.ports.opening() > 0 || run.closingPages > 0)) return 'busy';
    const pages = this.livePages(run);
    if (pages.some(page => this.ports.ownerOf(run, page) === undefined)) return 'unowned';
    if (reason === 'empty' || reason === 'stop') return pages.length > 0 ? 'pages' : undefined;
    // An act left waiting on a page that has closed is on nothing; only a browser that still has pages is busy with one.
    return run.undriven !== true && this.ports.acting() > 0 ? 'busy' : undefined;
  }

  /**
   * Every page open now, but Chrome's own startup page while it is still the page Chrome started with. A page whose capture is
   * withheld reports a blank address whatever it shows, so its address proves nothing: it is disposable only when the daemon
   * itself CONFIRMED it, at launch and from a readable list, as one of Chrome's own blank tabs and has read it nowhere else since
   * (`Running.launchBlank`). Any other unreadable page is judged unknown, and unknown stays protected.
   */
  private livePages(run: Running): readonly BrowserPageSummary[] {
    return run.snapshot.pages.filter(page => {
      if (run.closedPages.has(page.id)) return false;
      if (run.owners.has(page.id)) return true;
      if (page.title === CAPTURE_WITHHELD_TITLE) return !run.launchBlank.has(page.id);
      return run.startup.get(page.id) !== page.url;
    });
  }

  private shut(run: Running, sentence?: string): Promise<void> {
    return this.track(this.end(run, sentence));
  }

  /** Synchronous up to the driver's close: from the first line no mark, act or screen lands on this browser. */
  private async end(run: Running, sentence = 'browser stopped'): Promise<void> {
    markClosed(run);
    run.idle?.cancel();
    this.ports.ended(run);
    for (const viewer of run.viewers) viewer.terminal({ code: 1000, reason: sentence });
    run.viewers.clear();
    // The one cast back to the whole driver.
    await (run.driver as BrowserAutomation).close().catch(() => undefined);
    this.ports.forget(run);
  }

  private track(work: Promise<void>): Promise<void> {
    const settling = work.finally(() => {
      if (this.settling === settling) this.settling = undefined;
    });
    this.settling = settling;
    return settling;
  }
}

/** The one write of `closed`. */
function markClosed(run: { closed: boolean }): void {
  run.closed = true;
}

/** Chrome ended on its own, or its machine went away: nothing is closed here, the browser is already gone. A worker's death is not this. */
export function browserDied(run: Running, ended: (run: Running) => void): void {
  markClosed(run);
  run.idle?.cancel();
  for (const viewer of run.viewers) viewer.terminal({ code: 1011, reason: 'browser worker exited' });
  run.viewers.clear();
  ended(run);
}

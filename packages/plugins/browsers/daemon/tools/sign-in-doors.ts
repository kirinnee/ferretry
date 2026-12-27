import type { VaultApi } from '@ferretry/core-vault/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { BrowserIdentityGuide, BrowserMachineSignInAnswer } from '../../contract/port.ts';
import { MACHINE_WINDOW, type MachineWindowPorts } from './machine-window.ts';
import type { RecoverySnapshot } from './recovery-page.ts';
import {
  DRIVE_WORDS,
  type DriveTab,
  driveSignIn,
  readableStep,
  type SignInDrivePorts,
  type TabAct,
} from './sign-in-drive.ts';
import { sameSite } from './same-site.ts';

/**
 * THE TWO DOORS INTO A SIGN-IN RUN (docs/input-requests.md, "A sign-in is one request"). Both end in the same drive
 * ({@link driveSignIn}); neither ever lets a ferret decide that a page is a sign-in.
 *
 * 1. {@link SignInDoors.offer}: `browser_request_input` on a ferret's own page. It is asked AFTER the page is resolved and BEFORE
 *    the ordinary card is raised, and opens a run only if ALL hold: the reader is sure of the step; the page is in the shared
 *    profile (not incognito, not a secure ferret); the ferret's boxes are exactly the boxes the reader proved; the profile's
 *    login turn is free; and the Vault opens the run (it refuses a site where a page script ever ran, and one a saved account
 *    signs in to). Anything else answers nothing and the call is today's request, unchanged.
 * 2. {@link SignInDoors.fresh}: `sign_in` with no saved account. The machine opens its OWN window at the address the ferret gave,
 *    reads it, and runs the drive there; a page with no sign-in step is `stopped`. The window closes at the end and the profile
 *    stays signed in.
 *
 * The drive runs in the background and answers to the Vault's run: the profile's turn is released and, for a window, the window is
 * closed, in the one `finally` that ends it.
 */

/** What the doors need of the world; every one is a port the daemon fills. */
export interface SignInDoorDeps {
  readonly vault: () => Pick<VaultApi, 'openSignIn'>;
  readonly guide: () => BrowserIdentityGuide | undefined;
  /** The live shared profile of the ferret's page; `undefined` for incognito, a throwaway or a page that is gone. */
  readonly profileOf: (ferret: string, page: string) => Promise<string | undefined>;
  /** Whether the ferret was started in secure browser mode (a setting that cannot be read counts as secure). */
  readonly secure: (ferret: string) => Promise<boolean>;
  readonly acts: TabActs;
  /** The tab the drive reads: the same guarded reader a recovery uses, over this ferret's page in this profile. */
  readonly tabOf: (ask: { readonly ferret: string; readonly page: string; readonly identity: string }) => DriveTab;
  /** Today's push reader: whether this page is a phone approval and the number it shows. */
  readonly phone?: (
    ferret: string,
    page: string,
    look: RecoverySnapshot,
  ) => Promise<{ readonly number?: string } | undefined>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly nowMs: () => number;
  /** The machine's own window: only {@link SignInDoors.fresh} opens one. */
  readonly window: Pick<MachineWindowPorts, 'allowed' | 'open' | 'close'>;
}

/**
 * WHAT WAS DONE TO EACH TAB by anyone but the Vault, kept in memory for the drive's fact 5. A ferret's write is recorded where the
 * tools make it (`click` is a press, everything else that writes is `other`), a person's takeover where the surface says it; a
 * write with no page (a tab the ferret opened) counts against every tab of that ferret.
 */
export class TabActs {
  /** The acts that ENDED, in the order they ended: the list only ever grows (a run keeps a place in it). */
  private readonly done: {
    readonly n: number;
    readonly ferret: string;
    readonly page: string | undefined;
    readonly act: TabAct;
  }[] = [];
  /** The acts that are running now. */
  private readonly flying = new Set<{
    readonly ferret: string;
    readonly page: string | undefined;
    readonly act: TabAct;
  }>();
  private next = 0;
  private static readonly MAX = 4_096;

  record(ferret: string, page: string | undefined, act: TabAct): void {
    this.begin(ferret, page, act).end();
  }

  /**
   * A ferret's act is "in flight" from its START until `end`, and joins the list when it ENDS, also when it failed (a failed act may
   * have moved the page). An act the hold refused touched nothing: `cancel` forgets it, so the list never shrinks or shifts.
   */
  begin(ferret: string, page: string | undefined, act: TabAct): { end(): void; cancel(): void } {
    const flying = { ferret, page, act };
    this.flying.add(flying);
    return {
      end: () => {
        if (!this.flying.delete(flying)) return;
        this.done.push({ n: this.next++, ...flying });
        // A run only reads what came after it began; a long-lived daemon keeps the newest entries.
        if (this.done.length > TabActs.MAX) this.done.splice(0, this.done.length - TabActs.MAX);
      },
      cancel: () => {
        this.flying.delete(flying);
      },
    };
  }

  /** Whether an act of this ferret on this page (or on any, when it names none) is still running; one that opened another site is not. */
  busy(ferret: string, page: string, began: string): () => boolean {
    return () => {
      for (const entry of this.flying) {
        if (entry.ferret !== ferret || (entry.page !== undefined && entry.page !== page)) continue;
        const elsewhere =
          entry.act.by === 'ferret' &&
          entry.act.what === 'other' &&
          entry.act.address !== undefined &&
          !sameSite(entry.act.address, began);
        if (!elsewhere) return true;
      }
      return false;
    };
  }

  /** What was done to this ferret's page from now on, read through the function this answers. */
  since(ferret: string, page: string): () => readonly TabAct[] {
    const from = this.next;
    return () =>
      this.done
        .filter(
          entry => entry.n >= from && entry.ferret === ferret && (entry.page === undefined || entry.page === page),
        )
        .map(entry => entry.act);
  }
}

/** The tabs a run holds right now, for the sentence a refused call is answered with. */
export class HeldTabs {
  private readonly held = new Set<string>();
  hold(page: string): void {
    this.held.add(page);
  }
  release(page: string): void {
    this.held.delete(page);
  }
  has(page: string): boolean {
    return this.held.has(page);
  }
}

/** What the ferret is told when its call opened a run. */
export const OFFER_WORDS =
  'The machine takes this sign-in to its end: the owner answers one request, step by step. Wait with input_wait; this tab is closed to you until it ends.';

/** What a sign-in with no saved account says when the page it opened shows no sign-in step. */
export const FRESH_NO_STEP =
  "No sign-in step was showing at that address. Call sign_in again with the address of the site's login page itself, or ask the owner.";
const FRESH_OFF = 'The machine could not open a window to sign in. Open the site with browser_open or ask the owner.';
const FRESH_BUSY = 'A sign-in is already under way on this browser profile. Wait for it, then call sign_in again.';

/** The one drive's wiring: what the drive reads, over this tab, with this run. */
export class SignInDoors {
  readonly tabs = new HeldTabs();
  /** A page whose run ended before any value was typed, and the document it was on: no second run there (no circle). */
  private readonly spent = new Map<string, string>();

  constructor(private readonly deps: SignInDoorDeps) {}

  /** Whether a run holds this tab now: a refused call on it says so in the run's words. */
  holds(page: string): boolean {
    return this.tabs.has(page);
  }

  /** Door 1. The run's request and the sentence for the ferret, or nothing: then the call is today's request. */
  async offer(ask: {
    readonly ferret: string;
    readonly page: { readonly id: string };
    /** The selectors the ferret named, one per box. A box it named by `ref` cannot be proved, so the call is today's. */
    readonly selectors: readonly (string | undefined)[];
  }): Promise<{ readonly request: string; readonly sentence: string } | undefined> {
    const { ferret, page } = ask;
    try {
      const vault = this.deps.vault();
      const guide = this.deps.guide();
      if (vault.openSignIn === undefined || guide?.beginSignIn === undefined) return undefined;
      if ((await this.deps.secure(ferret).catch(() => true)) !== false) return undefined;
      const identity = await this.deps.profileOf(ferret, page.id).catch(() => undefined);
      if (identity === undefined) return undefined;
      const first = await this.look(ferret, page.id, identity);
      if (first === undefined) return undefined;
      // A run that ended before any value was typed (Stop included) offers no second run on the same document: today's request.
      if (this.spent.get(page.id) === first.look.document) return undefined;
      const read = readableStep(first.look);
      if (read === undefined) return undefined;
      // The ferret's boxes must be exactly the boxes the reader proved.
      const proved = new Set(read.step.fields.map(field => field.selector));
      const named = ask.selectors;
      if (named.some(selector => selector === undefined) || named.length !== proved.size) return undefined;
      if (!named.every(selector => proved.has(selector as string))) return undefined;
      const lease = await guide.beginSignIn({ ferret, page: page.id }).catch(() => undefined);
      if (lease === undefined || 'refused' in lease) return undefined;
      const opened = await vault
        .openSignIn(ferret as FerretId, { page: page.id, start: read.origin, first: read.step })
        .catch(() => undefined);
      if (opened === undefined || !opened.ok) {
        lease.release();
        return undefined;
      }
      this.tabs.hold(page.id);
      void this.drive({
        ferret,
        page: page.id,
        tab: first.tab,
        run: opened.value,
        document: first.look.document,
        origin: read.origin,
        ferretTab: true,
        turn: () => lease.live?.() !== false,
        done: () => {
          lease.release();
          this.tabs.release(page.id);
        },
      });
      return { request: String(opened.value.request), sentence: OFFER_WORDS };
    } catch {
      return undefined;
    }
  }

  /**
   * Door 2. The machine's own window at `url` (https; a URL keeps its path), the drive in it, and the answer for the ferret:
   * `waiting` on the one request, or `stopped` with a sentence. Never a value.
   */
  async fresh(ask: {
    readonly ferret: string;
    readonly profile: string;
    readonly url: string;
  }): Promise<BrowserMachineSignInAnswer> {
    const stopped = (why: string): BrowserMachineSignInAnswer => ({ status: 'stopped', why });
    let url: URL;
    try {
      url = new URL(ask.url);
    } catch {
      return stopped(FRESH_OFF);
    }
    if (url.protocol !== 'https:') return stopped(FRESH_NO_STEP);
    const { ferret, profile } = ask;
    if (!(await this.deps.window.allowed(ferret).catch(() => false))) return stopped(FRESH_OFF);
    const vault = this.deps.vault();
    const guide = this.deps.guide();
    if (vault.openSignIn === undefined || guide?.beginSignIn === undefined) return stopped(FRESH_OFF);
    let page: Awaited<ReturnType<MachineWindowPorts['open']>>;
    try {
      page = await this.deps.window.open({ ferret, identity: profile, url: url.href });
    } catch {
      return stopped(FRESH_OFF);
    }
    if (page === undefined) return stopped(FRESH_OFF);
    const pageId = page.id;
    const close = async (): Promise<void> => await this.deps.window.close(ferret, pageId).catch(() => undefined);
    try {
      const first = await this.look(ferret, pageId, profile);
      const read = first === undefined ? undefined : readableStep(first.look);
      if (first === undefined || read === undefined) {
        await close();
        return stopped(FRESH_NO_STEP);
      }
      const lease = await guide.beginSignIn({ ferret, page: pageId }).catch(() => undefined);
      if (lease === undefined || 'refused' in lease) {
        await close();
        return stopped(lease === undefined ? FRESH_OFF : lease.refused || FRESH_BUSY);
      }
      const opened = await vault
        .openSignIn(ferret as FerretId, { page: pageId, start: read.origin, first: read.step })
        .catch(() => undefined);
      if (opened === undefined || !opened.ok) {
        lease.release();
        await close();
        return stopped(opened === undefined ? FRESH_OFF : opened.error);
      }
      void this.drive({
        ferret,
        page: pageId,
        tab: first.tab,
        run: opened.value,
        origin: read.origin,
        ferretTab: false,
        turn: () => lease.live?.() !== false,
        done: async () => {
          lease.release();
          await close();
        },
      });
      return { status: 'waiting', request: String(opened.value.request) };
    } catch {
      await close();
      return stopped(FRESH_OFF);
    }
  }

  /** One read of the page, over the same guard a recovery reads with; the tab it was read through is kept for the drive. */
  private async look(
    ferret: string,
    page: string,
    identity: string,
  ): Promise<{ readonly look: RecoverySnapshot; readonly tab: DriveTab } | undefined> {
    const tab = this.deps.tabOf({ ferret, page, identity });
    const look = await tab.read([]).catch(() => undefined);
    return look === undefined ? undefined : { look, tab };
  }

  /** The drive in the background: whatever happens in it, the turn and the window are given back once. */
  private async drive(run: {
    readonly ferret: string;
    readonly page: string;
    readonly tab: DriveTab;
    readonly run: SignInDrivePorts['run'];
    readonly origin: string;
    /** The document the run began on (door 1): a run that typed nothing is not offered again on it. */
    readonly document?: string;
    readonly ferretTab: boolean;
    readonly turn: () => boolean;
    readonly done: () => void | Promise<void>;
  }): Promise<void> {
    try {
      const outcome = await driveSignIn({
        tab: run.tab,
        run: run.run,
        began: run.origin,
        opener: run.origin,
        ferretTab: run.ferretTab,
        names: [],
        acts: this.deps.acts.since(run.ferret, run.page),
        busy: this.deps.acts.busy(run.ferret, run.page, run.origin),
        turn: run.turn,
        sleep: this.deps.sleep,
        nowMs: this.deps.nowMs,
        ...(this.deps.phone === undefined
          ? {}
          : { phone: async look => await this.deps.phone?.(run.ferret, run.page, look) }),
      });
      if (!outcome.typed && run.document !== undefined) {
        this.spent.set(run.page, run.document);
        // Only the newest few are kept: a page that is gone is never asked again.
        if (this.spent.size > 200) this.spent.delete(this.spent.keys().next().value as string);
      }
    } catch {
      await run.run.end('stopped', { why: DRIVE_WORDS.failed }).catch(() => undefined);
    } finally {
      await run.done();
    }
  }
}

export { MACHINE_WINDOW };

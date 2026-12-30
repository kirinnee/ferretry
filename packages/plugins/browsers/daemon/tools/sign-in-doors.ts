import { SIGN_IN_SAVED_HERE, type VaultApi } from '@ferretry/core-vault/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { BrowserIdentityGuide, BrowserMachineSignInAnswer } from '../../contract/port.ts';
import type { MachineWindowPorts } from './machine-window.ts';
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
 * THE THREE DOORS INTO A SIGN-IN RUN (docs/input-requests.md, "A sign-in is one request"). All end in the same drive
 * ({@link driveSignIn}); neither ever lets a ferret decide that a page is a sign-in.
 *
 * 1. {@link SignInDoors.offer}: `browser_request_input` on a ferret's own page. It is asked AFTER the page is resolved and BEFORE
 *    the ordinary card is raised, and opens a run only if ALL hold: the reader is sure of the step; the page is in the shared
 *    profile (not incognito, not a secure ferret); the ferret's boxes are exactly the ELEMENTS the reader proved (a ferret names a
 *    box by "#u" or by a ref, the reader by a structural path: the texts never match, the elements do); the profile's
 *    login turn is free; and the Vault opens the run (it refuses a site where a page script ever ran, and one a saved account
 *    signs in to). Anything else answers nothing and the call is today's request, unchanged.
 * 2. {@link SignInDoors.fresh}: `sign_in` with no saved account. The machine opens its OWN window at the address the ferret gave,
 *    reads it, and runs the drive there; a page with no sign-in step is `stopped`. The window closes at the end and the profile
 *    stays signed in.
 *
 * 3. {@link SignInDoors.whole}: a recovery of a saved account whose session ran out. Its own page shows the site's login, the account
 *    is Ask first, and the recovery already holds the profile's turn: it lends it, and the run is the ONE request the owner answers with
 *    one press on the saved account. Any refusal answers nothing and the recovery raises what it always raised.
 *
 * The drive runs in the background and answers to the Vault's run: the profile's turn is released and, for a window, the window is
 * closed, in the one `finally` that ends it.
 */

/** A box as a ferret names it: by a selector, or by the `ref` of its own read. */
export type BoxTarget =
  | { readonly kind: 'selector'; readonly selector: string }
  | { readonly kind: 'ref'; readonly ref: string };

/**
 * One look at some boxes of a page through Browsers' own page input target: which document it was (the page's lifetime and the
 * navigation) and which ELEMENTS the boxes are. Two names for one box (a path, "#u", a ref) give the same element.
 */
interface BoxLook {
  readonly lifetime: string | undefined;
  readonly navigationId: string;
  readonly boxes: readonly { readonly frameId: string; readonly backendNodeId: number }[];
}

/**
 * WHY a call opened no run: one fixed word per case, written to the daemon's log. Never an address, a value or a word of the page.
 * The Vault's own refusal is `vault: <its fixed sentence>`.
 */
type NoRunWord =
  | 'no-vault'
  | 'secure-ferret'
  | 'no-profile'
  | 'no-look'
  | 'no-step'
  | 'other-boxes'
  | 'turn-taken'
  | 'spent'
  | 'failed'
  | `vault: ${string}`;

/** The elements of a look as one set of keys. Two names for one element make the set smaller than the other side's, which never matches. */
const elementsOf = (look: BoxLook): ReadonlySet<string> =>
  new Set(look.boxes.map(box => `${box.frameId}\n${box.backendNodeId}`));

/** Whether the ferret's boxes and the reader's boxes are the same ELEMENTS of the same document. */
function sameElements(ferret: BoxLook | undefined, reader: BoxLook | undefined): boolean {
  if (ferret === undefined || reader === undefined) return false;
  if (ferret.lifetime !== reader.lifetime || ferret.navigationId !== reader.navigationId) return false;
  const mine = elementsOf(ferret);
  const theirs = elementsOf(reader);
  if (mine.size !== theirs.size) return false;
  for (const key of mine) if (!theirs.has(key)) return false;
  return true;
}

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
  /** Door 1: look at these boxes of the page, as elements; `undefined` when the page cannot show them (gone, other document, no such box). */
  readonly boxes: (ferret: string, page: string, named: readonly BoxTarget[]) => Promise<BoxLook | undefined>;
  /** Why a call opened no run, told to the daemon's log (see {@link NoRunWord}). */
  readonly why: (word: NoRunWord) => void;
  readonly sleep: (ms: number) => Promise<void>;
  readonly nowMs: () => number;
  /** The machine's own window: only {@link SignInDoors.fresh} opens one. */
  readonly window: Pick<MachineWindowPorts, 'allowed' | 'open' | 'close'>;
}

/**
 * WHAT WAS DONE TO EACH TAB by anyone but the Vault, kept in memory for the drive's fact 5. Every write passes ONE gate at the
 * kernel seam (`counted-act.ts`), so nothing that writes can leave no act; a person's input in the live picture is recorded where it
 * lands. A write on no page of its own (an `open`) is keyed by the ferret and counts against every tab of that ferret.
 */
export class TabActs {
  /** The acts that ENDED, each with its running number (from 1): the list only ever grows, and a number never slips. */
  private done: { readonly n: number; readonly key: string; readonly act: TabAct }[] = [];
  /** The acts that are running now. */
  private readonly flying = new Set<{ readonly key: string; readonly act: TabAct }>();
  private last = 0;
  private static readonly MAX = 4_096;

  /** `key` is what the act was made on: a page id, or the ferret's id for an act on its whole browser (an `open`). */
  record(key: string, act: TabAct): void {
    this.begin(key, act).end();
  }

  /** A write is "in flight" from its start until `end`, and joins the list when it ENDS, also when it failed (it may have moved the page). */
  begin(key: string, act: TabAct): { end(): void } {
    const flying = { key, act };
    this.flying.add(flying);
    return {
      end: () => {
        if (!this.flying.delete(flying)) return;
        this.last += 1;
        this.done.push({ n: this.last, ...flying });
        // A run reads by number; a long-lived daemon keeps the newest entries, and no number is ever reused.
        if (this.done.length > TabActs.MAX) this.done = this.done.slice(-TabActs.MAX);
      },
    };
  }

  /** Whether an act on this page (or on this ferret's whole browser) is still running; one that opened another site is not. */
  busy(ferret: string, page: string, began: string): () => boolean {
    return () => {
      for (const entry of this.flying) {
        if (entry.key !== ferret && entry.key !== page) continue;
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

  /** What was done to this ferret's page after act number `after`, and the newest number there is (of any page). */
  since(
    ferret: string,
    page: string,
  ): (after: number) => { readonly list: readonly TabAct[]; readonly newest: number } {
    return after => ({
      list: this.done
        .filter(entry => entry.n > after && (entry.key === page || entry.key === ferret))
        .map(entry => entry.act),
      newest: this.last,
    });
  }
}

/** The tabs a run holds right now, for the sentence a refused call is answered with. */
class HeldTabs {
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

/** How often a page that is still drawing itself is looked at again, and how long a window is given (door 2) before it is "no step". */
const LOOK_EVERY_MS = 700;
const FRESH_LOOK_MS = 15_000;

/** What the ferret is told when its call opened a run. */
export const OFFER_WORDS =
  'The machine takes this sign-in to its end: the owner answers one request, step by step. Wait with input_wait; this tab is closed to you until it ends.';

/** What the ferret is told when its recovery opened the owner's one request for the saved account. */
export const WHOLE_WORDS =
  'The owner answers one request with one press on the saved account. Wait with input_wait; this tab is closed to you until it ends.';

/** What a sign-in with no saved account says when the page it opened shows no sign-in step. */
export const FRESH_NO_STEP =
  "No sign-in step was showing at that address. Call sign_in again with the address of the site's login page itself, or ask the owner.";
export const FRESH_UNREAD =
  'The page at that address could not be read, so nothing is known about its sign-in. Open it with browser_open and look.';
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
    /** The boxes the ferret named, one per box, as it named them (a selector or a ref). */
    readonly boxes: readonly BoxTarget[];
  }): Promise<{ readonly request: string; readonly sentence: string } | undefined> {
    const { ferret, page } = ask;
    /** No run: say why in the log, then the call is today's request. */
    const no = (word: NoRunWord): undefined => {
      try {
        this.deps.why(word);
      } catch {
        // A log that fails never changes the answer.
      }
      return undefined;
    };
    try {
      const vault = this.deps.vault();
      const guide = this.deps.guide();
      if (vault.openSignIn === undefined || guide?.beginSignIn === undefined) return no('no-vault');
      if ((await this.deps.secure(ferret).catch(() => true)) !== false) return no('secure-ferret');
      const identity = await this.deps.profileOf(ferret, page.id).catch(() => undefined);
      if (identity === undefined) return no('no-profile');
      let first = await this.look(ferret, page.id, identity);
      if (first === undefined) return no('no-look');
      // A run that ended before any value was typed (Stop included) offers no second run on the same document: today's request.
      if (this.spent.get(page.id) === first.look.document) return no('spent');
      let read = readableStep(first.look);
      if (read === undefined) {
        // The ferret may ask while the page still loads: ONE more look after a short wait, then today's request.
        await this.deps.sleep(LOOK_EVERY_MS);
        first = await this.look(ferret, page.id, identity);
        if (first === undefined) return no('no-look');
        if (this.spent.get(page.id) === first.look.document) return no('spent');
        read = readableStep(first.look);
        if (read === undefined) return no('no-step');
      }
      // The ferret's boxes must be exactly the boxes the reader proved: the same ELEMENTS of the same document, looked at once each.
      if (ask.boxes.length === 0 || ask.boxes.length !== read.step.fields.length) return no('other-boxes');
      const ferretsLook = await this.deps.boxes(ferret, page.id, ask.boxes).catch(() => undefined);
      const readersLook = await this.deps
        .boxes(
          ferret,
          page.id,
          read.step.fields.map(field => ({ kind: 'selector' as const, selector: field.selector })),
        )
        .catch(() => undefined);
      if (!sameElements(ferretsLook, readersLook)) return no('other-boxes');
      const lease = await guide.beginSignIn({ ferret, page: page.id }).catch(() => undefined);
      if (lease === undefined || 'refused' in lease) return no('turn-taken');
      const run = { page: page.id, start: read.origin, first: read.step };
      let opened = await vault.openSignIn(ferret as FerretId, run).catch(() => undefined);
      let sentence = OFFER_WORDS;
      if (opened !== undefined && !opened.ok && opened.error === SIGN_IN_SAVED_HERE) {
        // A saved account signs in here: Accounts says which ONE, by its own choice, and the same run opens with it. None: today's request.
        const signIn = await guide.savedFor?.({ ferret, identity, origin: read.origin }).catch(() => undefined);
        if (signIn !== undefined) {
          opened = await vault.openSignIn(ferret as FerretId, { ...run, signIn }).catch(() => undefined);
          sentence = WHOLE_WORDS;
        }
      }
      if (opened === undefined || !opened.ok) {
        lease.release();
        return no(opened === undefined ? 'failed' : `vault: ${opened.error.slice(0, 200)}`);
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
      return { request: String(opened.value.request), sentence };
    } catch {
      return no('failed');
    }
  }

  /**
   * Door 3. A recovery that holds the profile's turn opens the Vault's run for the saved account `signIn` on the ferret's own page.
   * The turn is LENT (never begun again) and the recovery releases it once, when the run is over. `settled` is `answered` only when
   * the run ended `worked`; every other end (Stop, the time, the ferret, a page that moved) is `refused`. Nothing: no run opened, and
   * the recovery goes on exactly as it did.
   */
  async whole(ask: {
    readonly ferret: string;
    readonly page: string;
    readonly signIn: string;
    /** The profile (the identity that holds the site) and the site's own origin the page must be at. */
    readonly identity: string;
    readonly origin: string;
    /** Whether the turn the recovery holds is still ours (`BrowserSignInLease.live`). */
    readonly live?: () => boolean;
  }): Promise<
    | { readonly request: string; readonly sentence: string; readonly settled: Promise<'answered' | 'refused'> }
    | undefined
  > {
    const { ferret, page, identity } = ask;
    const no = (word: NoRunWord): undefined => {
      try {
        this.deps.why(word);
      } catch {
        // A log that fails never changes the answer.
      }
      return undefined;
    };
    try {
      const vault = this.deps.vault();
      if (vault.openSignIn === undefined) return no('no-vault');
      if ((await this.deps.secure(ferret).catch(() => true)) !== false) return no('secure-ferret');
      if ((await this.deps.profileOf(ferret, page).catch(() => undefined)) !== identity) return no('no-profile');
      if (this.tabs.has(page)) return no('turn-taken');
      const steady = await this.steady(ferret, page, identity);
      if (steady === undefined) return no('no-look');
      const { first, read } = steady;
      if (read.origin !== ask.origin) return no('no-step');
      if (this.spent.get(page) === first.look.document) return no('spent');
      const opened = await vault
        .openSignIn(ferret as FerretId, { page, start: read.origin, first: read.step, signIn: ask.signIn })
        .catch(() => undefined);
      if (opened === undefined || !opened.ok)
        return no(opened === undefined ? 'failed' : `vault: ${opened.error.slice(0, 200)}`);
      const run = opened.value;
      // How the drive ended the run: only `worked` is an answer.
      let how: string | undefined;
      const tracked: SignInDrivePorts['run'] = {
        request: run.request,
        step: async at => await run.step(at),
        withdraw: async () => await run.withdraw(),
        person: async at => await run.person(at),
        yours: async why => await run.yours(why),
        end: async (end, detail) => {
          how ??= end;
          await run.end(end, detail);
        },
        over: run.over,
      };
      this.tabs.hold(page);
      const settled = this.drive({
        ferret,
        page,
        tab: first.tab,
        run: tracked,
        document: first.look.document,
        origin: read.origin,
        ferretTab: true,
        turn: () => ask.live?.() !== false,
        // The recovery's turn is not ours to give back: it releases it once, when its own work is done.
        done: () => this.tabs.release(page),
      }).then((): 'answered' | 'refused' => (how === 'worked' ? 'answered' : 'refused'));
      return { request: String(run.request), sentence: WHOLE_WORDS, settled };
    } catch {
      return no('failed');
    }
  }

  /**
   * Door 2. The machine's own window at `url` (https; a URL keeps its path), the drive in it, and the answer for the ferret:
   * `waiting` on the one request, or `stopped` with a sentence. Never a value.
   *
   * `signIn` is the ONE saved, Ask first sign-in Accounts chose for this call: it goes to the Vault as it is, and the owner's one
   * press on the request signs in with it. Only this door ever sets it, and only on Accounts' word: a ferret can never name one.
   * Two fixed facts let Accounts tell why nothing was opened, never the words: `noStep` (the page shows no sign-in step) and
   * `savedAt` (the Vault refused because a saved account signs in at the page the address led to: the host of that page).
   */
  async fresh(ask: {
    readonly ferret: string;
    readonly profile: string;
    readonly url: string;
    readonly signIn?: string;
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
      const steady = await this.steady(ferret, pageId, profile);
      if (steady === undefined) {
        // "No step" is said of a page that was READ. One that never loaded, or cannot be read, says nothing about the sign-in.
        const read = (await this.look(ferret, pageId, profile)) !== undefined;
        await close();
        return read ? { status: 'stopped', why: FRESH_NO_STEP, noStep: true } : stopped(FRESH_UNREAD);
      }
      const { first, read } = steady;
      const lease = await guide.beginSignIn({ ferret, page: pageId }).catch(() => undefined);
      if (lease === undefined || 'refused' in lease) {
        await close();
        return stopped(lease === undefined ? FRESH_OFF : lease.refused || FRESH_BUSY);
      }
      const opened = await vault
        .openSignIn(ferret as FerretId, {
          page: pageId,
          start: read.origin,
          first: read.step,
          ...(ask.signIn === undefined ? {} : { signIn: ask.signIn }),
        })
        .catch(() => undefined);
      if (opened === undefined || !opened.ok) {
        lease.release();
        await close();
        // A saved account signs in at the page the address led to: nothing was asked, nothing typed. Accounts goes on with that host.
        if (opened !== undefined && !opened.ok && opened.error === SIGN_IN_SAVED_HERE)
          return { status: 'stopped', why: opened.error, savedAt: new URL(read.origin).host };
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

  /**
   * A page that draws its boxes by its own script a second or two after it opened: look again every {@link LOOK_EVERY_MS} until the
   * reader is sure of a step AND the next look shows the SAME step on the SAME document, for at most {@link FRESH_LOOK_MS}. A page
   * that moves on (a redirect to the provider's own login page) is looked at again; a step that is there and gone again is not taken.
   */
  private async steady(
    ferret: string,
    page: string,
    identity: string,
  ): Promise<
    | {
        readonly first: { readonly look: RecoverySnapshot; readonly tab: DriveTab };
        readonly read: NonNullable<ReturnType<typeof readableStep>>;
      }
    | undefined
  > {
    const until = this.deps.nowMs() + FRESH_LOOK_MS;
    let before: string | undefined;
    for (;;) {
      const first = await this.look(ferret, page, identity);
      const read = first === undefined ? undefined : readableStep(first.look);
      if (first !== undefined && read !== undefined) {
        const key = `${first.look.document}\n${JSON.stringify(read.step)}`;
        if (key === before) return { first, read };
        before = key;
      } else before = undefined;
      if (this.deps.nowMs() >= until) return undefined;
      await this.deps.sleep(LOOK_EVERY_MS);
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

import { type NavigationEvidence, type NavigationTotals, TOTALS_OVERFLOW } from '../target/lib/navigation-evidence.ts';
import type { BrowserActAfter, BrowserActGuard, BrowserGuardPage, BrowserPairingState } from './service.ts';

/**
 * WHAT THE GUARD ASKS OF THE DAEMON'S OWN FACTS, none of which a page script can write (docs/pairing.md, "Never show it to
 * an agent"). Built once from the plugin's ports (`../protection/windows.ts`) and handed to every agent content boundary.
 */
export interface ProtectionWindows {
  /** The daemon's clock, in epoch milliseconds: the same one the credentials' ledgers keep their intervals on. */
  now(): number;
  /**
   * The origins of the Ferretry app this machine serves or advertises (the hosted app, the advertised app and the allowed
   * browser origins, the local listener) — never one hard-coded address. `undefined` when they cannot be said: every
   * page is then taken for an app page (fail closed).
   */
  appOrigins(): ReadonlySet<string> | undefined;
  /**
   * Whether a credential (a pairing code, a share invite) was live at ANY instant from `sinceMs` until now. A provider
   * that is missing, throws or cannot say answers yes: unknown is live.
   */
  liveSince(sinceMs: number): boolean;
}

/**
 * What a ferret is told when a call that hands content back is discarded only because a new document loaded during it and
 * an app origin was in the group: NOT the pairing sentence, because no code need be live — an ordinary redirect of an app
 * page ends here too — and a ferret told "this page shows a pairing code" would stop and ask the owner for nothing.
 */
export const DOCUMENT_REPLACED_REFUSAL =
  'not shown: the page loaded a new document during this call. Nothing was read; try again.';

/** Scripts can outlive their answer; historical logs can outlive the document that wrote them. */
export type GuardedKind = 'content' | 'script' | 'history';

/** An origin that is, or cannot be told from, one of the app's. */
const isApp = (origin: string, apps: ReadonlySet<string> | undefined): boolean =>
  apps === undefined || origin === '?' || apps.has(origin);

/** Whether any frame of the target is on an app origin right now. */
const onApp = (nav: NavigationEvidence, apps: ReadonlySet<string> | undefined): boolean =>
  nav.frames.some(origin => isApp(origin, apps));

/** Whether the target has ever, in its life, committed an app origin — or lost the history that could say it did not. */
const everApp = (nav: NavigationEvidence, apps: ReadonlySet<string> | undefined): boolean =>
  nav.overflow || nav.origins.some(entry => isApp(entry.origin, apps));

/** When the target first committed an app origin; the instant it began being watched when that cannot be told. */
function firstApp(nav: NavigationEvidence, apps: ReadonlySet<string> | undefined): number | undefined {
  const times = nav.origins.filter(entry => isApp(entry.origin, apps)).map(entry => entry.firstAt);
  if (nav.overflow) times.push(nav.watchedSince);
  return times.length === 0 ? undefined : Math.min(...times);
}

const anyOnApp = (state: BrowserPairingState, apps: ReadonlySet<string> | undefined): boolean =>
  state.targets.some(target => onApp(target.nav, apps));

/**
 * Whether a frame of any page of the group is on an origin KNOWN to be Ferretry's own app (or any origin at all, when the
 * app's origins cannot be said): a page that is only POSSIBLY the app's (blank, opaque, unreadable) is not. A script is
 * never run where this is true.
 */
const onOwnApp = (state: BrowserPairingState, apps: ReadonlySet<string> | undefined): boolean =>
  state.targets.some(target => target.nav.frames.some(origin => apps === undefined || apps.has(origin)));

/** Whether a link counted under this origin was committed on the app, or somewhere that cannot be told apart from it. */
const appLink = (origin: string, apps: ReadonlySet<string> | undefined): boolean =>
  isApp(origin, apps) || origin === 'null' || origin === TOTALS_OVERFLOW;

/** How many pairing links the worker has seen committed on the app's origins, in every page it ever watched. */
const appLinks = (totals: NavigationTotals, apps: ReadonlySet<string> | undefined): number =>
  Object.entries(totals.links).reduce((sum, [origin, count]) => (appLink(origin, apps) ? sum + count : sum), 0);

/**
 * Whether what the WORKER counts across all its pages moved between two looks: ANY link committed on an app origin, or
 * any navigation it lost track of, discards the call WHEREVER it began and ended. A call can start away from the app, take
 * the app's page in on the way and finish away from it, and a page that came into the group and left it again takes no
 * count with it. Neither count can go down.
 */
const totalsMoved = (before: NavigationTotals, now: NavigationTotals, apps: ReadonlySet<string> | undefined): boolean =>
  now.lost !== before.lost || appLinks(now, apps) !== appLinks(before, apps);

/**
 * THE GUARD EVERY AGENT ACT THAT COULD HAND BACK A PAGE'S CONTENT RUNS (docs/pairing.md, "Never show it to an agent").
 *
 * The AUTHORITY is the daemon's own record of when a credential was live (`windows.liveSince`: a pairing code, a share
 * invite), joined with the browser's own record of where each page and frame has been (`NavigationEvidence`): neither is in
 * a page's DOM, so no page script and no navigation can erase them. The DOM marker the app sets is a HINT on top of that —
 * it can add a refusal, never remove one.
 *
 * - BEFORE the act (inside the page's queue): refused when the page, or any window of its opener group, shows the marker;
 *   when the browser cannot say where they are; when a credential is live NOW and any of them is on an app origin; and
 *   when one still sits on an app page a pairing link arrived on.
 * - AFTER the act, success or failure: refused — and then neither the answer nor the failure's own words are shown — when a
 *   credential was live at any instant from before the act began and the act touched an app origin at any point (it began
 *   there, ended there, or a page or a frame of the group moved to one meanwhile, closed or not), when a link of the
 *   pairing grammar was committed meanwhile, or when the hints moved.
 * - A SCRIPT is held to more: on an app target it is refused for the rest of the page's life once any credential was live
 *   since the page first showed the app, and for the rest of the life of one that ever committed a pairing link — a script
 *   that is already running, or that left a callback behind, can read a code that appears after its own answer was
 *   discarded, so only never starting it contains it.
 *
 * - A DOCUMENT THAT CAME AND WENT BETWEEN THE TWO LOOKS (`handsBack`, the calls that hand a page's content back): a document
 *   that shows a code and is replaced before the second look takes its marker and its sighting count with it, so both looks
 *   say "nothing". The worker counts every real document commit and every frame that goes (`NavigationEvidence.documents`);
 *   when that moved during such a call and an app origin was in the group before, after or at any point between, the answer
 *   is discarded with its OWN sentence (`DOCUMENT_REPLACED_REFUSAL`: nothing was read, try again), not the pairing one — whether or not a credential of this daemon was live, because a code another machine minted is not in
 *   the daemon's own record. Pages that load frames all the time (an ad, a video) are not refused: the count only
 *   matters where an app origin is involved. A click or a form fill is not here: it hands back no content, and one that
 *   loads a new page would be reported refused although it happened.
 * - THE WORKER'S TOTALS (`NavigationTotals`, over every page it ever watched): a call during which ANY link of the pairing
 *   grammar was committed on an app origin, or any navigation was lost, is refused whatever the endpoints were and
 *   whatever any page did meanwhile (closed, left the group, came back); and while the worker has lost track of ANY
 *   navigation (it is BLIND, for good, until a fresh worker starts a fresh ledger) the app's own pages are not answered.
 * - A SCRIPT is never run on a page of a Ferretry app origin, or on one whose group has one (`refuseScript`): no live
 *   code, no history and no marker changes that, because a script shares the document's DOM with the app. Reads are not
 *   held to it.
 *
 * `refuse` makes the caller's own refusal (a tool error, an API error): the sentence is the caller's, and it names no
 * content. A person's calls never come here. A page that cannot be asked is one that cannot be shown (fail closed).
 */
export function pairingScreenGuard(
  refuse: () => Error,
  windows: ProtectionWindows,
  kind: GuardedKind = 'content',
  refuseScript: () => Error = refuse,
  handsBack = false,
  refuseReplaced: () => Error = refuse,
): BrowserActGuard {
  return async (page: BrowserGuardPage): Promise<BrowserActAfter> => {
    // Read BEFORE the first look at the page: a credential minted between this instant and the look is inside the window.
    const started = windows.now();
    const before = await page.pairingState?.();
    if (before === undefined || before.marked) throw refuse();
    const apps = windows.appOrigins();
    if (kind === 'script' && onOwnApp(before, apps)) throw refuseScript();
    if (anyOnApp(before, apps) && windows.liveSince(started)) throw refuse();
    // A worker that has lost track of a navigation cannot say a page of the app was not entered by a pairing link.
    if (before.totals.lost > 0 && anyOnApp(before, apps)) throw refuse();
    // A document a pairing link opened is a pairing screen wherever it is served (v4 #1598): the daemon cannot know every
    // deployment's app origin, so this holds on ANY origin.
    if (before.targets.some(target => target.nav.linked)) throw refuse();
    // A page on the app that a pairing link once arrived on is refused for as long as a credential was live at any instant
    // its documents have existed. The app's own page that a real navigation brought in AFTER the pairing was over (the
    // redeemed code's interval ended before it began) is a document no code was ever live in, and is read like any other.
    if (
      before.targets.some(
        target => target.nav.taintSeq > 0 && onApp(target.nav, apps) && windows.liveSince(target.nav.documentAt),
      )
    )
      throw refuse();
    // Console/network buffers span document loads. A fresh document cannot authorize an older document's records.
    if (kind === 'script' || kind === 'history') {
      for (const { nav } of before.targets) {
        if (nav.taintSeq > 0) throw refuse();
        const first = firstApp(nav, apps);
        if (first !== undefined && windows.liveSince(first)) throw refuse();
      }
    }
    return async later => {
      const now = await later.pairingState?.();
      if (now === undefined || now.marked) throw refuse();
      if (now.seen !== before.seen) throw refuse();
      const apps = windows.appOrigins();
      // The script's own rule first: it stands for the act whatever else the call saw, answer or error.
      if (kind === 'script' && (onOwnApp(before, apps) || onOwnApp(now, apps))) throw refuseScript();
      if (totalsMoved(before.totals, now.totals, apps)) throw refuse();
      if (now.totals.lost > 0 && (anyOnApp(before, apps) || anyOnApp(now, apps))) throw refuse();
      // A window that opened or closed meanwhile is a hint worth a refusal only where an app origin is in the group: the
      // navigation history below covers every window that joined or left, and a group away from the app (a popup a click
      // opened on some other site) has no credential to show.
      if (now.pages !== before.pages && (anyOnApp(before, apps) || anyOnApp(now, apps))) throw refuse();
      const priors = new Map(before.targets.map(target => [target.id, target.nav] as const));
      let involved = anyOnApp(before, apps) || anyOnApp(now, apps);
      let replaced = false;
      for (const { id, nav } of now.targets) {
        const prior = priors.get(id);
        if (prior === undefined) {
          // A window that joined the group meanwhile: whatever it has been is part of the act.
          involved ||= everApp(nav, apps);
          if (nav.taintSeq > 0) throw refuse();
        } else if (nav.seq !== prior.seq) {
          if (nav.taintSeq > prior.seq) throw refuse();
          if (nav.documents !== prior.documents) replaced = true;
          involved ||=
            nav.overflow || nav.origins.some(entry => isApp(entry.origin, apps) && entry.lastSeq > prior.seq);
        }
      }
      // A window that left the group meanwhile takes its documents, not its history, with it.
      const remaining = new Set(now.targets.map(target => target.id));
      for (const { id, nav } of before.targets) if (!remaining.has(id)) involved ||= everApp(nav, apps);
      if (involved && windows.liveSince(started)) throw refuse();
      // Last, after every rule that names a code: this one is the call that loaded a new document and nothing more.
      if (handsBack && replaced && involved) throw refuseReplaced();
    };
  };
}

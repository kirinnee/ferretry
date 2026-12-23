/**
 * Who sizes the shared page, and when this screen asks for its own size.
 *
 * THE DAEMON KEEPS A SIZE PER PAGE, AND MORE THAN ONE THING SETS IT: the screen that is watching, a second screen (a phone and a
 * desktop on the same ferret), the ferret itself (`fy browser resize`, an emulation), and a tab opened at the default 1280x800. A
 * screen that sent "my size" once and remembered that it had would leave the page at whatever the others made it — a small picture
 * in a large grey box. So this screen compares what it WANTS with what the daemon REPORTS for the page on screen, every time either
 * moves, and asks only when they differ.
 *
 * Two screens must not fight. Asking is decided by who is using the page:
 * - a size this screen has not asked for on this page yet (its own box changed, a page it never sized, the first look) is asked for;
 * - a size it asked for and never saw take hold (lost, refused) is asked for again after a wait, a few times;
 * - a size that took hold and was then changed by someone else is taken back only by the screen being used (it acted on the page a
 *   moment ago), and never more than {@link MAX_TAKE_BACKS} times a minute: an idle screen lets the other one have the page.
 *
 * Pure: every clock and every fact is an argument, so the rule is tested without a browser.
 */

import { cappedBrowserScale } from '../../contract/wire/target.ts';

/** What this screen wants for a page: its box in CSS pixels and how sharp, as the daemon would draw it. */
export interface WantedViewport {
  readonly width: number;
  readonly height: number;
  /** The scale the daemon will really draw at: already lowered to its pixel cap, 1 when sharper is not asked for. */
  readonly scale: number;
}

/** What the daemon reports for the page on screen. */
export interface ReportedViewport {
  readonly width: number;
  readonly height: number;
  readonly scale?: number;
}

/** What this screen remembers of one page: the size it last asked for, when, how often, and whether it ever saw it take hold. */
export interface PageSizing {
  readonly asked: string;
  readonly askedAt: number;
  readonly attempts: number;
  readonly held: boolean;
}

/** How long an ask may take to show in the daemon's report before it counts as lost. */
export const ASK_SETTLE_MS = 4_000;
/** How many times a size that never took hold is asked for. */
export const MAX_ATTEMPTS = 3;
/** How recently the person acted on this screen's page for it to take the page back from another screen. */
export const CLAIM_WINDOW_MS = 20_000;
/** How many times a minute a changed-by-someone-else size is taken back at most, claimed or not. */
export const MAX_TAKE_BACKS = 3;
const TAKE_BACK_WINDOW_MS = 60_000;

export const viewportKey = (viewport: ReportedViewport): string =>
  `${String(viewport.width)}x${String(viewport.height)}@${String(viewport.scale ?? 1)}`;

/** The wish as the daemon would draw it: the scale it asks for is lowered the way the daemon lowers it, so the two compare. */
export const wantedViewport = (width: number, height: number, scale: number): WantedViewport => ({
  width,
  height,
  scale: cappedBrowserScale(width, height, scale),
});

export type SizeDecision = 'none' | 'ask';

export interface SizeFacts {
  readonly wanted: WantedViewport;
  /** The daemon's report for the page on screen; null until it has answered. */
  readonly reported: ReportedViewport | null;
  /** What this screen remembers of the page on screen; undefined: it never asked for this page. */
  readonly sizing: PageSizing | undefined;
  readonly now: number;
  /** When the person last acted on this screen's page (or came back to it), or null. */
  readonly claimedAt: number | null;
  /** When the size the daemon reports now was first seen here: only an act AFTER it takes the page back. */
  readonly changedAt: number;
  /** When this screen last took a page back from another size. */
  readonly takeBacks: readonly number[];
}

export const decideSize = ({
  wanted,
  reported,
  sizing,
  now,
  claimedAt,
  changedAt,
  takeBacks,
}: SizeFacts): SizeDecision => {
  const wantedKey = viewportKey(wanted);
  if (reported !== null && viewportKey(reported) === wantedKey) return 'none';
  // A page this screen has not asked for, or a different size than it last asked for (its own box moved): this screen decides.
  if (sizing === undefined || sizing.asked !== wantedKey) return 'ask';
  // The same ask is still on its way.
  if (now - sizing.askedAt < ASK_SETTLE_MS) return 'none';
  if (!sizing.held) return sizing.attempts < MAX_ATTEMPTS ? 'ask' : 'none';
  // It held, and someone else changed it since: only the screen being used takes it back, and not in a loop.
  if (claimedAt === null || claimedAt < changedAt || now - claimedAt > CLAIM_WINDOW_MS) return 'none';
  return takeBacks.filter(at => now - at < TAKE_BACK_WINDOW_MS).length < MAX_TAKE_BACKS ? 'ask' : 'none';
};

/** What this screen remembers once it has seen the daemon's report: an ask that shows there has taken hold. */
export const observeReport = (sizing: PageSizing | undefined, reported: ReportedViewport): PageSizing | undefined =>
  sizing !== undefined && !sizing.held && viewportKey(reported) === sizing.asked ? { ...sizing, held: true } : sizing;

/** A page found at the size this screen wants counts as held, though this screen never asked for it. */
export const observeFit = (
  sizing: PageSizing | undefined,
  reported: ReportedViewport,
  wanted: WantedViewport,
): PageSizing | undefined =>
  viewportKey(reported) === viewportKey(wanted) && (sizing?.asked !== viewportKey(wanted) || !sizing.held)
    ? { asked: viewportKey(wanted), askedAt: 0, attempts: 0, held: true }
    : sizing;

/** The take-backs still counted after this one: those of the last minute, and now. */
export const withTakeBack = (takeBacks: readonly number[], now: number): readonly number[] => [
  ...takeBacks.filter(at => now - at < TAKE_BACK_WINDOW_MS),
  now,
];

/** What this screen remembers once it has asked: a repeat of the same ask counts an attempt. */
export const recordAsk = (sizing: PageSizing | undefined, wanted: WantedViewport, now: number): PageSizing => {
  const asked = viewportKey(wanted);
  return {
    asked,
    askedAt: now,
    attempts: sizing?.asked === asked ? sizing.attempts + 1 : 1,
    held: false,
  };
};

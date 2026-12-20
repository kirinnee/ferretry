import type { BrowserPageSummary } from '../../contract/wire/browser.ts';
import type { SurfaceOpener } from '../../contract/wire/surface.ts';
import type { PageCause } from './runtime-state.ts';

/**
 * WHO OWNS A POPUP — one rule: **a ferret's end closes a page only when it is CERTAIN the ferret owns it.**
 *
 * Certain means one of two things. The ferret's own act opened the page (the answer of its tool listed it). Or the page is
 * a popup whose opener is such a page, the popup was listed by the ferret's own act on that opener (or in the same
 * snapshot as an opener that was), its opener was already known when it was first listed, and no person has EVER sent
 * input to it or to anything in its opener chain. Anything else — a status read that saw it before an input's listing, a
 * navigation nobody is known to have done, an opener that Chrome reported late, a person's input anywhere in the chain —
 * is kept open: a page a person might own is never closed. A kept popup stays open until the idle clock (15 minutes with no
 * screen attached) stops the browser.
 */

/** The act whose answer is being listed, and who does it: a popup it opened off `pageId` is that doer's. */
export interface PopupOrigin {
  readonly pageId: string;
  readonly cause: PageCause;
}

/** What is already known of a page a popup came from. */
export interface KnownPage {
  readonly owner?: string;
  readonly cause?: PageCause;
}

/** What is decided for one popup: its owner (its opener's session) and, only when certain, its cause. */
export interface PopupDecision {
  readonly owner?: string;
  readonly cause?: PageCause;
}

/** The doer the daemon attests for an act, as a cause. */
export function causeOfOpener(opener: SurfaceOpener | undefined): PageCause | undefined {
  if (opener === undefined) return undefined;
  return opener.by === 'agent' ? { by: 'agent', sessionId: opener.sessionId, chain: [] } : { by: 'person' };
}

/** A page's cause: the one decided when it was first listed (a popup), else who opened it by name. Never inferred later. */
export function causeOfPage(fixed: PageCause | undefined, opener: SurfaceOpener | undefined): PageCause | undefined {
  return fixed ?? causeOfOpener(opener);
}

/**
 * Decides, ONCE, who owns and (when certain) who caused each popup first listed now, from what is known of its opener.
 * An opener first listed in the same snapshot is resolved first, so a nested popup is decided from it.
 */
export function decidePopups(
  fresh: readonly BrowserPageSummary[],
  origin: PopupOrigin | undefined,
  known: (pageId: string) => KnownPage,
): ReadonlyMap<string, PopupDecision> {
  interface Decided extends PopupDecision {
    /** Decided from the act that listed it: a popup listed with it shares that act. */
    readonly byAct: boolean;
  }
  const decided = new Map<string, Decided>();
  const parentOf = (id: string): Decided => decided.get(id) ?? { ...known(id), byAct: false };
  let waiting = [...fresh];
  while (waiting.length > 0) {
    const ready = waiting.filter(page => !waiting.some(other => other.id === page.openerId));
    // A lineage that loops cannot be resolved: take the rest as they are rather than never finish.
    const now = ready.length > 0 ? ready : waiting;
    for (const page of now) {
      const parent = page.openerId === undefined ? undefined : parentOf(page.openerId);
      const opener = parent?.cause;
      let cause: PageCause | undefined;
      let byAct = false;
      if (page.openerId !== undefined && opener?.by === 'agent') {
        const listedByAct = origin !== undefined && origin.pageId === page.openerId;
        // The ferret's own act listed it on a ferret's own page, or it shares the act that listed its opener.
        if (listedByAct && origin.cause.by === 'agent' && origin.cause.sessionId === opener.sessionId) byAct = true;
        else if (!listedByAct && parent?.byAct === true) byAct = true;
        if (byAct) cause = { by: 'agent', sessionId: opener.sessionId, chain: [page.openerId, ...opener.chain] };
      }
      decided.set(page.id, {
        ...(parent?.owner === undefined ? {} : { owner: parent.owner }),
        ...(cause === undefined ? {} : { cause }),
        byAct,
      });
    }
    waiting = waiting.filter(page => !now.includes(page));
  }
  return decided;
}

/**
 * The pages whose hold must be asked before the end closes `pageId` for `sessionId`: the page and its whole opener chain.
 * `undefined` is "not certain" — the page stays open. A person's input, ever, on any of them is not certain either.
 */
export function pagesToCheckBeforeClosing(
  sessionId: string,
  pageId: string,
  cause: PageCause | undefined,
  touchedByPerson: ReadonlySet<string>,
): readonly string[] | undefined {
  if (cause?.by !== 'agent' || cause.sessionId !== sessionId) return undefined;
  // A ferret's own page is judged by its hold alone; a popup also by any input a person ever gave it or its openers.
  const chain = cause.chain.length === 0 ? [pageId] : [pageId, ...cause.chain];
  return cause.chain.length > 0 && chain.some(id => touchedByPerson.has(id)) ? undefined : chain;
}

/** Whether a person holds any of these pages now; a hold that cannot be read counts as held. */
export async function anyHeld(
  held: (pageId: string) => Promise<boolean>,
  pageIds: readonly string[],
): Promise<boolean> {
  for (const id of pageIds) if (await held(id).catch(() => true)) return true;
  return false;
}

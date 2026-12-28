/**
 * WHICH FERRET A PIECE OF COMPOSER STATE BELONGS TO: the daemon and the ferret, and optionally the Agenda item whose
 * own draft slot it is (today's `daemon-scope.ts`, renamed to the words). Two paired daemons can hold ferrets with the
 * same id, so a draft, a quote target or a pinned pane is always named by both.
 */

/** A paired daemon's durable id, as the shell recorded it for the half's client. */
export type ComposerDaemonId = string;

export interface DaemonFerretScope {
  readonly daemonId: ComposerDaemonId;
  readonly ferretId: string;
  /**
   * The DRAFT SLOT inside the ferret: the agenda item whose own composer this is (an Inbox card). Absent is the
   * ferret's chat.
   */
  readonly item?: string;
}

const requireFerretId = (value: string): string => {
  if (value.trim() === '') throw new Error('ferretId must not be empty');
  return value;
};

/** Creates the required `(daemonId, ferretId)` identity; `item` names an Inbox card's own draft slot. */
export const daemonFerretScope = (
  daemon: { readonly daemonId: ComposerDaemonId },
  ferretId: string,
  item?: string,
): DaemonFerretScope => ({
  daemonId: daemon.daemonId,
  ferretId: requireFerretId(ferretId),
  ...(item === undefined ? {} : { item }),
});

/** A collision-safe key for persisted or in-memory ferret state; an item slot adds a third part. */
export const daemonFerretKey = (scope: DaemonFerretScope): string =>
  JSON.stringify(
    scope.item === undefined ? [scope.daemonId, scope.ferretId] : [scope.daemonId, scope.ferretId, scope.item],
  );

// ─── the pane in front of the reader (today's pin-bridge.ts) ──────────────────────────────────────────────────────

/**
 * THE PANES IN FRONT, LAST ONE IN ON TOP. A page kept under an overlay (a chat under an agenda item that draws the same ferret's chat for its
 * message box) means two panes can claim the same ferret at once; each one's leaving takes out only its own claim, so the one before is the
 * foreground again, and a ferret's chat is never "nothing in front" while it is still on screen.
 */
const panes: DaemonFerretScope[] = [];

/**
 * Declares the complete identity of the pane currently in front of the reader. The ferret screen sets it (Ferrets'
 * pinned panes, Conversation's chat); a quote with no explicit scope goes there and nowhere else. `null` says nothing is in front.
 */
export const setForegroundPinScope = (scope: DaemonFerretScope | null): void => {
  if (scope === null) {
    panes.length = 0;
    return;
  }
  if (!panes.includes(scope)) panes.push(scope);
};

/** Takes a departing pane's own claim out (the one before it is in front again); one that never claimed leaves the others alone. */
export const clearForegroundPinScope = (scope: DaemonFerretScope): void => {
  const own = panes.lastIndexOf(scope);
  if (own !== -1) {
    panes.splice(own, 1);
    return;
  }
  const key = daemonFerretKey(scope);
  const same = panes.map(each => daemonFerretKey(each)).lastIndexOf(key);
  if (same !== -1) panes.splice(same, 1);
};

export const getForegroundPinScope = (): DaemonFerretScope | null => panes[panes.length - 1] ?? null;

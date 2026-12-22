/**
 * What a page's `commit` says besides "saved" or "failed" (onboarding's own pages and frame share these; the kernel's `commit` contract,
 * a rejection with an Error, does not change):
 *   - `HeldSave`: the save did not take effect and trying again will not help (a change waits for the owner, no right to configure, a file
 *     that does not check). The frame says its words as a quiet note in the warning ink (no error, the ferret is not worried) and stays;
 *     the page lets the next Next with the same pick through.
 *   - `GoOnLater`: leave this page now and record it LATER (never done): the person was told, and nothing in effect answers the question.
 */
export class HeldSave extends Error {
  override readonly name = 'HeldSave';
}

export class GoOnLater extends Error {
  override readonly name = 'GoOnLater';
  constructor() {
    super('Go on, left for later.');
  }
}

/**
 * `SaidOnPage`: the page already says why the save failed, in its own place (a card), so the frame adds no second line above Next; the
 *     person stays on the page and can press Next again.
 */
export class SaidOnPage extends Error {
  override readonly name = 'SaidOnPage';
}

/**
 * A save that failed the same way twice for the same pick: the frame says it as a failure (red, as ever) and offers "Decide later"
 * beside it, which leaves the page recorded LATER. Nobody is stuck behind a daemon that answers but can never write.
 */
export class RetryOrLater extends Error {
  override readonly name = 'RetryOrLater';
}

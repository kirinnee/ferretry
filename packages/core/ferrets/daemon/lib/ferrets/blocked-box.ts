import type { PermissionRequest } from '../protocol/session-permission.ts';

/**
 * WHICH FERRET'S QUESTION IS HELD BACK BY TEXT IN ITS MESSAGE BOX, from the daemon's last look at its pane.
 *
 * The fact is MEMORY and nothing else: the stored request stays the ordinary shape, so `state.json` and its hash do not move
 * (a stored field would rewrite every ferret's file once and keep an older daemon from reading them after a way back). The
 * turn watch notes each look it records; what the daemon serves of the request adds `blockedBy` while the note stands.
 * After a restart the note is empty until the next look (about every 2 s): for that moment a page may still draw its
 * buttons, which is safe, because the answer path reads the pane FRESH and refuses with the sentence.
 */
export class BlockedBoxMemory {
  readonly #held = new Set<string>();

  /** Notes what one recorded look said of the ferret's question: held back, or not (or no question at all). */
  note(ferret: string, request: PermissionRequest | undefined): void {
    if (request?.blockedBy === undefined) this.#held.delete(ferret);
    else this.#held.add(ferret);
  }

  /** Whether the last recorded look saw this ferret's question held back by text in the box. */
  held(ferret: string): boolean {
    return this.#held.has(ferret);
  }
}

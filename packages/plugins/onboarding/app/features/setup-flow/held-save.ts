/**
 * A save the machine took but HELD for the owner is not a failed save: a page's `commit` rejects with one of these, and the frame says its
 * words as a quiet note in the warning ink (no error colour, the ferret does not look worried) while the page stays; the next Next goes on.
 * Onboarding's own pages and frame share it, so the kernel's `commit` contract (a rejection with an Error) does not change.
 */
export class HeldSave extends Error {
  override readonly name = 'HeldSave';
}

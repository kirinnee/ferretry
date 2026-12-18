/**
 * AN ARCHIVE IS A WRITE THE SEARCH INDEX MUST TAKE. Archiving a closed task stamps its row (`archived_at`), which marks it for the task
 * index (an archived task is not indexed); no `board.changed` is published for it, so the board starts the index job itself, once the
 * archive landed. A refused or missing task wrote nothing, so it starts nothing.
 */
import type { Archivable } from '@ferretry/kernel/contract';

/** The board's offer to retention, with the index job started after every archive that landed. */
export const kickingAfterArchive = (offer: Archivable, kick: () => void): Archivable => ({
  ...offer,
  archive: async id => {
    const outcome = await offer.archive(id);
    if (outcome.done) kick();
    return outcome;
  },
});

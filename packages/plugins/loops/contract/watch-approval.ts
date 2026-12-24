/**
 * WHETHER A WATCH IS APPROVED FROM THE AGENDA. OFF until a watch has a limit on how often it may wake a ferret: an easy button must not
 * open a cost with no end (owner decision 23 Dec 2026). While it is off Loops raises NO approvable watch item and the watch card draws
 * no Approve or Reject; a waiting watch is approved by the command that exists (`fy watch approve`), typed by the owner himself.
 * The approval code, the card's buttons and their tests stay; the next change turns this on.
 */
export const WATCH_APPROVAL_ON_AGENDA = false;

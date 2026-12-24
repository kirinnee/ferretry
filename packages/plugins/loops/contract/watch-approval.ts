/**
 * WHETHER A WATCH IS APPROVED FROM THE AGENDA. ON: a watch now has a limit on how often it may wake a ferret (at most 24 wakes a day, the
 * same thing said once, an end of 7 days when none is given), and the approval shows that before the click. It was off (owner decision 23
 * Dec 2026) because an easy button must not open a cost with no end. Off again: Loops raises NO approvable watch item and the card draws no
 * Approve or Reject; a waiting watch is then approved by the command that exists (`fy watch approve`), typed by the owner himself.
 */
export const WATCH_APPROVAL_ON_AGENDA = true;

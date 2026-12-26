/**
 * THE ONE ROW FOR A QUESTION WARDEN COULD NOT READ.
 *
 * The writer (`daemon/lib/command-prompt.ts`) puts this text in the Activity row's `detail`; every reader that treats the row
 * differently (the ferret's sentence, the day's tally, the Activity page chip) tells it from a refusal that waits for the owner by
 * comparing the `detail` to THIS constant, never by searching the text.
 * The row is the existing `refuse_command` action with the outcome `held`: no new action kind, so the contract is the same.
 */
export const UNREAD_QUESTION_NOTE = 'Could not read this question; nothing was pressed.';

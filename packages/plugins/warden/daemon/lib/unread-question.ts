/**
 * THE ONE ROW FOR A QUESTION WARDEN COULD NOT READ.
 *
 * The writer (`command-prompt.ts`) puts this text in the Activity row's `detail`, and the reader that words the row for a ferret
 * (`ferret-sentences.ts`) tells that row from a refusal by comparing the `detail` to THIS constant, never by searching the text.
 * The row is the existing `refuse_command` action with the outcome `held`: no new action kind, so the contract is the same.
 */
export const UNREAD_QUESTION_NOTE = 'Could not read this question; nothing was pressed.';

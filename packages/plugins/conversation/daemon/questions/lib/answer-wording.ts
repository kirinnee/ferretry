/**
 * What a person is told when a structured answer could not be delivered.
 *
 * The driver's own sentences ("the rendered form is not the exact pending question; no keys were
 * sent…") are evidence for whoever debugs the pane, not instructions for whoever is holding a phone.
 * They travel as the refusal's `detail`; the sentence below is what the screen leads with, and it names
 * the two ways the person can still answer.
 */
export const ANSWER_NOT_DELIVERED =
  "Couldn't answer automatically. Answer it in the Console tab, or type your choice in chat.";

/**
 * For a form whose selected row could not be read exactly once: nothing was typed (no key, no paste, not even a recovery
 * Escape), the question is still pending, and the terminal is the way on. A sentence, because a bare code tells a person
 * nothing they can do.
 */
export const FORM_UNREADABLE =
  "Couldn't read this question's form safely, so nothing was sent. Answer it at the terminal (the Console tab).";

/**
 * For words typed on the question's own row that could not be sent: they were typed, they still stand there, and Escape was
 * not pressed (it would leave them in the program's input line, where every later message waits behind them).
 */
export function wordsLeftOnForm(how: 'enter' | 'submit' | 'form' | 'differs' | 'maybe-sent'): string {
  // An Enter followed the words: they may well have been sent, so "not sent" and "press Enter" would both be wrong advice.
  if (how === 'maybe-sent') return 'Your answer may have been sent. Look in the Console tab before you answer again.';
  // Other words on the row are not the person's: Enter there would send what they did not write, so it is never offered.
  if (how === 'differs')
    return 'The question shows other words than yours, so nothing was sent. Open the Console tab, look at them and correct them before you send.';
  const typed = 'Your answer is typed in the question, but not sent.';
  if (how === 'form') return `${typed} Open the Console tab and finish the form there.`;
  return `${typed} Open the Console tab, check it, and ${how === 'submit' ? 'go to Submit and ' : ''}press Enter to send it, or change it there.`;
}

/** For a form whose boxes beside the words that stand there are not as the answer needs: nothing was pressed. */
export const BOXES_BESIDE_WORDS =
  'The boxes on the question are not as this answer needs beside the words that stand there, so nothing was sent. Open the Console tab, leave only the words ticked, then answer again.';

/** For a paste the ferret refused for a moment (its pane was not at a prompt): nothing stands on the form and the same answer can go again. */
export const NOTHING_TYPED_SEND_AGAIN = 'Nothing was typed and the question is still open. Send your answer again.';

/** For words too long for the terminal window of the ferret: they were not typed, and they stay where the person wrote them. */
export const wordsTooLong = (letters: number): string =>
  letters < 20
    ? 'Your answer is too long for this ferret’s small window, so nothing was typed. Type it in the Console tab.'
    : `Your answer is too long for this ferret’s small window, so nothing was typed. Shorten it to about ${letters} letters, or type it in the Console tab.`;

/** For other words standing on the question's own row, which this answer was not typed behind. */
export const OTHER_WORDS_STAND =
  'The question already holds other words, so this answer was not typed. Open the Console tab to send or change them.';

/** For an earlier attempt that may have reached the form: answering again could answer something else. */
export const ANSWER_MAY_HAVE_LANDED =
  'An earlier answer may already have reached this question. Check the Console tab before answering again.';

/** For a request from an app built before answers carried their own id. */
export const RELOAD_THE_APP = 'This app is out of date for this question. Reload the app, then answer again.';

/**
 * Whether a request id has the shape the app minted before #771: `question:<daemon>:<session>:<tool>`,
 * one id per QUESTION. The current app adds a digest of the answer as a fifth part, so one id is one
 * answer. A stale app that re-sends a changed answer under its old id is refused as a reused id — and
 * the remedy for that is a reload, not anything about the answer.
 */
export function isQuestionScopedRequestId(requestId: string): boolean {
  return /^question:[^:]+:[^:]+:[^:]+$/u.test(requestId);
}

/**
 * For a multi-question form a drive stopped part-way through, before submitting it: nothing has reached
 * the agent, and the form is still open on the pane with what was answered so far. The person can send
 * the same answer again to resume it, or finish it in the Console.
 */
export function answerPaused(progress: { readonly stoppedAt: number; readonly answered: readonly boolean[] }): string {
  const total = progress.answered.length;
  const done = progress.answered.filter(Boolean).length;
  return `Stopped at question ${progress.stoppedAt + 1} of ${total} (${done} of ${total} answered). Nothing was sent yet and the form is still open: resume to answer the rest, or finish it in the Console tab.`;
}

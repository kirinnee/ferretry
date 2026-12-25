/**
 * Whether a refused move will be refused again whatever is waited for or done: the conversation itself cannot be copied to the other
 * login (too large, or its helper folder holds a link or an odd file, or it cannot be found or its account cannot be read), so
 * "switch it now" and "try the move again" would only meet the same sentence. The harness words these as "start a new conversation
 * on this login instead" or "too large to copy"; a refusal that passes with time (a helper that still runs, a file that changed while
 * it was read, a busy pane) says neither.
 */
export const refusesAgain = (reason: string): boolean =>
  /start a new conversation on this login|too large to copy/iu.test(reason);

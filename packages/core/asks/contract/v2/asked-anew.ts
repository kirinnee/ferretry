/**
 * WHICH QUESTIONS OF THE PROGRAM'S A FERRET CAN BRING BEFORE THE OWNER AGAIN, in one list that the daemon and the page both read. Words of the owner put a
 * question with its ferret, off every list of theirs, so only one that this ferret can bring back may go: it can write on none of them. On every other
 * question the words reach the ferret in its chat and the question stays the owner's, which is also what a new kind of question gets until it stands here.
 *
 * A raiser on this list calls `askedAgain` where its ferret's command finds the question open (`asked-anew.test.ts` reads that in its files). The Board's is a
 * yes to a plan: its ferret shows it again on an item that names the task, or writes the next version.
 */
export const ASKED_ANEW: ReadonlyMap<string, { readonly key?: string; readonly by: 'command' | 'item' }> = new Map([
  ['git-accounts', { by: 'command' }],
  ['create', { by: 'command' }],
  ['tools', { by: 'command' }],
  ['worker-access', { by: 'command' }],
  // A held change of a setting is the kernel's too, and no command asks for that again.
  ['kernel', { key: 'bypass:', by: 'command' }],
  ['board', { by: 'item' }],
]);

/** Whether the ferret of this question of the program's can bring it before the owner again. */
export const canAskAnew = (question: {
  readonly raiser?: string | null | undefined;
  readonly raiseKey?: string | null | undefined;
}): boolean => {
  const way = ASKED_ANEW.get(question.raiser ?? '');
  return way !== undefined && (way.key === undefined || question.raiseKey?.startsWith(way.key) === true);
};

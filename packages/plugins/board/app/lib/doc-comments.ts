/** THE COMMENTS OF A DESIGN, PURE: which page they stand on, what waits to be sent, and how each stands in words. */
import type { DesignComment, DesignUnsent } from '../../contract/index.ts';

/** How many of the owner's words wait: "Send 3 comments". */
export const waitingToGo = (comments: readonly DesignComment[]): number =>
  comments.filter(comment => comment.says.some(say => !say.sent)).length;

/** The comments of one page in the order of their numbers, the settled ones last. */
export const commentsOn = (comments: readonly DesignComment[], page: string): readonly DesignComment[] =>
  comments
    .filter(comment => comment.page === page)
    .toSorted(
      (one, other) => Number(one.state === 'settled') - Number(other.state === 'settled') || one.number - other.number,
    );

/** Where a comment stands now, in the reader's words. */
export const commentWords = (comment: DesignComment): string => {
  const last = comment.says.at(-1);
  if (last?.sent === false) return 'Not sent yet';
  if (comment.state === 'settled') return 'Done';
  if (comment.state !== 'answered') return 'Sent';
  return last?.version !== undefined && last.version > comment.version
    ? `Changed in version ${last.version}`
    : 'Answered';
};

/** The owner's words that wait unsent on this comment, as they are shown. */
export const unsentOf = (comment: DesignComment): DesignUnsent | null => {
  const last = comment.says.at(-1);
  return last?.sent === false ? { words: last.words, at: last.at } : null;
};

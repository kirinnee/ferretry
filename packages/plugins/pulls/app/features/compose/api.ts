import { type PendingComment, POST_CODES, type ReviewEvent } from '../../../contract/index.ts';

/** What a post is, in the words of the wire (the request id and the second tap are added by the hook). */
export type PostPayload =
  | { readonly kind: 'comment' }
  /** A comment on an issue. */
  | { readonly kind: 'issue' }
  | { readonly kind: 'reply'; readonly threadId: string }
  | {
      readonly kind: 'line';
      readonly commitId: string;
      readonly path: string;
      readonly side: 'left' | 'right';
      readonly line: number;
      readonly startLine?: number;
    }
  /** A review: the verdict, the commit it is about and the line comments held for it. */
  | {
      readonly kind: 'review';
      readonly event: ReviewEvent;
      readonly commitId: string;
      readonly comments: readonly PendingComment[];
    };

/** How a thrown call reads: the daemon's code and sentence as they are, and whether the call died on the carrier. */
export interface Failure {
  readonly code: string | undefined;
  readonly message: string;
  /** The call died on the carrier: it may have reached the daemon. */
  readonly carrier: boolean;
}

export function failureOf(cause: unknown): Failure {
  const thing = cause as { code?: unknown; message?: unknown; carrier?: unknown } | null;
  return {
    code: typeof thing?.code === 'string' ? thing.code : undefined,
    message:
      typeof thing?.message === 'string' && thing.message !== '' ? thing.message : 'The comment could not be posted.',
    carrier: thing?.carrier === true,
  };
}

/**
 * The daemon kept a receipt for this request id and says it cannot answer yet: `in_flight` (the first post is still running) or
 * `outcome_unknown` (it may have posted, and the daemon restarted before it could say). Either way the answer is the thread,
 * read again — `check()` — never a second post under a new id.
 */
export const isReceiptUnsure = (failure: Failure): boolean =>
  failure.code === 'in_flight' || failure.code === 'outcome_unknown';

export const isSecretStop = (failure: Failure): boolean => failure.code === POST_CODES.secretShaped;

/** The daemon says the project posts as another account than the one on the button. Nothing was sent. */
export const isAccountChanged = (failure: Failure): boolean => failure.code === POST_CODES.accountChanged;

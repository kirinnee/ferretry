import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type ExpectedAccount,
  type FerretChoicesAnswer,
  FerretChoicesAnswerSchema,
  type PendingComment,
  POST_CODES,
  type PostAnswer,
  PostAnswerSchema,
  type PosterAnswer,
  PosterAnswerSchema,
  type ReviewEvent,
} from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';

export type PullsClient = Pick<PluginClient, 'call'>;

export interface PullAddress {
  readonly project: string;
  readonly owner: string;
  readonly name: string;
  readonly number: number;
}

/** What a post is, in the words of the wire (the request id and the second tap are added by the hook). */
export type PostPayload =
  | { readonly kind: 'comment' }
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

const ROUTES = {
  comment: 'POST /v1/pulls/:project/:repo/:number/comment',
  reply: 'POST /v1/pulls/:project/:repo/:number/reply',
  line: 'POST /v1/pulls/:project/:repo/:number/line-comment',
  review: 'POST /v1/pulls/:project/:repo/:number/review',
} as const;
const RESOLVE_ROUTE = 'POST /v1/pulls/:project/:repo/:number/resolve';
const FERRETS_ROUTE = 'GET /v1/pulls/:project/:repo/:number/ferrets';
const POSTER_ROUTE = 'GET /v1/pulls/:project/:repo/:number/poster';

const paramsOf = (address: PullAddress) => ({
  project: address.project,
  repo: repoSegment(address),
  number: String(address.number),
});

/** Which account a post goes out as. */
export async function readPoster(client: PullsClient, address: PullAddress): Promise<PosterAnswer> {
  return PosterAnswerSchema.parse(await client.call(POSTER_ROUTE, { params: paramsOf(address) }));
}

/** Sends ONE post. Never called twice for one tap: the hook holds the request id and the in-flight flag. */
export async function sendPost(
  client: PullsClient,
  address: PullAddress,
  payload: PostPayload,
  request: {
    readonly requestId: string;
    readonly body: string;
    /** The account the person was shown: the daemon refuses the post when the project posts as another by then. */
    readonly account: ExpectedAccount;
    readonly postAnyway?: true;
  },
): Promise<PostAnswer> {
  const { kind, ...rest } = payload;
  const { requestId, ...fields } = request;
  return PostAnswerSchema.parse(
    await client.call(ROUTES[kind], {
      params: paramsOf(address),
      body: { ...fields, ...rest },
      // The one id of this tap, and its only home: the daemon posts once per id, however often the call is sent.
      headers: { 'x-fy-request-id': requestId },
    }),
  );
}

/** Which ferrets a quote can go to, and the one working on this pull request's branch (when there is exactly one). */
export async function readFerretChoices(client: PullsClient, address: PullAddress): Promise<FerretChoicesAnswer> {
  return FerretChoicesAnswerSchema.parse(await client.call(FERRETS_ROUTE, { params: paramsOf(address) }));
}

/** Marks one thread resolved, or opens it again. The daemon posts once per request id. */
export async function sendResolve(
  client: PullsClient,
  address: PullAddress,
  request: {
    readonly requestId: string;
    readonly threadId: string;
    readonly resolved: boolean;
    readonly account: ExpectedAccount;
  },
): Promise<PostAnswer> {
  const { requestId, ...fields } = request;
  return PostAnswerSchema.parse(
    await client.call(RESOLVE_ROUTE, {
      params: paramsOf(address),
      body: fields,
      headers: { 'x-fy-request-id': requestId },
    }),
  );
}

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

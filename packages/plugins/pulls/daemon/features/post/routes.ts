import { type AuditActor, type AuditDraft, auditKind } from '@ferretry/core-gate/contract';
import {
  type CallContext,
  decodeParameter,
  headerValue,
  jsonResponse,
  type Log,
  NoEffectError,
  parseBody,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { rawTextMayHold } from '@ferretry/std/credential-words';
import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { z } from 'zod';
import {
  POST_CODES,
  PostCommentRequestSchema,
  PostedAnswerSchema,
  PostLineRequestSchema,
  PostReplyRequestSchema,
  PosterAnswerSchema,
  PostUnknownAnswerSchema,
  type PokeRequest,
  PULLS_AUDIT,
  PULLS_CODES,
  OWN_PULL_SENTENCE,
  REVIEW_CODES,
  ResolveThreadRequestSchema,
  SECRET_SHAPED_SENTENCE,
  SubmitReviewRequestSchema,
} from '../../../contract/index.ts';
import { parseRepoSegment } from '../../../contract/repo-segment.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { resolveTarget } from '../files/target.ts';
import { type PostJob, type PostRefusal, type Posted, type Settled, sendPost } from './send.ts';

/** What a kind of post says besides its common shape: the words a secret check reads, and what must hold first. */
interface PostKind<R> {
  /** Every text of the request that goes to GitHub (the second tap is asked for when any looks like a secret). */
  readonly textOf: (request: R) => string;
  /** A refusal made before anything is recorded or sent, or `undefined` to go on. */
  readonly check?: (
    request: R,
    target: { readonly project: string; readonly account: string; readonly login: string },
    repo: { readonly owner: string; readonly name: string },
    number: number,
  ) => Promise<{ readonly reason: string; readonly error: NoEffectError } | undefined>;
}

/** A body is at most 65,536 characters; JSON can spend up to six bytes on one of them (`\u0000`). */
const BODY_LIMIT = { maxBytes: 512 * 1024 } as const;

export interface PostServices {
  readonly github: Pick<GithubClient, 'write' | 'graphql' | 'get'>;
  readonly projects: Pick<ProjectsApi, 'find'>;
  readonly accounts: Pick<GitAccountsApi, 'list'>;
  /** Gate's audit door, or nothing when Gate is not there: then no post is made, because none could be recorded. */
  readonly record: () => ((draft: AuditDraft) => Promise<void>) | undefined;
  /** Where a failed audit write is said, after the post it belongs to has gone out. */
  readonly log: Pick<Log, 'error'>;
  /** The edge (P10): the repository was just acted on, so look at it now. Fire and forget; it never throws. */
  readonly poke: (request: PokeRequest) => void;
}

/** The three comment kinds: one `body`, and nothing else to check. */
const bodyOnly = { textOf: (request: { readonly body: string }) => request.body };

/** An outcome line is written again this many times before it is given up on (and said, loudly, in the log). */
const OUTCOME_TRIES = 3;

const param = (call: CallContext, name: string): string => decodeParameter(call.params.get(name) ?? '') ?? '';

/** Who the log says posted: from the credential admission derived, never from the request. */
export function actorOf(call: CallContext): AuditActor {
  const credential = (call as { credential?: { tokenClass: string; principal?: { holder: string } } }).credential;
  if (credential === undefined) return { kind: 'anonymous' };
  if (credential.tokenClass === 'device' && credential.principal !== undefined)
    return { kind: 'device', deviceId: credential.principal.holder };
  return credential.tokenClass === 'warden' ? { kind: 'warden' } : { kind: 'host' };
}

export async function addressOf(services: Pick<PostServices, 'projects' | 'accounts'>, call: CallContext) {
  const named = parseRepoSegment(param(call, 'repo'));
  const repo = named === undefined ? undefined : ({ provider: 'github', ...named } as const);
  const number = Number(param(call, 'number'));
  if (repo === undefined || !Number.isSafeInteger(number) || number < 1 || number > 2_147_483_647)
    throw new NoEffectError(400, 'that is not a repository and pull request number', PULLS_CODES.refused);
  const target = await resolveTarget(services, param(call, 'project'), repo);
  if (!target.ok) throw new NoEffectError(target.status, target.message, target.code);
  return { target, repo, number } as const;
}

/**
 * The post routes. Each posts ONE comment to GitHub as the person's connected account, and nothing else:
 * - person only (`caller: 'person'`): a ferret is refused `owner_only` by Gate before any of this runs (ferrets post
 *   through their own `gh`, which is audited);
 * - exactly once per request id (the kernel's receipt: the routes are `idempotent`), and never retried: a call that may
 *   have reached GitHub answers `202 unknown`, and a repeat of it is that same answer;
 * - a body of at most 65,536 characters, refused before any request; a secret-shaped body needs a second tap;
 * - audited with names and ids only (never the body): the project, the repository, the number, the kind, the comment id.
 */
export function postRoutes(services: PostServices) {
  const post =
    <
      S extends z.ZodType<{
        postAnyway?: boolean | undefined;
        account: { id: string; login: string };
      }>,
    >(
      kind: PostJob['kind'],
      schema: S,
      how: PostKind<z.output<S>>,
    ): RouteHandler =>
    async call => {
      const request = (await parseBody(call.request, schema, BODY_LIMIT)) as z.output<S>;
      const { target, repo, number } = await addressOf(services, call);
      const record = services.record();
      // The id is the kernel's receipt key and has no other home: the audit line names it from the header (the route is
      // `idempotent`, so the kernel has refused a call without one before this runs).
      const requestId = headerValue(call.request, 'x-fy-request-id')?.trim() ?? '';
      const detailOf = (extra: Record<string, string | number | boolean>) => ({
        repo: `${repo.owner}/${repo.name}`,
        number,
        kind,
        requestId,
        account: target.account,
        ...extra,
      });
      // No post is made that could not be written down.
      if (record === undefined)
        throw new NoEffectError(503, 'this daemon cannot record a post yet, so it makes none', POST_CODES.notRecorded);
      /** The line a post leaves once it is decided. A failed write is retried and then SAID: it is never silent. */
      const audit = async (
        outcome: 'succeeded' | 'refused' | 'failed',
        detail: Record<string, string | number | boolean>,
      ): Promise<void> => {
        for (let attempt = 1; attempt <= OUTCOME_TRIES; attempt += 1) {
          try {
            await record({
              event: auditKind(PULLS_AUDIT.commentPosted),
              actor: actorOf(call),
              subject: target.project,
              outcome,
              detail: detailOf(detail),
            });
            return;
          } catch {
            // tried again below
          }
        }
        services.log.error('a post went out (or was refused) and its audit line could not be written', {
          kind,
          outcome,
          requestId,
          project: target.project,
        });
      };

      // The account the person was shown is the one this post goes out as, or it does not go out.
      if (request.account.id !== target.account || request.account.login !== target.login) {
        await audit('refused', { reason: 'account-changed' });
        throw new NoEffectError(
          409,
          `the account for this project changed to @${target.login}; check and post again`,
          POST_CODES.accountChanged,
        );
      }

      const stopped = await how.check?.(request, target, repo, number);
      if (stopped !== undefined) {
        await audit('refused', { reason: stopped.reason });
        throw stopped.error;
      }

      if (request.postAnyway !== true && rawTextMayHold(how.textOf(request))) {
        await audit('refused', { reason: 'secret-shaped' });
        throw new NoEffectError(409, SECRET_SHAPED_SENTENCE, POST_CODES.secretShaped);
      }

      const job = { kind, request } as PostJob;
      // The intent is on the log BEFORE anything is sent; if it cannot be written nothing is sent (fail closed).
      try {
        await record({
          event: auditKind(PULLS_AUDIT.commentIntent),
          actor: actorOf(call),
          subject: target.project,
          outcome: 'succeeded',
          detail: detailOf({}),
        });
      } catch {
        throw new NoEffectError(
          503,
          'this daemon could not record that post, so it was not made',
          POST_CODES.notRecorded,
        );
      }
      // A throw nobody can classify is read as "unknown", never as "did not post".
      const settled: Settled<Posted, PostRefusal> = await sendPost(
        services.github,
        { account: target.account, repo, number },
        job,
      ).catch(() => ({ kind: 'unknown' }) as const);
      // A post that went out, or may have, changes what GitHub shows: bring the next look at the repository forward.
      // A review and a thread resolved are the same edge as a comment, so they poke here too (one place, every kind).
      if (settled.kind !== 'refused')
        services.poke({
          project: target.project,
          owner: repo.owner,
          repo: repo.name,
          reason: kind === 'review' || kind === 'resolve' ? 'review' : 'comment',
        });
      if (settled.kind === 'done') {
        await audit('succeeded', { commentId: settled.value.id });
        // `replayed` is the kernel's to say: a repeat is answered from its receipt, with `x-fy-replayed`.
        return jsonResponse(
          PostedAnswerSchema.parse({
            kind: 'posted',
            id: settled.value.id,
            ...(settled.value.url === undefined ? {} : { url: settled.value.url }),
            replayed: false,
          }),
          201,
        );
      }
      if (settled.kind === 'unknown') {
        await audit('failed', { unknown: true });
        return jsonResponse(PostUnknownAnswerSchema.parse({ kind: 'unknown' }), 202);
      }
      // A refusal that certainly sent nothing keeps no receipt: the person can fix the text or the account and try again.
      await audit('refused', { reason: settled.refusal.code });
      throw new NoEffectError(
        settled.refusal.status,
        settled.refusal.message,
        settled.refusal.code,
        undefined,
        settled.refusal.pausedUntilMs === undefined ? undefined : { pausedUntilMs: settled.refusal.pausedUntilMs },
      );
    };

  return {
    'POST /v1/pulls/:project/:repo/:number/comment': post('comment', PostCommentRequestSchema, bodyOnly),
    'POST /v1/pulls/:project/:repo/:number/reply': post('reply', PostReplyRequestSchema, bodyOnly),
    'POST /v1/pulls/:project/:repo/:number/line-comment': post('line', PostLineRequestSchema, bodyOnly),
    // P5: a review with its saved-up line comments; GitHub refuses an author's own approval, and so do we, in words.
    'POST /v1/pulls/:project/:repo/:number/review': post('review', SubmitReviewRequestSchema, {
      textOf: request => [request.body, ...request.comments.map(comment => comment.body)].join('\n'),
      check: async (request, target, repo, number) => {
        if (request.event === 'COMMENT') return undefined;
        const pull = await services.github.get({
          project: target.project,
          account: target.account as never,
          path: `/repos/${repo.owner}/${repo.name}/pulls/${String(number)}`,
        });
        const author = pull.ok ? (pull.value.body as { user?: { login?: unknown } } | null)?.user?.login : undefined;
        // A pull request that cannot be read is left to GitHub to answer: it refuses a self-review itself.
        return typeof author === 'string' && author.toLowerCase() === target.login.toLowerCase()
          ? {
              reason: 'own-pull',
              error: new NoEffectError(409, OWN_PULL_SENTENCE, REVIEW_CODES.ownPull),
            }
          : undefined;
      },
    }),
    // P5: a thread marked resolved, or opened again.
    'POST /v1/pulls/:project/:repo/:number/resolve': post('resolve', ResolveThreadRequestSchema, {
      textOf: () => '',
    }),
    /** Which account a post goes out as: its GitHub login, so the button can say "Post as @login" before it is tapped. */
    'GET /v1/pulls/:project/:repo/:number/poster': (async call => {
      const { target } = await addressOf(services, call);
      const account = (await services.accounts.list()).find(candidate => candidate.id === target.account);
      if (account === undefined)
        throw new NoEffectError(409, 'the GitHub account linked to this project was removed', PULLS_CODES.noAccount);
      return jsonResponse(PosterAnswerSchema.parse({ id: account.id, login: account.login }));
    }) satisfies RouteHandler,
  } satisfies Record<string, RouteHandler>;
}

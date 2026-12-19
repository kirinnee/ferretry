import { type AuditDraft, auditKind } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  headerValue,
  jsonResponse,
  type Log,
  NoEffectError,
  parseBody,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { GitAccountId, GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import {
  EnqueueRequestSchema,
  MERGE_CODES,
  MergeRequestSchema,
  MergedAnswerSchema,
  MergeStateSchema,
  MergeUnknownAnswerSchema,
  POST_CODES,
  PULLS_CODES,
  type PokeRequest,
  PULLS_AUDIT,
  QueuedAnswerSchema,
  type RepoRef,
} from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { actorOf, addressOf } from '../post/index.ts';
import type { PostRefusal, Settled } from '../post/send.ts';
import { sendEnqueue, type Queued } from './enqueue.ts';
import { type Merged, sendMerge } from './send.ts';
import { type MergeGateReader, readMergeOrder } from './order.ts';
import { readMergeState } from './state.ts';

const BODY_LIMIT = { maxBytes: 4 * 1024 } as const;
const OUTCOME_TRIES = 3;

type Detail = Record<string, string | number | boolean>;

export interface MergeServices {
  readonly projects: Pick<ProjectsApi, 'find'>;
  readonly accounts: Pick<GitAccountsApi, 'list' | 'mergePull' | 'enqueuePull'>;
  /** Reads a pull request's merge queue and review decision (GraphQL, never cached). */
  readonly github: Pick<GithubClient, 'graphql'>;
  readonly nowIso: () => string;
  /** Gate's audit door, or nothing when Gate is not there: then no merge is made, because none could be recorded. */
  readonly record: () => ((draft: AuditDraft) => Promise<void>) | undefined;
  readonly log: Pick<Log, 'error'>;
  /** The edge (P10): a merge went out (or may have), so look at the repository now. Fire and forget; it never throws. */
  readonly poke: (request: PokeRequest) => void;
  /** Board's merge gate, for the project's repo order; nothing when Board is not there. */
  readonly board: () => MergeGateReader | undefined;
}

/** What differs between the two writes this file makes; everything else (the guards and the audit) is shared. */
interface Job<Done> {
  readonly request: {
    readonly sha: string;
    readonly account: { readonly id: string; readonly login: string };
    /** The person chose to go on although the project's repo order holds this pull request back. */
    readonly anyway?: boolean | undefined;
  };
  /** What the audit lines say besides the common ids. */
  readonly detail: Detail;
  readonly send: (
    target: { readonly account: GitAccountId },
    repo: Pick<RepoRef, 'owner' | 'name'>,
    number: number,
  ) => Promise<Settled<Done, PostRefusal>>;
  /** The answer GitHub's yes becomes, and what the outcome line adds. */
  readonly done: (value: Done) => { readonly answer: unknown; readonly audit: Detail };
}

/**
 * One guarded write to GitHub as the person's connected account (a merge, or joining the merge queue):
 * - the account the person was shown must still be the one the project uses;
 * - audited with ids only, BEFORE it is sent and again with the outcome; nothing is sent that could not be recorded;
 * - never retried: a call that may have reached GitHub answers `202 unknown`.
 */
async function guarded<Done>(services: MergeServices, call: CallContext, job: Job<Done>) {
  const { target, repo, number } = await addressOf(services, call);
  const record = services.record();
  const requestId = headerValue(call.request, 'x-fy-request-id')?.trim() ?? '';
  // Set when the person went on although an earlier repo's PR was still open: every line after it says so.
  let overrode = false;
  const detailOf = (extra: Detail) => ({
    repo: `${repo.owner}/${repo.name}`,
    number,
    ...job.detail,
    ...(overrode ? { repoOrder: 'overridden' } : {}),
    requestId,
    account: target.account,
    ...extra,
  });
  if (record === undefined)
    throw new NoEffectError(503, 'this daemon cannot record a merge yet, so it makes none', POST_CODES.notRecorded);
  const audit = async (outcome: 'succeeded' | 'refused' | 'failed', extra: Detail) => {
    for (let attempt = 1; attempt <= OUTCOME_TRIES; attempt += 1) {
      try {
        await record({
          event: auditKind(PULLS_AUDIT.merged),
          actor: actorOf(call),
          subject: target.project,
          outcome,
          detail: detailOf(extra),
        });
        return;
      } catch {
        // tried again below
      }
    }
    services.log.error('a merge went out (or was refused) and its audit line could not be written', {
      outcome,
      requestId,
      project: target.project,
    });
  };
  if (job.request.account.id !== target.account || job.request.account.login !== target.login) {
    await audit('refused', { reason: 'account-changed' });
    throw new NoEffectError(
      409,
      `the account for this project changed to @${target.login}; check and merge again`,
      POST_CODES.accountChanged,
    );
  }
  // The project's repo order (#3576): a PR of a later repo waits while an earlier repo's PR of the same card is open. The person
  // may go on anyway (they are the authority); a board that cannot be read does not stop them, since they could say so anyway.
  const order = await readMergeOrder(services.board(), repo, number).catch(() => undefined);
  if (order !== undefined) {
    if (job.request.anyway !== true) {
      await audit('refused', { reason: 'repo-order', waitsOn: order.waitsOn.join(', ') });
      throw new NoEffectError(409, order.words, MERGE_CODES.repoOrder);
    }
    overrode = true;
  }
  try {
    await record({
      event: auditKind(PULLS_AUDIT.mergeIntent),
      actor: actorOf(call),
      subject: target.project,
      outcome: 'succeeded',
      detail: detailOf({}),
    });
  } catch {
    throw new NoEffectError(503, 'this daemon could not record that merge, so it was not made', POST_CODES.notRecorded);
  }
  const settled: Settled<Done, PostRefusal> = await job.send(target, repo, number).catch((error: unknown) => {
    // An error the seam raised BEFORE anything left (no token, a refused shape) certainly merged nothing; any other
    // (a dropped connection, a timeout) may have, so it is read as "unknown", never "did not merge".
    if (error instanceof ApiError && (error.status === 403 || error.status === 404 || error.status === 409))
      return {
        kind: 'refused',
        refusal: {
          status: 409,
          code: MERGE_CODES.notMergeable,
          message: 'Ferretry could not send that merge. Check the account and try again.',
        },
      } satisfies Settled<Done, PostRefusal>;
    return { kind: 'unknown' } satisfies Settled<Done, PostRefusal>;
  });
  // A write that went out, or may have, changes what GitHub shows: bring the next look at the repository forward.
  if (settled.kind !== 'refused')
    services.poke({ project: target.project, owner: repo.owner, repo: repo.name, reason: 'pr_merged' });
  if (settled.kind === 'done') {
    const { answer, audit: extra } = job.done(settled.value);
    await audit('succeeded', extra);
    return jsonResponse(answer, 200);
  }
  if (settled.kind === 'unknown') {
    await audit('failed', { unknown: true });
    return jsonResponse(MergeUnknownAnswerSchema.parse({ kind: 'unknown' }), 202);
  }
  await audit('refused', { reason: settled.refusal.code });
  throw new NoEffectError(settled.refusal.status, settled.refusal.message, settled.refusal.code);
}

/**
 * The person's merge routes (owner, Q4):
 * - `POST /v1/pulls/:project/:repo/:number/merge` merges ONE pull request on GitHub as the person's connected account;
 * - `POST …/enqueue` joins the branch's merge queue instead (github.mdx: where a repository has a queue, Merge means
 *   "join the queue"); GitHub's queue merges it after its own checks;
 * - `GET …/merge-state` says which of the two the page offers, where a queued pull request stands, and whether a review
 *   this account cannot give is missing ("needs another reviewer").
 * Both writes are:
 * - person only (a ferret is refused `owner_only` by Gate before this runs; ferrets merge through their own `gh`, which asks
 *   for consent) and behind the passkey step-up of `secrets.configure`;
 * - exactly once per request id (the kernel's receipt), never retried: a call that may have reached GitHub answers `202
 *   unknown`, and a repeat of it is that same answer;
 * - pinned to the head commit the person saw: GitHub refuses a merge of anything else;
 * - audited with ids only, BEFORE it is sent and again with the outcome; nothing is sent that could not be recorded.
 * Nothing counts as merged until GitHub says so: the page shows sending, then GitHub's answer.
 */
export function mergeRoutes(services: MergeServices) {
  return {
    'POST /v1/pulls/:project/:repo/:number/merge': (async call => {
      const request = await parseBody(call.request, MergeRequestSchema, BODY_LIMIT);
      return await guarded<Merged>(services, call, {
        request,
        detail: { method: request.method, sha: request.sha.slice(0, 12) },
        send: async (target, repo, number) =>
          await sendMerge(
            services.accounts,
            { account: target.account, owner: repo.owner, name: repo.name, number },
            request,
          ),
        done: value => ({
          answer: MergedAnswerSchema.parse({
            kind: 'merged',
            ...(value.sha === undefined ? {} : { sha: value.sha }),
            replayed: false,
          }),
          audit: (value.sha === undefined ? {} : { mergeCommit: value.sha.slice(0, 12) }) as Detail,
        }),
      });
    }) satisfies RouteHandler,

    'POST /v1/pulls/:project/:repo/:number/enqueue': (async call => {
      const request = await parseBody(call.request, EnqueueRequestSchema, BODY_LIMIT);
      return await guarded<Queued>(services, call, {
        request,
        detail: { queue: true, sha: request.sha.slice(0, 12) },
        send: async (target, repo, number): Promise<Settled<Queued, PostRefusal>> => {
          // Read the pull request first: its node id (the mutation names it), that the branch has a queue, and that the head
          // is still the one the person saw. A read that fails or finds a queue-less branch sends nothing.
          const read = await readMergeState(services.github, target.account, repo, number).catch(() => undefined);
          if (read === undefined)
            return {
              kind: 'refused',
              refusal: {
                status: 502,
                code: PULLS_CODES.github,
                message: 'Ferretry could not read the pull request, so nothing was sent. Try again.',
              },
            };
          if (!read.ok) return { kind: 'refused', refusal: read.error };
          if (read.value.state.queue.entry !== undefined)
            return { kind: 'done', value: { position: read.value.state.queue.entry.position } };
          if (!read.value.state.queue.enabled)
            return {
              kind: 'refused',
              refusal: { status: 409, code: MERGE_CODES.noQueue, message: 'This branch has no merge queue to join.' },
            };
          if (!read.value.headSha.startsWith(request.sha) && !request.sha.startsWith(read.value.headSha))
            return {
              kind: 'refused',
              refusal: {
                status: 409,
                code: MERGE_CODES.staleHead,
                message:
                  'The pull request changed after you opened it. Reload it, check the new commits, and try again.',
              },
            };
          return await sendEnqueue(
            services.accounts,
            { account: target.account, pullRequestId: read.value.id },
            { sha: read.value.headSha },
          );
        },
        done: value => ({
          answer: QueuedAnswerSchema.parse({
            kind: 'queued',
            ...(value.position === undefined ? {} : { position: value.position }),
            replayed: false,
          }),
          audit: (value.position === undefined ? {} : { queuePosition: value.position }) as Detail,
        }),
      });
    }) satisfies RouteHandler,

    'GET /v1/pulls/:project/:repo/:number/merge-state': (async call => {
      const { target, repo, number } = await addressOf(services, call);
      const read = await readMergeState(services.github, target.account, repo, number);
      if (!read.ok) throw new ApiError(read.error.status, read.error.message, read.error.code);
      // What holds it back is shown beside the button (and asked about before merging anyway); an unreadable board shows nothing.
      const order = await readMergeOrder(services.board(), repo, number).catch(() => undefined);
      return jsonResponse(
        MergeStateSchema.parse({
          ...read.value.state,
          ...(order === undefined ? {} : { order: { waitsOn: order.waitsOn, words: order.words } }),
          fetchedAt: services.nowIso(),
        }),
      );
    }) satisfies RouteHandler,
  } satisfies Record<string, RouteHandler>;
}

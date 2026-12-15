import { type AuditDraft, auditKind } from '@ferretry/core-gate/contract';
import {
  ApiError,
  headerValue,
  jsonResponse,
  type Log,
  NoEffectError,
  parseBody,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import {
  MERGE_CODES,
  MergeRequestSchema,
  MergedAnswerSchema,
  MergeUnknownAnswerSchema,
  POST_CODES,
  type PokeRequest,
  PULLS_AUDIT,
} from '../../../contract/index.ts';
import { actorOf, addressOf } from '../post/index.ts';
import { type Merged, sendMerge } from './send.ts';
import type { PostRefusal, Settled } from '../post/send.ts';

const BODY_LIMIT = { maxBytes: 4 * 1024 } as const;
const OUTCOME_TRIES = 3;

export interface MergeServices {
  readonly projects: Pick<ProjectsApi, 'find'>;
  readonly accounts: Pick<GitAccountsApi, 'list' | 'mergePull'>;
  /** Gate's audit door, or nothing when Gate is not there: then no merge is made, because none could be recorded. */
  readonly record: () => ((draft: AuditDraft) => Promise<void>) | undefined;
  readonly log: Pick<Log, 'error'>;
  /** The edge (P10): a merge went out (or may have), so look at the repository now. Fire and forget; it never throws. */
  readonly poke: (request: PokeRequest) => void;
}

/**
 * `POST /v1/pulls/:project/:repo/:number/merge`: merges ONE pull request on GitHub as the person's connected account.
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
      const { target, repo, number } = await addressOf(services, call);
      const record = services.record();
      const requestId = headerValue(call.request, 'x-fy-request-id')?.trim() ?? '';
      const detailOf = (extra: Record<string, string | number | boolean>) => ({
        repo: `${repo.owner}/${repo.name}`,
        number,
        method: request.method,
        sha: request.sha.slice(0, 12),
        requestId,
        account: target.account,
        ...extra,
      });
      if (record === undefined)
        throw new NoEffectError(503, 'this daemon cannot record a merge yet, so it makes none', POST_CODES.notRecorded);
      const audit = async (
        outcome: 'succeeded' | 'refused' | 'failed',
        extra: Record<string, string | number | boolean>,
      ) => {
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
      if (request.account.id !== target.account || request.account.login !== target.login) {
        await audit('refused', { reason: 'account-changed' });
        throw new NoEffectError(
          409,
          `the account for this project changed to @${target.login}; check and merge again`,
          POST_CODES.accountChanged,
        );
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
        throw new NoEffectError(
          503,
          'this daemon could not record that merge, so it was not made',
          POST_CODES.notRecorded,
        );
      }
      const settled: Settled<Merged, PostRefusal> = await sendMerge(
        services.accounts,
        { account: target.account, owner: repo.owner, name: repo.name, number },
        request,
      ).catch((error: unknown): Settled<Merged, PostRefusal> => {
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
          };
        return { kind: 'unknown' };
      });
      // A merge that went out, or may have, changes what GitHub shows: bring the next look at the repository forward.
      if (settled.kind !== 'refused')
        services.poke({ project: target.project, owner: repo.owner, repo: repo.name, reason: 'pr_merged' });
      if (settled.kind === 'done') {
        await audit(
          'succeeded',
          settled.value.sha === undefined ? {} : { mergeCommit: settled.value.sha.slice(0, 12) },
        );
        return jsonResponse(
          MergedAnswerSchema.parse({
            kind: 'merged',
            ...(settled.value.sha === undefined ? {} : { sha: settled.value.sha }),
            replayed: false,
          }),
          200,
        );
      }
      if (settled.kind === 'unknown') {
        await audit('failed', { unknown: true });
        return jsonResponse(MergeUnknownAnswerSchema.parse({ kind: 'unknown' }), 202);
      }
      await audit('refused', { reason: settled.refusal.code });
      throw new NoEffectError(settled.refusal.status, settled.refusal.message, settled.refusal.code);
    }) satisfies RouteHandler,
  } satisfies Record<string, RouteHandler>;
}

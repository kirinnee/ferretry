import { auditKind } from '@ferretry/core-gate/contract';
import {
  decodeParameter,
  headerValue,
  jsonResponse,
  NoEffectError,
  parseBody,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  POST_CODES,
  PULLS_AUDIT,
  PULLS_CODES,
  RerunRequestSchema,
  RerunSentAnswerSchema,
  RerunUnknownAnswerSchema,
} from '../../../contract/index.ts';
import { parseRepoSegment } from '../../../contract/repo-segment.ts';
import { resolveTarget } from '../files/target.ts';
import { actorOf, type PostServices } from '../post/index.ts';
import type { PostRefusal, Settled } from '../post/send.ts';
import { sendRerun } from './send.ts';

const BODY_LIMIT = { maxBytes: 1024 } as const;
const OUTCOME_TRIES = 3;
/** GitHub's run ids are 64-bit; the contract's `CiRun.id` is a safe integer, so a run id beyond that is not one of ours. */
const RUN_ID = /^[1-9][0-9]{0,15}$/u;

type RerunServices = Pick<PostServices, 'github' | 'projects' | 'accounts' | 'record' | 'log' | 'poke'>;

/**
 * `POST /v1/pulls/:project/:repo/runs/:runId/rerun`: re-runs the FAILED jobs of ONE GitHub Actions run, as the repository's
 * own connected account.
 * - person only (a ferret is refused `owner_only` by Gate before this runs; ferrets re-run through their own fenced `gh`);
 * - exactly once per request id (the kernel's receipt), never retried: a call that may have reached GitHub answers `202
 *   unknown`, and a repeat of it is that same answer;
 * - audited with ids only, BEFORE it is sent and again with the outcome; nothing is sent that could not be recorded.
 * Nothing counts as started until GitHub says so: the page shows sending, then GitHub's answer.
 */
export function rerunRoutes(services: RerunServices) {
  return {
    'POST /v1/pulls/:project/:repo/runs/:runId/rerun': (async call => {
      await parseBody(call.request, RerunRequestSchema, BODY_LIMIT);
      const named = parseRepoSegment(decodeParameter(call.params.get('repo') ?? '') ?? '');
      const runText = decodeParameter(call.params.get('runId') ?? '') ?? '';
      if (named === undefined || !RUN_ID.test(runText) || !Number.isSafeInteger(Number(runText)))
        throw new NoEffectError(400, 'that is not a repository and run number', PULLS_CODES.refused);
      const runId = Number(runText);
      const repo = { provider: 'github', ...named } as const;
      const target = await resolveTarget(services, decodeParameter(call.params.get('project') ?? '') ?? '', repo);
      if (!target.ok) throw new NoEffectError(target.status, target.message, target.code);
      const record = services.record();
      const requestId = headerValue(call.request, 'x-fy-request-id')?.trim() ?? '';
      const detailOf = (extra: Record<string, string | number | boolean>) => ({
        repo: `${repo.owner}/${repo.name}`,
        runId,
        requestId,
        account: target.account,
        ...extra,
      });
      if (record === undefined)
        throw new NoEffectError(
          503,
          'this daemon cannot record a re-run yet, so it makes none',
          POST_CODES.notRecorded,
        );
      const audit = async (
        outcome: 'succeeded' | 'refused' | 'failed',
        extra: Record<string, string | number | boolean>,
      ) => {
        for (let attempt = 1; attempt <= OUTCOME_TRIES; attempt += 1) {
          try {
            await record({
              event: auditKind(PULLS_AUDIT.rerun),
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
        services.log.error('a re-run went out (or was refused) and its audit line could not be written', {
          outcome,
          requestId,
          project: target.project,
        });
      };
      // The intent is on the log BEFORE anything is sent; if it cannot be written nothing is sent (fail closed).
      try {
        await record({
          event: auditKind(PULLS_AUDIT.rerunIntent),
          actor: actorOf(call),
          subject: target.project,
          outcome: 'succeeded',
          detail: detailOf({}),
        });
      } catch {
        throw new NoEffectError(
          503,
          'this daemon could not record that re-run, so it was not made',
          POST_CODES.notRecorded,
        );
      }
      // `write` settles every way a call can end (sent, refused, or "may have left"), so there is no throw to classify here.
      const settled: Settled<Record<string, never>, PostRefusal> = await sendRerun(services.github, {
        account: target.account,
        owner: repo.owner,
        name: repo.name,
        runId,
      });
      // A re-run that went out, or may have, changes what GitHub shows: bring the next look at the repository forward.
      if (settled.kind !== 'refused')
        services.poke({ project: target.project, owner: repo.owner, repo: repo.name, reason: 'other' });
      if (settled.kind === 'done') {
        await audit('succeeded', {});
        return jsonResponse(RerunSentAnswerSchema.parse({ kind: 'sent', replayed: false }), 200);
      }
      if (settled.kind === 'unknown') {
        await audit('failed', { unknown: true });
        return jsonResponse(RerunUnknownAnswerSchema.parse({ kind: 'unknown' }), 202);
      }
      // A refusal that certainly sent nothing keeps no receipt: the person can try again.
      await audit('refused', { reason: settled.refusal.code });
      throw new NoEffectError(
        settled.refusal.status,
        settled.refusal.message,
        settled.refusal.code,
        undefined,
        settled.refusal.pausedUntilMs === undefined ? undefined : { pausedUntilMs: settled.refusal.pausedUntilMs },
      );
    }) satisfies RouteHandler,
  } satisfies Record<string, RouteHandler>;
}

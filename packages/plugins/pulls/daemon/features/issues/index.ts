import { type AuditDraft, auditKind } from '@ferretry/core-gate/contract';
import {
  ApiError,
  decodeParameter,
  headerValue,
  jsonResponse,
  type Log,
  NoEffectError,
  parseBody,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import { ProjectIdSchema, type ProjectsApi } from '@ferretry/plugin-projects/contract';
import {
  ISSUE_AUDIT,
  ISSUE_CARD_CODES,
  IssuePageAnswerSchema,
  MAX_ISSUE_REPOS,
  IssuesAnswerSchema,
  MadeCardAnswerSchema,
  MakeCardRequestSchema,
  PULLS_CODES,
  type IssueRepoEntry,
  type PullsCode,
} from '../../../contract/index.ts';
import { parseRepoSegment } from '../../../contract/repo-segment.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { actorOf, addressOf } from '../post/index.ts';
import { reposOf } from '../watch/repos.ts';
import { resolveRepo } from '../detail/resolve.ts';
import { type BoardReader, cardIndex, cardRequest, type HolderFerrets, holderOf } from './card.ts';
import { cardKey, issueUrl } from './map.ts';
import { readIssue, readIssuePage, readIssues, type IssueScope } from './read.ts';

export interface IssuesDeps {
  readonly github: Pick<GithubClient, 'get' | 'getAll'>;
  readonly projects: Pick<ProjectsApi, 'find'>;
  readonly accounts: Pick<GitAccountsApi, 'list'>;
  readonly nowMs: () => number;
  /** Board, or nothing when it is not there: issues are still read, and a card cannot be made. */
  readonly board: () => BoardReader | undefined;
  readonly ferrets: () => HolderFerrets | undefined;
  /** Gate's audit door, or nothing when Gate is not there: then no card is made, because none could be recorded. */
  readonly record: () => ((draft: AuditDraft) => Promise<void>) | undefined;
  readonly log: Pick<Log, 'error'>;
}

const BODY_LIMIT = { maxBytes: 4 * 1024 } as const;
const OUTCOME_TRIES = 3;

const STATUS: Readonly<Record<PullsCode, number>> = {
  [PULLS_CODES.paused]: 429,
  [PULLS_CODES.noAccount]: 409,
  [PULLS_CODES.notFound]: 404,
  [PULLS_CODES.denied]: 403,
  [PULLS_CODES.github]: 502,
  [PULLS_CODES.refused]: 502,
};

const param = (call: Parameters<RouteHandler>[0], name: string): string =>
  decodeParameter(call.params.get(name) ?? '') ?? '';

/**
 * The issue routes (Projects design, step 5):
 * - `GET /v1/pulls/:project/issues`: each GitHub repository's open issues, read as that repository's own account (the same
 *   conditional reads and one budget as every other read; read when asked, never on a timer of its own);
 * - `GET /v1/pulls/:project/:repo/issues/:number`: one issue and its comments, read-only;
 * - `POST /v1/pulls/:project/:repo/issues/:number/task`: a Board card for the issue, person only, exactly once per request
 *   id (the kernel's receipt) and once per issue (the issue's address is the card's link, read back from the board), audited
 *   with ids only. Nothing here writes to GitHub.
 */
export function issuesRoutes(deps: IssuesDeps) {
  /** One card at a time per issue, so two request ids for one issue cannot both find "no card yet". */
  const making = new Map<string, Promise<unknown>>();
  const serial = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const before = making.get(key) ?? Promise.resolve();
    const run = before.then(work, work);
    const tail = run.catch(() => undefined);
    making.set(key, tail);
    try {
      return await run;
    } finally {
      if (making.get(key) === tail) making.delete(key);
    }
  };

  return {
    'GET /v1/pulls/:project/issues': (async call => {
      const stray = call.request.query.keys().next();
      if (stray.done !== true) throw new ApiError(400, `unknown parameter ${stray.value}`, 'unknown_parameter');
      const id = ProjectIdSchema.safeParse(param(call, 'project'));
      if (!id.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
      const project = await deps.projects.find(id.data);
      if (project === undefined) throw new ApiError(404, 'Ferretry has no project with that id', PULLS_CODES.notFound);
      const all = reposOf(project, await deps.accounts.list());
      // More than the answer may hold are not read, and the answer says how many were left out.
      const refs = all.slice(0, MAX_ISSUE_REPOS);
      const notListed = all.length - refs.length;
      const cards = await cardIndex(deps.board(), project.id).catch(() => new Map<string, string>());
      const scopes: IssueScope[] = [];
      const slots: (IssueRepoEntry | undefined)[] = [];
      for (const ref of refs) {
        if (ref.account === undefined) {
          slots.push({ state: 'unread', repo: ref.repo, code: PULLS_CODES.noAccount });
          continue;
        }
        slots.push(undefined);
        scopes.push({ project: project.id, account: ref.account.id, repo: ref.repo });
      }
      const read = [...(await readIssues(deps.github, scopes, cards, deps.nowMs))];
      const repos = slots.map(slot => slot ?? (read.shift() as IssueRepoEntry));
      return jsonResponse(
        IssuesAnswerSchema.parse({ project: project.id, repos, ...(notListed > 0 ? { notListed } : {}) }),
      );
    }) satisfies RouteHandler,

    'GET /v1/pulls/:project/:repo/issues/:number': (async call => {
      const id = ProjectIdSchema.safeParse(param(call, 'project'));
      if (!id.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
      const repo = parseRepoSegment(param(call, 'repo'));
      if (repo === undefined)
        throw new ApiError(400, 'the repository in the path is not owner~name', 'invalid_repository');
      const raw = param(call, 'number');
      const number = /^[1-9][0-9]{0,8}$/u.test(raw) ? Number(raw) : 0;
      if (number === 0) throw new ApiError(400, 'the issue number in the path is not usable', 'invalid_number');
      const resolved = await resolveRepo(deps.projects, id.data, repo);
      if (!resolved.ok) {
        const { kind, message } = resolved.failure;
        throw new ApiError(
          kind === 'account' ? 409 : 404,
          message,
          kind === 'account' ? PULLS_CODES.noAccount : PULLS_CODES.notFound,
        );
      }
      const cards = await cardIndex(deps.board(), resolved.project.id).catch(() => new Map<string, string>());
      const answer = await readIssuePage(
        deps.github,
        { project: resolved.project.id, account: resolved.account, repo: resolved.repo, number },
        cards,
      );
      if (!answer.ok) throw new ApiError(STATUS[answer.error.code], answer.error.message, answer.error.code);
      return jsonResponse(IssuePageAnswerSchema.parse(answer.value));
    }) satisfies RouteHandler,

    'POST /v1/pulls/:project/:repo/issues/:number/task': (async call => {
      await parseBody(call.request, MakeCardRequestSchema, BODY_LIMIT);
      const { target, repo, number } = await addressOf(deps, call);
      const requestId = headerValue(call.request, 'x-fy-request-id')?.trim() ?? '';
      const record = deps.record();
      // No card is made that could not be written down.
      if (record === undefined)
        throw new NoEffectError(
          503,
          'this daemon cannot record a task yet, so it makes none',
          ISSUE_CARD_CODES.notRecorded,
        );
      const board = deps.board();
      if (board === undefined)
        throw new NoEffectError(503, 'this daemon has no board to put a task on', ISSUE_CARD_CODES.noBoard);
      const detailOf = (extra: Record<string, string | number | boolean>) => ({
        repo: `${repo.owner}/${repo.name}`,
        number,
        requestId,
        account: target.account,
        ...extra,
      });
      const audit = async (
        outcome: 'succeeded' | 'refused' | 'failed',
        extra: Record<string, string>,
      ): Promise<void> => {
        for (let attempt = 1; attempt <= OUTCOME_TRIES; attempt += 1) {
          try {
            await record({
              event: auditKind(ISSUE_AUDIT.cardMade),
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
        deps.log.error('a task was made (or refused) and its audit line could not be written', {
          outcome,
          requestId,
          project: target.project,
        });
      };

      const url = issueUrl(repo, number);
      return await serial(`${target.project}:${url}`, async () => {
        const issue = await readIssue(
          deps.github,
          { project: target.project, account: target.account, repo, number },
          new Map(),
        );
        if (!issue.ok) {
          throw new NoEffectError(STATUS[issue.error.code], issue.error.message, issue.error.code);
        }
        // The issue's address is the card's link: an issue that has a card is answered with it, nothing new is made.
        const has = (await cardIndex(board, target.project)).get(cardKey(url));
        if (has !== undefined)
          return jsonResponse(
            MadeCardAnswerSchema.parse({ kind: 'card', id: has, existing: true, replayed: false }),
            200,
          );
        const project = await deps.projects.find(target.project as never);
        if (project === undefined)
          throw new NoEffectError(404, 'Ferretry has no project with that id', PULLS_CODES.notFound);
        const holder = await holderOf(deps.ferrets(), project);
        if (holder === undefined) {
          await audit('refused', { reason: 'no-holder' });
          throw new NoEffectError(
            409,
            'No ferret of this project is running to hold the task. Start one, then make the task.',
            ISSUE_CARD_CODES.noHolder,
          );
        }
        // The intent is on the log BEFORE the card is made; if it cannot be written nothing is made (fail closed).
        try {
          await record({
            event: auditKind(ISSUE_AUDIT.cardMade),
            actor: actorOf(call),
            subject: target.project,
            outcome: 'succeeded',
            detail: detailOf({ phase: 'intent' }),
          });
        } catch {
          throw new NoEffectError(
            503,
            'this daemon could not record that task, so it was not made',
            ISSUE_CARD_CODES.notRecorded,
          );
        }
        const made = await board.create('owner', cardRequest(issue.value, target.project, holder));
        if (!made.ok) {
          await audit('refused', { reason: made.error.code });
          throw new NoEffectError(409, made.error.message, ISSUE_CARD_CODES.noBoard);
        }
        await audit('succeeded', { phase: 'made', card: made.value.id });
        return jsonResponse(
          MadeCardAnswerSchema.parse({
            kind: 'card',
            id: made.value.id,
            existing: false,
            replayed: false,
            holder: holder.name,
          }),
          201,
        );
      });
    }) satisfies RouteHandler,
  };
}

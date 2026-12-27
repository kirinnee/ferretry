/**
 * THE COPY, as the daemon runs it (`git-accounts/contract/copy.ts` owns the shapes; read by route key like the rest of Git accounts'
 * routes). A press sends the SAME ids and the EXACT placement the person was shown; the daemon works it out again and answers 409
 * (`placement_changed`) with the new placement when what was promised changed: nothing was copied then, and the page shows the new
 * promise before it goes on. The jobs live in the daemon's memory; the page asks again for them.
 */
import { z } from 'zod';
import type { ProjectsClient } from '../../lib/client.ts';
import { clockTime } from './pick-model.ts';
import { type Placed, type PlacementTarget, parsePlaced } from './placement-api.ts';
import type { CopyRow } from './copies-model.ts';

const COPY_ROUTE = 'POST /v1/git-accounts/:id/repositories/copy';
const STATE_ROUTE = 'GET /v1/git-accounts/:id/repositories/copy-state/:project';

const JobSchema = z.looseObject({
  id: z.string(),
  repositoryId: z.number().int().positive(),
  project: z.string().optional(),
  /** The account and its login the copy uses (the daemon puts them on every job; absent = not known, never guessed). */
  account: z.string().optional(),
  login: z.string().optional(),
  state: z.enum(['next', 'copying', 'here', 'not-copied', 'cancelled', 'incomplete']),
  path: z.string().optional(),
  words: z.string(),
  progress: z.number().int().min(0).max(100).optional(),
  /** When a used-up GitHub limit opens again: an instant, written for the person in their own zone. */
  until: z.string().optional(),
  /** The repository's own owner and name (both or none, also on ended jobs): a page loaded again has no path yet and draws "owner/name". */
  owner: z.string().optional(),
  name: z.string().optional(),
});
const AnswerSchema = z.looseObject({ project: z.string().optional(), jobs: z.array(JobSchema), words: z.string() });
export type CopyJob = z.infer<typeof JobSchema>;
export type CopyAnswer = z.infer<typeof AnswerSchema>;

/** "It opens again at 3:05 PM." for a job's `until` (an instant), in the person's own zone; nothing when it is not a time. */
const opensAgain = (until: string | undefined): string =>
  until === undefined || Number.isNaN(Date.parse(until)) ? '' : ` It opens again at ${clockTime(Date.parse(until))}.`;

/** What a job means as a row: its state and the daemon's own sentence for anything that went wrong. */
export const rowStateOf = (job: CopyJob): CopyRow['state'] => {
  switch (job.state) {
    case 'next':
      return { kind: 'next' };
    case 'copying':
      return job.progress === undefined ? { kind: 'copying' } : { kind: 'copying', percent: job.progress };
    case 'here':
      return { kind: 'here', folder: job.path ?? '' };
    case 'cancelled':
      return job.words === 'Cancelled.' ? { kind: 'cancelled' } : { kind: 'cancelled', words: job.words };
    case 'incomplete':
      return { kind: 'incomplete', words: job.words };
    default:
      return { kind: 'failed', reason: `${job.words}${opensAgain(job.until)}` };
  }
};

export const pressCopy = async (
  client: ProjectsClient,
  accountId: string,
  target: PlacementTarget,
  ids: readonly number[],
  alsoTicked: number,
  placement: Placed,
): Promise<CopyAnswer> =>
  AnswerSchema.parse(
    await client.call(COPY_ROUTE, {
      params: { id: accountId },
      body: {
        ...(target.project === undefined ? {} : { project: target.project }),
        ...(target.folder === undefined ? {} : { folder: target.folder }),
        ids,
        ...(alsoTicked > 0 ? { alsoTicked } : {}),
        placement,
      },
    }),
  );

export const readCopyState = async (client: ProjectsClient, accountId: string, project: string): Promise<CopyAnswer> =>
  AnswerSchema.parse(await client.call(STATE_ROUTE, { params: { id: accountId, project } }));

/** The new placement a 409 `placement_changed` carries, when this error is one. */
export const changedPlacement = (cause: unknown): Placed | undefined => {
  const error = cause as { status?: unknown; body?: unknown } | null;
  if (error?.status !== 409 || typeof error.body !== 'object' || error.body === null) return undefined;
  const body = error.body as { code?: unknown; placement?: unknown; extra?: { placement?: unknown } };
  if (body.code !== 'placement_changed') return undefined;
  const candidate = body.placement ?? body.extra?.placement;
  return candidate === undefined ? undefined : parsePlaced(candidate);
};

/**
 * Ended jobs are kept for a while, so one repository may have two. The computer lists the running and waiting ones first, then the
 * NEWEST ended one first (git-accounts service read): the FIRST job of each id in the answer is the one that counts.
 */
export const latestPerRepository = (jobs: readonly CopyJob[]): readonly CopyJob[] => {
  const byId = new Map<number, CopyJob>();
  for (const job of jobs) if (!byId.has(job.repositoryId)) byId.set(job.repositoryId, job);
  return [...byId.values()];
};

const CANCEL_ROUTE = 'DELETE /v1/git-accounts/:id/repositories/copy/:job';

/** Cancels one copy (next or copying) with the job's own account; the answer is the job as it stands now. */
export const cancelCopy = async (client: ProjectsClient, accountId: string, jobId: string): Promise<CopyJob> =>
  JobSchema.parse(await client.call(CANCEL_ROUTE, { params: { id: accountId, job: jobId } }));

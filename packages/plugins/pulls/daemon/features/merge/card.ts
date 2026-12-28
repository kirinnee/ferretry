/**
 * WHAT A MERGE CARD SHOWS, AND WHETHER IT MERGES (`contract/merge-card.ts`): one read, asked when a card is drawn and asked again at the press.
 * The page decides nothing. NOTHING IS READ AS A YES THAT GITHUB DID NOT SAY: a state this does not know, a check it could not read and a rule
 * it cannot name all hold the merge, and a right to pass a rule of the repository (an administrator's) is never used.
 */
import { err, ok, type Result } from '@ferretry/std';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import type { MergeConsentSetting } from '@ferretry/plugin-projects/contract';
import { z } from 'zod';
import {
  type CardStand,
  type ChecksRead,
  type MergeCard,
  type MergeMethod,
  PULLS_CODES,
  type RepoRef,
} from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import type { MergeStateRefusal } from './state.ts';

const CARD_QUERY = `query MergeCard($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    viewerPermission
    viewerDefaultMergeMethod
    mergeCommitAllowed
    squashMergeAllowed
    rebaseMergeAllowed
    pullRequest(number: $number) {
      title
      author { login }
      state
      isDraft
      isCrossRepository
      headRepositoryOwner { login }
      headRefName
      headRefOid
      baseRefName
      changedFiles
      additions
      deletions
      mergeable
      mergeStateStatus
      reviewDecision
      isMergeQueueEnabled
      isInMergeQueue
    }
  }
}`;

const Count = z.number().int().nonnegative();
const Pull = z.looseObject({
  title: z.string(),
  author: z.looseObject({ login: z.string().min(1) }).nullish(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  isCrossRepository: z.boolean(),
  headRepositoryOwner: z.looseObject({ login: z.string().min(1) }).nullish(),
  headRefName: z.string(),
  headRefOid: z.string().regex(/^[0-9a-f]{40,64}$/u),
  baseRefName: z.string(),
  changedFiles: Count,
  additions: Count,
  deletions: Count,
  mergeable: z.string(),
  mergeStateStatus: z.string(),
  reviewDecision: z.string().nullish(),
  isMergeQueueEnabled: z.boolean().nullish(),
  isInMergeQueue: z.boolean().nullish(),
});
const Answer = z.looseObject({
  repository: z
    .looseObject({
      viewerPermission: z.string().nullish(),
      viewerDefaultMergeMethod: z.string(),
      mergeCommitAllowed: z.boolean(),
      squashMergeAllowed: z.boolean(),
      rebaseMergeAllowed: z.boolean(),
      pullRequest: Pull.nullish(),
    })
    .nullish(),
});

/** What a deleted account's pull request is called, by GitHub too. */
const NOBODY = 'ghost';
const STATES = { OPEN: 'open', CLOSED: 'closed', MERGED: 'merged' } as const;

export interface CardServices {
  readonly github: Pick<GithubClient, 'graphql'>;
  readonly checksOn: (project: string, repo: RepoRef, sha: string) => Promise<ChecksRead>;
  /** What the project's settings say about ferrets merging. */
  readonly switchOf: (project: string) => Promise<MergeConsentSetting>;
  /** Which pull request goes first, in words, when the project's order holds this one back. */
  readonly heldBack: (repo: RepoRef, number: number) => Promise<string | undefined>;
  /** Whether the rounds passed this head; `undefined`: nobody can say, and nothing is said. */
  readonly reviewed: (repo: RepoRef, number: number, headSha: string) => Promise<boolean | undefined>;
  readonly nowIso: () => string;
}

export interface CardTarget {
  readonly project: string;
  readonly account: GitAccountId;
  readonly login: string;
}

type Facts = z.infer<typeof Pull>;
type Checks = MergeCard['checks'];

/** The way this account merges here by GitHub's own setting; a way the repository has switched off is never shown or sent. */
function methodOf(repository: NonNullable<z.infer<typeof Answer>['repository']>): MergeMethod | undefined {
  const allowed: Readonly<Record<MergeMethod, boolean>> = {
    merge: repository.mergeCommitAllowed,
    squash: repository.squashMergeAllowed,
    rebase: repository.rebaseMergeAllowed,
  };
  const usual = repository.viewerDefaultMergeMethod.toLowerCase();
  if (Object.hasOwn(allowed, usual) && allowed[usual as MergeMethod]) return usual as MergeMethod;
  return (['merge', 'squash', 'rebase'] as const).find(each => allowed[each]);
}

/** Why it does not merge, the first reason that stands; `ready` only when GitHub itself says it can. */
export function standOf(given: {
  readonly pull: Facts;
  readonly checks: Checks | undefined;
  readonly setting: MergeConsentSetting;
  readonly heldBack: boolean;
  readonly method: boolean;
  /** What GitHub says this account may do in the repository, when it says it. */
  readonly permission?: string | null | undefined;
}): CardStand {
  const { pull, checks } = given;
  if (pull.state === 'MERGED') return 'merged';
  if (pull.state === 'CLOSED') return 'closed';
  if (given.setting === 'never') return 'switched-off';
  if (given.permission === 'READ' || given.permission === 'TRIAGE') return 'may-not';
  if (pull.isDraft || pull.mergeStateStatus === 'DRAFT') return 'draft';
  if (pull.mergeable === 'CONFLICTING' || pull.mergeStateStatus === 'DIRTY') return 'conflicts';
  const red = checks !== undefined && checks.failed > 0;
  // UNSTABLE is GitHub's word for "it can be merged, and a check has failed": where one that is required has failed it says BLOCKED.
  const unstable = red && pull.mergeStateStatus === 'UNSTABLE' && pull.mergeable === 'MERGEABLE';
  if (red && !unstable) return 'checks-failed';
  if (checks !== undefined && checks.waiting > 0) return 'checks-running';
  if (pull.reviewDecision === 'CHANGES_REQUESTED') return 'changes-requested';
  if (pull.reviewDecision === 'REVIEW_REQUIRED') return 'needs-review';
  if (given.heldBack) return 'order';
  if (pull.isMergeQueueEnabled === true || pull.isInMergeQueue === true) return 'queue';
  if (pull.mergeStateStatus === 'BEHIND') return 'behind';
  if (checks === undefined || pull.mergeable === 'UNKNOWN' || pull.mergeStateStatus === 'UNKNOWN')
    return 'not-known-yet';
  const clean = pull.mergeStateStatus === 'CLEAN' || pull.mergeStateStatus === 'HAS_HOOKS';
  return (clean || unstable) && pull.mergeable === 'MERGEABLE' && given.method ? 'ready' : 'blocked';
}

const countOf = (read: ChecksRead): Checks | undefined =>
  read.kind === 'unknown'
    ? undefined
    : {
        total: read.checks.length,
        failed: read.checks.filter(check => check.status === 'fail').length,
        waiting: read.checks.filter(check => check.status === 'pending').length,
      };

export async function readMergeCard(
  services: CardServices,
  target: CardTarget,
  repo: RepoRef,
  number: number,
): Promise<Result<MergeCard, MergeStateRefusal>> {
  const read = await services.github.graphql(target.account, CARD_QUERY, {
    owner: repo.owner,
    name: repo.name,
    number,
  });
  if (!read.ok) {
    const { code, message } = read.error;
    return err({
      status: code === PULLS_CODES.paused ? 503 : code === PULLS_CODES.notFound ? 404 : 502,
      code,
      message,
    });
  }
  const parsed = Answer.safeParse(read.value);
  if (!parsed.success)
    return err({ status: 502, code: PULLS_CODES.github, message: 'GitHub answered with something else' });
  const repository = parsed.data.repository;
  const pull = repository?.pullRequest;
  if (repository === undefined || repository === null || pull === undefined || pull === null)
    return err({ status: 404, code: PULLS_CODES.notFound, message: 'GitHub does not have that pull request' });
  const open = pull.state === 'OPEN';
  // Merged or closed is over: nothing else is asked for a card that has no button.
  const [checked, setting, held, reviewed] = await Promise.all([
    services.checksOn(target.project, repo, pull.headRefOid),
    services.switchOf(target.project),
    open ? services.heldBack(repo, number) : undefined,
    open ? services.reviewed(repo, number, pull.headRefOid) : undefined,
  ]);
  const checks = countOf(checked);
  const method = methodOf(repository);
  const stand = standOf({
    pull,
    checks,
    setting,
    heldBack: held !== undefined,
    method: method !== undefined,
    permission: repository.viewerPermission,
  });
  const owner = pull.headRepositoryOwner?.login ?? NOBODY;
  return ok({
    repo,
    number,
    title: pull.title.slice(0, 1024),
    author: { login: (pull.author?.login ?? NOBODY).slice(0, 100) },
    state: STATES[pull.state],
    ...(pull.isCrossRepository ? { fork: owner.slice(0, 100) } : {}),
    headRef: pull.headRefName.slice(0, 255),
    baseRef: pull.baseRefName.slice(0, 255),
    headSha: pull.headRefOid,
    changedFiles: pull.changedFiles,
    additions: pull.additions,
    deletions: pull.deletions,
    ...(checks === undefined ? {} : { checks }),
    method: method ?? 'merge',
    account: { id: target.account, login: target.login },
    stand,
    ...(stand === 'may-not' ? { words: `@${target.login} may not merge here.` } : {}),
    ...(stand === 'order' && held !== undefined ? { words: held.slice(0, 1000) } : {}),
    ...(open && reviewed === false ? { unreviewed: true as const } : {}),
    fetchedAt: services.nowIso(),
  });
}

/**
 * A person's press of "copy these repositories". The daemon owns placement, addresses and the picked account's project key.
 * These jobs live in memory only; repository names never enter a job log or a saved job. Refreshing the page reads them here.
 */
import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { GIT_COPY_MAX_QUEUED, GitPlacementRequestSchema, GitPlacementSchema } from './placement.ts';
import { GitHubNameSchema } from './repositories.ts';
import { GitAccountIdSchema, GitLoginSchema } from './wire.ts';

/**
 * The words of every state, in one place, so the page and the daemon say the same sentence. Plain sentences: no stack, no address,
 * no key. `place` is a folder path the daemon built (shown as is). The daemon fills `GitCopyJob.words` with these or with a more
 * specific plain reason (a refused key names the account; a taken name names the folder).
 */
export const GIT_COPY_WORDS = {
  next: `Next. Copies run one at a time, at most ${GIT_COPY_MAX_QUEUED} for each project.`,
  copying: 'Copying. Do not work in this folder until the copy is done.',
  here: 'The repository is here.',
  cancelled: 'Cancelled.',
  incomplete: 'The repository is in the folder, but not all files are.',
  /** After a daemon restart nothing is shown as copying: the part folder is named, never deleted; Try again starts new. */
  halfCopied: (place: string): string => `Half copied in ${place}. Try again starts new.`,
  /** A failure or Cancel where the part folder could not be removed: it is named, never shown as here. */
  leftover: (place: string): string => `A part of the copy is left in ${place}. Nothing else was changed.`,
  /** ssh, ssh-agent or ssh-add is not on this computer: nothing could be copied. */
  sshMissing:
    'ssh is not on this computer, so nothing was copied. Install OpenSSH (Ubuntu: openssh-client, Fedora: openssh-clients), then try again.',
  /** The account is still linked after copies failed or were cancelled; it is never taken off in silence. */
  stillLinked: (login: string): string =>
    `The account @${login} is still linked to this project. You can take it off in the project's settings.`,
  /** A refused key or a removed account stops every copy still waiting. */
  restStopped: (login: string): string =>
    `@${login} can no longer be used, so the copies still waiting were not started.`,
  /** After a good end, when the repository keeps large files with git-lfs: they lie as small pointer files. */
  lfs: 'Its large files (git-lfs) are pointers so far: run git lfs pull in that folder.',
  /** A used-up GitHub limit stops the rest too, with its own true reason (the instant is the job's `until`, never a clock in words). */
  restLimit: (login: string): string =>
    `GitHub's limit for @${login} is used up, so the copies still waiting were not started.`,
  /** An empty part folder beside a `.git`: the copy was cut short after the move. */
  /** `hasIndex` undefined = .git could not be looked into: the sentence then names no command at all. */
  cutShort: (hasIndex: boolean | undefined): string =>
    `The repository is in the folder, but the copy was cut short, so files may be missing. Nothing was deleted.${
      hasIndex === undefined
        ? ''
        : ` In that folder, ${hasIndex ? 'git checkout-index -a' : 'git read-tree HEAD and then git checkout-index -a'} writes what is missing and replaces nothing.`
    }`,
} as const;

/** The 409 of a copy press whose placement changed since it was shown: `extra.placement` carries the new `GitPlacement`. */
export const GIT_COPY_CODES = { placementChanged: 'placement_changed' } as const;

/**
 * WHAT COUNTS AS CHANGED (the 409). The press works the placement out again and compares ONLY what the person was promised: `base`,
 * `mode`, and for each ticked id its `path`, `folderName`, `why` and `nowCalled`; and `key.present` and `laterUses` only when they get WORSE
 * (a key would now be added that was not said, or a different account would be used later). NOT `freeKb` and NOT `facts.taken`: a foreign
 * folder that turns up in the base, or the free room moving, is no change for a row and the press goes through. A changed answer is 409
 * (`GIT_COPY_CODES.placementChanged`) with the new `GitPlacement` in `extra.placement`; nothing was linked or copied.
 */
export const GitCopyRequestSchema = GitPlacementRequestSchema.safeExtend({
  /** The exact answer shown before the press. */
  placement: GitPlacementSchema,
});
export type GitCopyRequest = z.infer<typeof GitCopyRequestSchema>;

export const GitCopyJobSchema = z.strictObject({
  id: z.uuid(),
  repositoryId: z.number().int().positive(),
  /**
   * The account this copy runs as, and its login: on EVERY job, also in the words after a restart look. The page reads the jobs of all accounts of
   * a project, so Cancel and Try again use the job's own account, also after a reload.
   */
  account: GitAccountIdSchema,
  login: GitLoginSchema,
  /**
   * The project this copy belongs to: the request's own, or, in the setup (`folder`), the project this tick became (each tick is a project of
   * its own). Absent while a setup tick has no project yet. The setup may be refused in words until round 3; the shape holds it.
   */
  project: z.string().min(1).max(200).optional(),
  /**
   * next: "Next. Copies run one at a time, at most 100 per project."
   * copying: "Copying. Do not work in this folder until the copy is done."
   * here: "The repository is here." (Only after the copy and the project's repository row both stand.)
   * not-copied: a plain reason; one failure does not stop the other copies, a refused key or removed account does.
   * cancelled: "Cancelled." A leftover that could not be removed is named in `words`, never shown as here.
   * incomplete: "The repository is in the folder, but not all files are." Missing and differing names are told apart.
   * After a restart nothing is shown as copying: "Half copied in <place>. Try again starts new." An interrupted straight-in
   * write says what is missing instead; Try again writes only missing files, using read-tree and checkout-index without force.
   */
  state: z.enum(['next', 'copying', 'here', 'not-copied', 'cancelled', 'incomplete']),
  path: z.string().max(4096).optional(),
  /** The repository's owner and name as the person saw them, on every job that has them, so a page loaded again in the middle of a copy can name its rows. */
  owner: GitHubNameSchema.optional(),
  name: GitHubNameSchema.optional(),
  /** A sentence for the page to show as it stands: no stack, address, token or key material. */
  words: z.string().min(1).max(4096),
  /** A bounded percentage when Git reports one; absent rather than an invented number. */
  progress: z.number().int().min(0).max(100).optional(),
  /** When a used-up GitHub limit opens again, as an instant (ISO 8601): the page writes it in the person's own zone; the words carry no time. */
  until: z.iso.datetime().optional(),
});
export type GitCopyJob = z.infer<typeof GitCopyJobSchema>;

/**
 * ORDER OF `jobs`: the running and waiting ones first, then the ended ones, the NEWEST ended first (they are kept for ten minutes). So for one
 * `repositoryId` the FIRST job in the list is the current one: a page that reads "the job of a repository" takes the FIRST of each id, never the last.
 * A GET answers ALL the jobs of the project whatever account asked (a page with two accounts never sees half), or `jobs: []` with `words`
 * when nothing is running or kept. After a restart the DAEMON looks at the project's folder once, at the first read after boot, only
 * for part folders named `.fy-copy-*`, and says each as `GIT_COPY_WORDS.halfCopied(place)` in `words`; nothing is deleted. A press whose placement changed is
 * refused with 409 (code `GIT_COPY_CODES.placementChanged`) and the new `GitPlacement` is in `extra.placement`.
 */
export const GitCopyAnswerSchema = z.strictObject({
  /** The project the answer is about (the project case only; the setup's answer has none: each job names its own `project`). */
  project: z.string().min(1).max(200).optional(),
  jobs: z.array(GitCopyJobSchema).max(GIT_COPY_MAX_QUEUED),
  /** Also says when an existing project's account remains linked after failures, with how to take it off. */
  words: z.string().min(1).max(1000),
});
export type GitCopyAnswer = z.infer<typeof GitCopyAnswerSchema>;

/** All four are PERSON routes, noStore; reads need the folder gate too, writes need clone + account-link rights before linking. */
export const GitCopyEndpoints = endpoints({
  placement: endpoint('POST /v1/git-accounts/:id/repositories/placement', {
    request: GitPlacementRequestSchema,
    response: GitPlacementSchema,
    maxBytes: 16 * 1024,
    names: { id: 'account id' },
  }),
  copy: endpoint('POST /v1/git-accounts/:id/repositories/copy', {
    request: GitCopyRequestSchema,
    response: GitCopyAnswerSchema,
    maxBytes: 1024 * 1024,
    names: { id: 'account id' },
  }),
  read: endpoint('GET /v1/git-accounts/:id/repositories/copy-state/:project', {
    response: GitCopyAnswerSchema,
    names: { id: 'account id', project: 'project id' },
  }),
  cancel: endpoint('DELETE /v1/git-accounts/:id/repositories/copy/:job', {
    response: GitCopyJobSchema,
    names: { id: 'account id', job: 'copy job id' },
  }),
});

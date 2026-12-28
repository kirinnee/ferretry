/**
 * THE MERGE CARD (owner, 2026-12-28: "ferrets should be able to embed merge cards in chat or agenda, which allow users to click merge
 * immediately"). A ferret writes `%merge:octo/demo#7` alone on a line and nothing else of the card is its own: everything drawn is what the
 * daemon read from GitHub, and the daemon alone says whether it can merge ({@link CardStand}).
 *
 * A PRESS SENDS WHAT WAS DRAWN: the head, the branch it goes into and the way of merging. The daemon reads all of it again at the press and
 * merges only the same thing, still ready; anything else is "It changed" and nothing is sent. GitHub itself is given the head only, so a
 * pull request turned to another branch in the moment between that read and the merge is not caught (docs/secrets.md).
 */
import { z } from 'zod';
import { MergeMethodSchema } from './merge.ts';
import { PULL_STATES, PullAuthorSchema, RepoRefSchema } from './wire.ts';

/** Why a card does not merge, or that it does. A closed list: the words are ours, in {@link CARD_WORDS}. */
export const CARD_STANDS = [
  'ready',
  'merged',
  'closed',
  'switched-off',
  'may-not',
  'draft',
  'conflicts',
  'checks-failed',
  'checks-running',
  'changes-requested',
  'needs-review',
  'behind',
  'queue',
  'order',
  'blocked',
  'not-known-yet',
] as const;
export type CardStand = (typeof CARD_STANDS)[number];

/**
 * What stands under the facts. `ready` says nothing: the button speaks. A card can be `ready` with failed checks: GitHub says BLOCKED where one it
 * requires has failed and UNSTABLE where none it requires has, and the card then says how many failed.
 */
export const CARD_WORDS: Readonly<Record<Exclude<CardStand, 'ready'>, string>> = {
  merged: 'Merged.',
  closed: 'Closed without a merge.',
  'switched-off': 'Merging is set to Never for this project. You can change it in its settings, under Merging.',
  'may-not': 'This account may not merge here.',
  draft: 'It is still a draft.',
  conflicts: 'It has conflicts with the branch it goes into.',
  'checks-failed': 'Checks have failed.',
  'checks-running': 'Its checks are still running.',
  'changes-requested': 'A reviewer asked for changes.',
  'needs-review': 'It needs a review first.',
  behind: 'Its branch must be updated first.',
  queue: 'This repository merges through a queue. Open the changes to join it.',
  order: 'Another pull request goes first.',
  blocked: 'A rule of the repository holds it back.',
  'not-known-yet': 'GitHub is still working out whether it can merge.',
};

const Sha = z.string().regex(/^[0-9a-f]{7,64}$/u);
const Count = z.number().int().nonnegative();

/** `GET /v1/pulls/:project/:repo/:number/merge-card`. A title, a login and a branch are strangers' words: drawn as plain text. */
export const MergeCardSchema = z.strictObject({
  repo: RepoRefSchema,
  number: z.number().int().positive(),
  title: z.string().max(1024),
  author: PullAuthorSchema,
  state: z.enum(PULL_STATES),
  /** The head stands in somebody's copy of the repository, and whose. */
  fork: z.string().min(1).max(100).optional(),
  headRef: z.string().max(255),
  baseRef: z.string().max(255),
  headSha: Sha,
  changedFiles: Count,
  additions: Count,
  deletions: Count,
  /**
   * Every check of the head, wanted or not by the repository. `total: 0`: none ran, which is never the same as passed. Absent: they could not
   * all be read, and then nothing merges.
   */
  checks: z.strictObject({ total: Count, failed: Count, waiting: Count }).optional(),
  /** The way this repository merges for this account, and the account a press merges as. */
  method: MergeMethodSchema,
  account: z.strictObject({ id: z.string().min(1).max(100), login: z.string().min(1).max(100) }),
  stand: z.enum(CARD_STANDS),
  /** The rounds of its task have not passed this head. Said, never in the way: the press is the person's own call. */
  unreviewed: z.literal(true).optional(),
  /** Said in place of the stand's own words (which pull request goes first). */
  words: z.string().min(1).max(1000).optional(),
  fetchedAt: z.iso.datetime(),
});
export type MergeCard = z.infer<typeof MergeCardSchema>;

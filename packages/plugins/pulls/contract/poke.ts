/**
 * `poke` (P10): the EDGE half of PR freshness. Something Ferretry itself just did to a repository (a push, a PR opened,
 * a merge, a comment) tells the watch "look at this repository NOW", instead of waiting for the timer. The timer is the
 * LEVEL check; a poke only ever brings a look forward, it never asks GitHub for anything the watch could not.
 *
 * Nothing here carries a token or a stranger's text: a repository, an optional branch name and one word of ours.
 */
import { z } from 'zod';
import { WatchProjectIdSchema } from './watch.ts';
import { GITHUB_LOGIN, GITHUB_REPO_NAME } from './wire.ts';

/** Why a repository is poked. A closed list of our own words, so a poke is never a place to smuggle text. */
export const POKE_REASONS = ['push', 'pr_opened', 'pr_merged', 'comment', 'review', 'other'] as const;
export type PokeReason = (typeof POKE_REASONS)[number];

export const PokeRequestSchema = z.strictObject({
  /** Only this project's look is brought forward. Absent: every watched project that reads the repository. */
  project: WatchProjectIdSchema.optional(),
  owner: z.string().regex(GITHUB_LOGIN),
  repo: z.string().regex(GITHUB_REPO_NAME),
  /** The branch that moved, when the caller knows it. A look reads every open PR of the repository, this one included. */
  branch: z.string().min(1).max(255).optional(),
  reason: z.enum(POKE_REASONS),
});
export type PokeRequest = z.infer<typeof PokeRequestSchema>;

/**
 * What a poke did, in one word:
 * - `scheduled`: a look at the repository is now due at once, with a short follow-up burst after it;
 * - `coalesced`: a look was already waiting, so this poke joined it (and moved the burst forward);
 * - `unwatched`: no watched project reads that repository, so nothing was scheduled and GitHub was not asked.
 */
export const POKE_OUTCOMES = ['scheduled', 'coalesced', 'unwatched'] as const;
export const PokeAnswerSchema = z.strictObject({ outcome: z.enum(POKE_OUTCOMES) });
export type PokeAnswer = z.infer<typeof PokeAnswerSchema>;

/** After the look a poke brings forward, the watch looks again at these delays (GitHub is eventually consistent). */
export const POKE_FOLLOW_UPS_MS = [10_000, 30_000] as const;
/** One real look per repository per this long, however many pokes arrive. */
export const MIN_LOOK_GAP_MS = 5_000;

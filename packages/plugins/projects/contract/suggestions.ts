import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { ProjectPathSchema } from './wire.ts';

/**
 * SUGGESTED PROJECTS. A folder Ferretry thinks could be a project, offered for one tap and NEVER registered by itself.
 *
 * A suggestion is a folder that is a git repository, or a plain folder holding one or more repositories (those repositories
 * fold into it). Where they come from: a bounded scan of the owner's home, and a folder a ferret was started in. Only a
 * person's confirmation (`POST /v1/projects` `confirmed-discovery`) makes one a project; "Not now" is remembered here.
 */

/** The most suggestions one answer carries, counted AFTER what was put off is taken out; past it `stoppedBy` is `suggestions`. */
export const MAX_SUGGESTIONS = 200;
/** The most repository names one suggestion lists: enough to recognise the folder, never the whole tree. */
export const MAX_SUGGESTION_REPO_NAMES = 5;
/** The most folders "Not now" remembers (the oldest is forgotten first) and the most folders ferrets are remembered in. */
export const MAX_DISMISSED_SUGGESTIONS = 500;
export const MAX_SEEN_FOLDERS = 100;
/**
 * "Not now" is EXACT: it hides the folder said no to and nothing else. The one widening is a suggestion that held checkouts
 * (a repository and its linked worktrees, or a plain folder that folded several repositories): those checkouts are remembered
 * with the dismissal and hidden too, and only those. Per dismissal, and in all (the oldest dismissal's are forgotten first).
 */
export const MAX_FOLDED_PER_DISMISSAL = 200;
export const MAX_FOLDED_PATHS = 1000;
/**
 * The most candidates a scan keeps. It is more than one answer plus everything that can be put off, so saying "Not now" to
 * the rows shown always lets the next candidate in (the answer's limit is applied after the put-off folders are removed).
 */
export const MAX_SUGGESTION_CANDIDATES = MAX_SUGGESTIONS + MAX_DISMISSED_SUGGESTIONS;

/**
 * Why a scan did not look at everything: it looked at as many folders as it may, ran out of time (or was stopped), a folder
 * held more names than it reads, or there are more folders than fit.
 */
export const SUGGESTION_STOP_REASONS = ['folders', 'time', 'names', 'suggestions'] as const;
export type SuggestionStopReason = (typeof SUGGESTION_STOP_REASONS)[number];

/**
 * How firmly a folder looks like a project, best first: a git repository with a remote, a git repository without one, a plain
 * folder. The list is ranked by it (then by use), so a scratch repository never sits above the owner's real ones.
 */
export const SUGGESTION_TIERS = ['remote', 'git', 'plain'] as const;
export type SuggestionTier = (typeof SUGGESTION_TIERS)[number];

export const ProjectSuggestionSchema = z.strictObject({
  /** Absolute and resolved: the folder `confirmed-discovery` would register. */
  path: ProjectPathSchema,
  name: z.string().min(1),
  /** A repository itself, a plain folder holding repositories, or a folder ferrets ran in that nothing else said anything about. */
  kind: z.enum(['repo', 'folder', 'recent']),
  tier: z.enum(SUGGESTION_TIERS),
  /** Where the repository's remote points, as `host/owner/name`: never the remote as written, which may carry a token. */
  remote: z.string().min(1).max(512).optional(),
  /** How many repositories it holds (a repository and its linked worktrees count once); 1 for a `repo`, 0 for a `recent` folder (nobody looked inside). */
  repoCount: z.number().int().min(0),
  /** A few of their folder names, by name. */
  repoNames: z.array(z.string().min(1)).max(MAX_SUGGESTION_REPO_NAMES),
  /** A ferret has been started here (or inside it). */
  ferretsRan: z.boolean(),
  /** When a ferret last used it, when the ferret list said. */
  lastActivity: InstantSchema.optional(),
});
export type ProjectSuggestion = z.infer<typeof ProjectSuggestionSchema>;

/** `GET /v1/projects/suggestions`: what the last scan found, minus what is a project now and what was put off. */
export const SuggestionsAnswerSchema = z.strictObject({
  suggestions: z.array(ProjectSuggestionSchema).max(MAX_SUGGESTIONS),
  /** The folders "Not now" was said to, so a list built from another source (the ferret list) hides them too. Exact. */
  dismissed: z.array(ProjectPathSchema).max(MAX_DISMISSED_SUGGESTIONS),
  /** The checkouts a dismissed suggestion folded (a group's repositories, a repository's worktrees): hidden with it, and only these. */
  folded: z.array(ProjectPathSchema).max(MAX_FOLDED_PATHS),
  /** A scan is running now (the first one after boot, or one asked for). */
  scanning: z.boolean(),
  /** When the last scan ended; absent until one has. */
  scannedAt: InstantSchema.optional(),
  /** Present when the last scan did not see everything, and why. What it found is true; what it missed is not known to be absent. */
  stoppedBy: z.enum(SUGGESTION_STOP_REASONS).optional(),
});
export type SuggestionsAnswer = z.infer<typeof SuggestionsAnswerSchema>;

/** `POST /v1/projects/suggestions/dismiss`: put one folder off ("Not now"). It is remembered; nothing is registered or changed on disk. */
export const DismissSuggestionRequestSchema = z.strictObject({ path: ProjectPathSchema });
export type DismissSuggestionRequest = z.infer<typeof DismissSuggestionRequestSchema>;

/** `state/projects/suggestions.json`: which suggestions were put off, and the folders ferrets were started in. */
export const SUGGESTIONS_FORMAT = 1;
export const SuggestionsFileSchema = z.strictObject({
  format: z.literal(SUGGESTIONS_FORMAT),
  /** Oldest first. Exact: each hides that folder only (and, for a dismissed suggestion, what `groups` says it folded). */
  dismissed: z.array(ProjectPathSchema).max(MAX_DISMISSED_SUGGESTIONS),
  /** For a dismissed suggestion that folded checkouts: the checkouts it folded. Oldest first; keyed by a path in `dismissed`. */
  groups: z
    .array(
      z.strictObject({
        path: ProjectPathSchema,
        checkouts: z.array(ProjectPathSchema).max(MAX_FOLDED_PER_DISMISSAL),
      }),
    )
    .max(MAX_DISMISSED_SUGGESTIONS)
    .default([]),
  /** The repository root of each folder a ferret was started in that no project covers. Oldest first. */
  seen: z.array(ProjectPathSchema).max(MAX_SEEN_FOLDERS),
});
export type SuggestionsFile = z.infer<typeof SuggestionsFileSchema>;

export const SUGGESTIONS_STATE = defineState({
  name: 'project-suggestions',
  path: 'suggestions.json',
  store: 'json',
  format: SUGGESTIONS_FORMAT,
  schema: SuggestionsFileSchema,
  // Three path lists, each capped above: a few hundred KiB at the very most.
  maxBytes: 1024 * 1024,
});

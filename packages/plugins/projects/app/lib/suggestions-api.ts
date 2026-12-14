/**
 * THE APP'S HALF OF SUGGESTED PROJECTS. Every answer is parsed by the contract's own schema, so a daemon that answers
 * something else is a refusal here, never a half-drawn list. Nothing in this file registers a project: that is
 * `registerProject` with a person's `confirmed-discovery`, the one door.
 */
import {
  type SuggestionsAnswer,
  SuggestionsAnswerSchema,
  DismissSuggestionRequestSchema,
} from '../../contract/index.ts';
import type { ProjectsClient } from './client.ts';

const SUGGESTIONS_ROUTE = 'GET /v1/projects/suggestions';
const SUGGESTIONS_SCAN_ROUTE = 'POST /v1/projects/suggestions/scan';
const SUGGESTIONS_DISMISS_ROUTE = 'POST /v1/projects/suggestions/dismiss';

/** How often a running scan is read, and how many readings are made before the page stops asking. */
export const SUGGESTIONS_POLL_MS = 2000;
export const SUGGESTIONS_POLL_LIMIT = 60;

/** What the daemon holds now: the suggestions, what was put off, and whether a scan is running. */
export const fetchSuggestions = async (client: ProjectsClient): Promise<SuggestionsAnswer> =>
  SuggestionsAnswerSchema.parse(await client.call(SUGGESTIONS_ROUTE));

/** "Look again": the daemon starts a scan (or joins the one running) and answers at once with `scanning: true`. */
export const requestSuggestionScan = async (client: ProjectsClient): Promise<SuggestionsAnswer> =>
  SuggestionsAnswerSchema.parse(await client.call(SUGGESTIONS_SCAN_ROUTE));

/** "Not now": the daemon remembers the folder and answers what is left. */
export const dismissSuggestion = async (client: ProjectsClient, path: string): Promise<SuggestionsAnswer> =>
  SuggestionsAnswerSchema.parse(
    await client.call(SUGGESTIONS_DISMISS_ROUTE, { body: DismissSuggestionRequestSchema.parse({ path }) }),
  );

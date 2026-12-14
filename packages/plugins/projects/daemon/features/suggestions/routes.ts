import { jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { DismissSuggestionRequestSchema } from '../../../contract/index.ts';
import { parseBody } from '../../lib/body.ts';
import type { ProjectSuggestions } from './service.ts';

/** `GET /v1/projects/suggestions`: what is suggested now, held from the last scan. Reads nothing from disk. */
export const suggestionsRoute =
  (suggestions: ProjectSuggestions): RouteHandler =>
  async () =>
    jsonResponse(await suggestions.answer());

/** `POST /v1/projects/suggestions/scan`: starts a scan of the home (or joins the one running) and answers 202 at once. */
export const scanSuggestionsRoute =
  (suggestions: ProjectSuggestions): RouteHandler =>
  async () =>
    jsonResponse(await suggestions.requestScan(), 202);

/** `POST /v1/projects/suggestions/dismiss` `{path}`: "Not now". Remembered; registers and changes nothing else. */
export const dismissSuggestionRoute =
  (suggestions: ProjectSuggestions): RouteHandler =>
  async call =>
    jsonResponse(await suggestions.dismiss((await parseBody(call.request, DismissSuggestionRequestSchema)).path));

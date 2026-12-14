import { jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { DismissSuggestionRequestSchema } from '../../../contract/index.ts';
import { parseBody } from '../../lib/body.ts';
import { outsideHomeGate } from '../folders/outside-gate.ts';
import type { ProjectSuggestions } from './service.ts';

/**
 * Every route answers through the caller's own outside-home gate (`filesystem.configure`, the folder explorer's): a remembered
 * folder outside the home is left out for a caller without it, as is any remembered folder the privacy policy refuses.
 */

/** `GET /v1/projects/suggestions`: what is suggested now, held from the last scan. Judges remembered folders; lists nothing else from disk. */
export const suggestionsRoute =
  (suggestions: ProjectSuggestions): RouteHandler =>
  async call =>
    jsonResponse(await suggestions.answer(outsideHomeGate(call)));

/** `POST /v1/projects/suggestions/scan`: starts a scan of the home (or joins the one running) and answers 202 at once. */
export const scanSuggestionsRoute =
  (suggestions: ProjectSuggestions): RouteHandler =>
  async call =>
    jsonResponse(await suggestions.requestScan(outsideHomeGate(call)), 202);

/** `POST /v1/projects/suggestions/dismiss` `{path}`: "Not now". Remembered; registers and changes nothing else. */
export const dismissSuggestionRoute =
  (suggestions: ProjectSuggestions): RouteHandler =>
  async call =>
    jsonResponse(
      await suggestions.dismiss(
        (await parseBody(call.request, DismissSuggestionRequestSchema)).path,
        outsideHomeGate(call),
      ),
    );

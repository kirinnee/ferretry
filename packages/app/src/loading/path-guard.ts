/**
 * WHAT A FETCHED HALF MAY ASK FOR, decided by the PARENT (the app), never by the frame. A half runs walled off and says
 * only "this method, this path"; the parent sends it over THIS daemon's own session only when the path is under that
 * plugin's own prefix, `/v1/<id>/`. Added plugins' daemon routes live nowhere else (docs/code-plugins.md), so a half can
 * reach its own daemon half and nothing else: not another plugin's routes, not the kernel's, not Gate's.
 *
 * Pure and total. Every refusal is a plain `undefined`: the caller says one fixed sentence, never the path back.
 */

export const FETCHED_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type FetchedMethod = (typeof FETCHED_METHODS)[number];

/** The most a half may send in one request body, as JSON text. */
export const MAX_FETCHED_BODY_CHARS = 1024 * 1024;
/** The most query pairs and the longest value one request may carry. */
const MAX_QUERY_PAIRS = 32;
const MAX_QUERY_VALUE = 2048;

/** A plugin id, as the daemon's list spells it. */
const FETCHED_PLUGIN_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/** One path segment a half may use: letters, digits and `-_.~`, no dot-segments, no encoded separators. */
const SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9._~%-]+$/u;
const ENCODED_SEPARATOR = /%(?:2e|2f|5c|00)/iu;

/** The path, if it is under `/v1/<pluginId>/`; else `undefined`. */
export function ownPath(pluginId: string, path: unknown): string | undefined {
  if (typeof path !== 'string' || !FETCHED_PLUGIN_ID.test(pluginId) || path.length > 512) return undefined;
  const prefix = `/v1/${pluginId}/`;
  if (!path.startsWith(prefix) || path === prefix) return undefined;
  if (ENCODED_SEPARATOR.test(path)) return undefined;
  const rest = path.slice(prefix.length).split('/');
  return rest.every(segment => SEGMENT.test(segment)) ? path : undefined;
}

export const isFetchedMethod = (value: unknown): value is FetchedMethod =>
  typeof value === 'string' && (FETCHED_METHODS as readonly string[]).includes(value);

/** The query as strings only, within bounds; `undefined` when it is not. */
export function ownQuery(query: unknown): Readonly<Record<string, string>> | undefined {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) return undefined;
  const entries = Object.entries(query);
  if (entries.length > MAX_QUERY_PAIRS) return undefined;
  for (const [, value] of entries) if (typeof value !== 'string' || value.length > MAX_QUERY_VALUE) return undefined;
  return Object.fromEntries(entries) as Record<string, string>;
}

/** Whether an event name belongs to `pluginId` (`<id>.<name>`). */
export const isOwnEvent = (pluginId: string, event: unknown): event is string =>
  typeof event === 'string' &&
  event.length <= 128 &&
  event.startsWith(`${pluginId}.`) &&
  event.length > pluginId.length + 1;

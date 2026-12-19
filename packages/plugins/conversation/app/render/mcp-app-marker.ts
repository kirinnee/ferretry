/**
 * What an app marker in a transcript names, read apart from the rest of the MCP App wire so the chat's refresh can read a marker
 * without loading the frame protocol (`mcp-app-wire.ts`, which re-exports this).
 */

import { type AppRef, AppRefSchema } from '@ferretry/plugin-acp/contract';
import { isMarkerCallId } from '../../contract/wire-app-marker.ts';

/** The shared `AppRef` an agent recorded, or nothing: the one parser every reader of a marker hands in. */
const parseAppRef = (value: unknown): AppRef | undefined => {
  const parsed = AppRefSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/** What an app marker names: the ACP call the app belongs to, and the app. */
interface AppMarker {
  readonly call: string;
  readonly app: AppRef;
}

/** The `{call, app}` an app marker holds, or nothing: the one parser the browser hands `splitAppMarker`. */
export const parseAppMarker = (value: unknown): AppMarker | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { call, app, ...rest } = value as Record<string, unknown>;
  const ref = parseAppRef(app);
  return Object.keys(rest).length === 0 && isMarkerCallId(call) && ref !== undefined ? { app: ref, call } : undefined;
};

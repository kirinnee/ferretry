import { AppRefSchema } from '@ferretry/plugin-acp/contract';
import { formatAppMarker } from '../../../../contract/wire-app-marker.ts';
import type { TranscriptEvent } from './types.ts';

/**
 * The id a harness gives the entry for an MCP App (`<s|t><n>:app[+<k>]`, made by the harness's own `identify`, never by an agent or
 * a tool). A tool result of any other harness, whatever its content says, never names an app.
 */
const APP_ENTRY_ID = /^[st]\d+:app(\+\d+)?$/u;

/**
 * The marker line for a tool result that IS an app entry, or `undefined`: its id is an app entry's and its content is exactly
 * `{ app }` with an `app` the harness's strict schema accepts.
 */
export function appMarkerOf(event: TranscriptEvent): string | undefined {
  if (event.kind !== 'tool-result' || !APP_ENTRY_ID.test(event.result.callId)) return undefined;
  const content = event.result.content;
  if (typeof content !== 'object' || content === null || Array.isArray(content)) return undefined;
  const app = AppRefSchema.safeParse((content as Record<string, unknown>).app);
  return app.success ? formatAppMarker(app.data) : undefined;
}

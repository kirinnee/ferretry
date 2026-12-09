import { AppRefSchema } from '@ferretry/plugin-acp/contract';
import { formatAppMarker, formatCallMarker, isMarkerCallId } from '../../../../contract/wire-app-marker.ts';
import type { TranscriptEvent } from './types.ts';

/**
 * The id a harness gives the entry for an MCP App (`<s|t><n>:app[+<k>]`, made by the harness's own `identify`, never by an agent or
 * a tool). A tool result of any other harness, whatever its content says, never names an app.
 */
const APP_ENTRY_ID = /^[st]\d+:app(\+\d+)?$/u;

/**
 * Whether a harness key is one of Ferretry's own (`ferretry-free`, `ferretry-strict`). Only their records can name an app or
 * carry the call id an app pairs with: another harness's record never reaches a marker, whatever it says.
 */
export const isFerretryHarness = (harness: string): boolean =>
  harness === 'ferretry-free' || harness === 'ferretry-strict';

/**
 * The marker line for a tool result that IS an app entry, or `undefined`: it is a Ferretry harness's, its id is an app entry's and
 * its content is exactly `{ app, call }` with an `app` the harness's strict schema accepts and the ACP `call` id it belongs to.
 */
export function appMarkerOf(event: TranscriptEvent): string | undefined {
  if (event.kind !== 'tool-result' || !isFerretryHarness(event.harness) || !APP_ENTRY_ID.test(event.recordId ?? ''))
    return undefined;
  const content = event.result.content;
  if (typeof content !== 'object' || content === null || Array.isArray(content)) return undefined;
  const { app: ref, call } = content as Record<string, unknown>;
  const app = AppRefSchema.safeParse(ref);
  return app.success && isMarkerCallId(call) ? formatAppMarker(app.data, call) : undefined;
}

/**
 * The line that names a Ferretry harness's tool call, or the call a result answers, by its ACP id; `undefined` for any other
 * event, and for an app entry (its own marker already names the call).
 */
export function callMarkerOf(event: TranscriptEvent): string | undefined {
  if (!isFerretryHarness(event.harness)) return undefined;
  if (event.kind === 'tool-call') return isMarkerCallId(event.call.id) ? formatCallMarker(event.call.id) : undefined;
  return event.kind === 'tool-result' && isMarkerCallId(event.result.callId) && appMarkerOf(event) === undefined
    ? formatCallMarker(event.result.callId)
    : undefined;
}

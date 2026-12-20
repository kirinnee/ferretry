import { appEntryOf, isFerretryHarness } from '@ferretry/core-ferrets/contract';
import { AppRefSchema } from '@ferretry/plugin-acp/contract';
import { formatAppMarker, formatCallMarker, isMarkerCallId } from '../../../../contract/wire-app-marker.ts';
import type { TranscriptEvent } from './types.ts';

/** Whether a harness key is one of Ferretry's own: the one rule lives in the Tail contract beside the `app` field. */
export { isFerretryHarness };

/**
 * The marker line for a tool result that IS an app entry, or `undefined`: it is a Ferretry harness's, its id is an app entry's and
 * its content is exactly `{ app, call }` with an `app` the harness's strict schema accepts and the ACP `call` id it belongs to.
 */
export function appMarkerOf(event: TranscriptEvent): string | undefined {
  if (event.kind !== 'tool-result') return undefined;
  const entry = appEntryOf(event.harness, event.recordId, event.result.content);
  if (entry === undefined) return undefined;
  const { app: ref, call } = entry;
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

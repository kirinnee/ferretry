import { ApiError, type CallContext, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import type { VoiceEntryResult } from '../../contract/index.ts';
import { VoiceEntryRefused } from '../lib/stream/entry.ts';

/** An entry ask is a ferret name and a session name: nothing near this size is a real one. */
const ENTRY_BODY_MAX_BYTES = 1_024;

/** The entry's body, read under its own small limit (a bigger one is a 413); anything that is not JSON is read as nothing and refused as a bad ask. */
async function readEntryBody(call: CallContext): Promise<unknown> {
  let text: string;
  try {
    text = await call.request.text(ENTRY_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) throw error;
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A phone's own voice mode asks the machine to tell the ferret once (the same claim the stream uses). */
export function entryRoutes(entry: (body: unknown, call: CallContext) => Promise<VoiceEntryResult>): {
  readonly 'POST /v1/voice/entry': RouteHandler;
} {
  return {
    'POST /v1/voice/entry': async call => {
      try {
        return jsonResponse(await entry(await readEntryBody(call), call));
      } catch (error) {
        if (error instanceof VoiceEntryRefused) throw new ApiError(error.status, error.message, error.code);
        throw error;
      }
    },
  };
}

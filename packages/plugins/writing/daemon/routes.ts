import { ApiError, type ApiRequest, type CallContext, jsonResponse } from '@ferretry/kernel/contract';
import {
  WRITING_CONFLICT_CODE,
  type WritingDocument,
  type WritingSaved,
  WritingWriteSchema,
} from '../contract/index.ts';
import type { PromptStore } from './lib/prompt-store.ts';

/** The most a write body may be: the prompt's cap in characters, four bytes each at worst, plus the envelope. */
const BODY_BYTES = 80 * 1024;

async function body(request: ApiRequest): Promise<unknown> {
  let raw: string;
  try {
    raw = await request.text(BODY_BYTES);
  } catch (error) {
    if (error instanceof Error && error.name === 'BodyTooLargeError')
      throw new ApiError(413, error.message, 'body_too_large');
    throw new ApiError(400, 'the request body could not be read', 'unreadable_body');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, 'the request body is not JSON', 'invalid_request');
  }
}

/** The route handlers, keyed by the manifest's route keys. */
export function writingRoutes(store: PromptStore) {
  return {
    'GET /v1/writing': async () => jsonResponse((await store.document()) satisfies WritingDocument),
    // A PERSON'S ACT (`fleet.configure`, Gate; the manifest's `caller: 'person'` refuses a ferret before this runs).
    'PUT /v1/writing': async (call: CallContext) => {
      const parsed = WritingWriteSchema.safeParse(await body(call.request));
      if (!parsed.success)
        throw new ApiError(
          400,
          `the writing prompt is not valid: ${parsed.error.issues[0]?.message ?? 'bad input'}`,
          'invalid_request',
        );
      const written = await store.write(parsed.data.text, parsed.data.etag);
      if (written.kind === 'conflict')
        throw new ApiError(409, 'writing.yaml changed while you were editing it; read it again', WRITING_CONFLICT_CODE);
      if (written.kind === 'refused')
        throw new ApiError(400, `writing.yaml was not changed: ${written.why}`, 'invalid_request');
      // Running ferrets are told by the FILE's watcher (daemon/index.ts), not here: every edit path reaches them alike,
      // and a HELD edit (the old prompt still in effect, the answer carries `held`) tells nobody until it is confirmed.
      return jsonResponse({ ...written.document, inEffect: written.kind === 'written' } satisfies WritingSaved);
    },
  };
}

import { ApiError, type ApiRequest, type CallContext, jsonResponse, type Log } from '@ferretry/kernel/contract';
import { WRITING_CONFLICT_CODE, type WritingDocument, WritingWriteSchema } from '../contract/index.ts';
import type { PromptAnnouncer } from './lib/announcer.ts';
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
export function writingRoutes(store: PromptStore, announcer: PromptAnnouncer, log: Log) {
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
      // A HELD edit is not in effect (the old prompt still is), so nobody is told anything: the answer carries `held`.
      if (written.kind === 'written') {
        const { failed } = await announcer.announce(written.document.text);
        for (const entry of failed)
          log.warn(`could not tell ferret ${entry.ferretId} the new writing prompt: ${entry.reason}`);
      }
      return jsonResponse(written.document satisfies WritingDocument);
    },
  };
}

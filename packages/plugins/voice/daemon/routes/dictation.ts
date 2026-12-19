import { type CallContext, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { SttEnhancementError, type SttEnhancementResult } from '../../contract/index.ts';
import { enhancementErrorStatus, enhancementErrorView } from '../lib/stt/enhancement.ts';

/**
 * Dictation enhancement: the daemon's ONE speech-to-text route (R626). Recognition happens in the browser, so no
 * microphone audio ever crosses the tunnel or the daemon; this is an ordinary JSON route.
 *
 * `enhance` takes `unknown` deliberately: the service parses the body against the wire schema ITSELF and raises the
 * precise refusal — `too_long`, `provider_unknown`, `bad_model` — that the client already knows how to read.
 */
export interface SttEnhancementSubsystem {
  enhance(input: unknown): Promise<SttEnhancementResult>;
}

/** The body, as JSON. Malformed JSON is the enhancer's own `bad_request`, not a second vocabulary. */
async function readJson(call: CallContext): Promise<unknown> {
  const text = await call.request.text().catch(() => {
    throw new SttEnhancementError('bad_request', 'request body could not be read');
  });
  try {
    return JSON.parse(text);
  } catch {
    throw new SttEnhancementError('bad_request', 'request body is not valid JSON');
  }
}

/**
 * Every refusal the enhancer raises is projected by the DOMAIN's own pair — `enhancementErrorStatus` and
 * `enhancementErrorView` — so the status and the `{error, code}` body a client parses are the ones the enhancer decided.
 * Anything else escaping is a defect and reaches the dispatcher's 500, which never echoes a thrown message: an
 * enhancement failure can carry the provider's own text, and this route's payload is dictated speech.
 */
export function dictationRoutes(enhancement: SttEnhancementSubsystem): {
  readonly 'POST /v1/stt/enhance': RouteHandler;
} {
  return {
    'POST /v1/stt/enhance': async call => {
      try {
        return jsonResponse(await enhancement.enhance(await readJson(call)));
      } catch (error) {
        if (error instanceof SttEnhancementError) {
          return jsonResponse(enhancementErrorView(error), enhancementErrorStatus(error.code));
        }
        throw error;
      }
    },
  };
}

import { runCall, realDeps, type HttpDeps, type WireCall } from './adapters/http.ts';
import { buildAnthropic, createAnthropicDecoder } from './lib/anthropic.ts';
import { buildChat, createChatDecoder } from './lib/chat.ts';
import { errorEvent, toProviderError } from './lib/errors.ts';
import { isFirstPartyHost, targetOf } from './lib/quirks.ts';
import { buildResponses, createResponsesDecoder } from './lib/responses.ts';
import {
  ProviderError,
  type ModelEvent,
  type ModelRequest,
  type ProviderAdapter,
  type ProviderHooks,
  type ProviderPlan,
} from '../../contract/index.ts';

export type { HttpDeps } from './adapters/http.ts';

const DEFAULT_BASE = {
  'anthropic-messages': 'https://api.anthropic.com',
  'openai-responses': 'https://api.openai.com/v1',
  'openai-chat': undefined,
} as const;

/**
 * The model adapter for one login: reads the key and the base URL from `env` by the variable NAMES the plan carries (the
 * Vault put the values there for this child only), and speaks the plan's wire over `fetch` + SSE. No SDK.
 * A call that cannot start (no key, no model, no base URL) throws ONE `config` ProviderError naming the variable, never a value.
 */
export function createProvider(
  plan: ProviderPlan,
  env: Readonly<Record<string, string>>,
  hooks: ProviderHooks = {},
  deps: Partial<HttpDeps> = {},
): ProviderAdapter {
  const http: HttpDeps = { ...realDeps(), ...deps };
  const config = (detail: string): ProviderError => toProviderError(errorEvent('config', undefined, detail));
  return {
    async *stream(req: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
      const apiKey = env[plan.keyVar];
      if (apiKey === undefined || apiKey === '') throw config(`set ${plan.keyVar}`);
      const model = req.model !== '' ? req.model : (plan.defaultModel ?? '');
      if (model === '') throw config('no model is chosen');
      // The default host applies only when the plan names no base URL at all: a declared variable that is empty never falls back to it.
      const baseUrl = plan.baseUrl ?? (plan.baseUrlVar === undefined ? DEFAULT_BASE[plan.wire] : env[plan.baseUrlVar]);
      if (baseUrl === undefined || baseUrl === '') {
        throw config(plan.baseUrlVar === undefined ? 'this login has no base URL' : `set ${plan.baseUrlVar}`);
      }
      if (!/^https?:\/\//i.test(baseUrl) || !URL.canParse(baseUrl))
        throw config('the base URL is not an http(s) address');

      let key = apiKey;
      for (let renewed = false; ; renewed = true) {
        let yielded = false;
        try {
          for await (const ev of runCall(wireCall(plan, req, { baseUrl, apiKey: key, model }), http, signal)) {
            yielded = true;
            yield ev;
          }
          return;
        } catch (e) {
          // A 401 before any reply: ask for a fresh key once and send the same request again with it.
          if (
            !(e instanceof ProviderError) ||
            e.options.status !== 401 ||
            yielded ||
            renewed ||
            hooks.renewKey === undefined
          )
            throw e;
          const fresh = await hooks.renewKey().catch(() => undefined);
          if (fresh === undefined || fresh === '' || fresh === key) throw e;
          key = fresh;
        }
      }
    },
  };
}

interface Resolved {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
}

function wireCall(plan: ProviderPlan, asked: ModelRequest, r: Resolved): WireCall {
  const target = targetOf(r.baseUrl, r.model);
  // `tool_choice: none` (the last step) goes to a first-party wire only: a compatible service may answer 400 to it.
  const req: ModelRequest = isFirstPartyHost(target) ? asked : { ...asked, toolChoice: 'auto' };
  switch (plan.wire) {
    case 'anthropic-messages': {
      const make = (cacheMarks: boolean): WireCall => {
        const b = buildAnthropic(req, { ...r, target, bearer: plan.keyVar.includes('AUTH_TOKEN'), cacheMarks });
        return {
          ...b,
          decoder: createAnthropicDecoder,
          // A compatible service that refuses `cache_control` gets the same request without the marks, once.
          ...(cacheMarks
            ? { fallback: (_s: number, body: string) => (/cache_control/i.test(body) ? make(false) : undefined) }
            : {}),
        };
      };
      return make(true);
    }
    case 'openai-chat': {
      const make = (streamOptions: boolean): WireCall => {
        const b = buildChat(req, { ...r, target, streamOptions });
        return {
          ...b,
          decoder: createChatDecoder,
          // Some servers answer 400 to `stream_options` (Freehand `_no_stream_options`): once more without it.
          ...(streamOptions
            ? { fallback: (_s: number, body: string) => (/stream_options/i.test(body) ? make(false) : undefined) }
            : {}),
        };
      };
      return make(true);
    }
    case 'openai-responses':
      return { ...buildResponses(req, r), decoder: createResponsesDecoder };
  }
}

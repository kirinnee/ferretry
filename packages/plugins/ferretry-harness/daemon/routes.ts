import {
  ApiError,
  decodeParameter,
  jsonResponse,
  type CallContext,
  type FerretId,
  type KernelPorts,
  type PlainApiResponse,
  type RedactionScope,
} from '@ferretry/kernel/contract';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { AcpApi, AcpRecord } from '@ferretry/plugin-acp/contract';
import type { AppRef } from '@ferretry/plugin-acp/contract';
import type { McpApi } from '@ferretry/plugin-mcp/contract';
import { MCP_SCREEN_CHANGED } from '@ferretry/plugin-mcp/contract';
import type { JsonValue } from '@ferretry/std';
import {
  APP_CALL_DEADLINE_MS,
  AppCallRequestSchema,
  HARNESS_KEYS,
  MAX_APP_CALL_BYTES,
  type HarnessKeyName,
} from '../contract/index.ts';
import { appOf, isFerretId, readStoredApp, SHA256, type AppRefusal } from './lib/apps.ts';
import { ferretryHomes } from './lib/home.ts';

const WINDOW = 5000;
/** The most an app's request body may be (a tool call's arguments, never a file). */
const MAX_APP_CALL_BODY_BYTES = 1024 * 1024;

const REFUSALS: Readonly<
  Record<AppRefusal, { readonly status: number; readonly code: string; readonly sentence: string }>
> = {
  missing: { status: 404, code: 'app_not_found', sentence: 'this ferret has no such app' },
  'too-large': { status: 413, code: 'app_too_large', sentence: 'the app is larger than an app may be' },
  mismatch: {
    status: 422,
    code: 'app_hash_mismatch',
    sentence: MCP_SCREEN_CHANGED,
  },
  'not-text': { status: 422, code: 'app_not_text', sentence: 'the stored app is not text, so it is not served' },
};

/** Headers on every answer that carries an app's bytes: data for the parent's frame, never a page of this origin. */
const DATA_HEADERS = {
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; sandbox",
  'content-disposition': 'attachment',
} as const;

const scrub = async (value: JsonValue, mask: (text: string) => Promise<string>): Promise<JsonValue> => {
  if (typeof value === 'string') return await mask(value);
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (const item of value) items.push(await scrub(item, mask));
    return items;
  }
  if (typeof value === 'object' && value !== null) {
    const fields: Array<[string, JsonValue]> = [];
    for (const [key, item] of Object.entries(value)) fields.push([await mask(key), await scrub(item, mask)]);
    return Object.fromEntries(fields);
  }
  return value;
};

/** The scope's sliced `textAsync` when it has one (the event loop gets a turn between slices), else its `text`. */
const asyncMask =
  (scope: RedactionScope) =>
  async (text: string): Promise<string> =>
    scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

const asJson = (value: unknown): JsonValue | undefined => {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? null : (JSON.parse(text) as JsonValue);
  } catch {
    return undefined;
  }
};

export interface RouteDeps {
  readonly mcp?: () => Pick<McpApi, 'allowScreen'> | undefined;
  readonly kernel: Pick<KernelPorts, 'roots' | 'redaction'>;
  readonly ferrets: () => Pick<FerretsApi, 'get'> | undefined;
  readonly acp: () => AcpApi | undefined;
}

/**
 * The two app routes. Both are a person's (`caller: 'person'`), `fleet.use`, and Gate admits neither a governed device that has not
 * unlocked nor a ferret before a line below runs. What they add:
 *
 * - The ferret is named in the path and must exist; an app is found only in THAT ferret's own home, hashed again on read (GET), and
 *   only a hash THAT ferret's own record names is called (POST). Another ferret's hash is a plain 404, so the route confirms
 *   nothing about what any other ferret holds.
 * - The caller never names a server or a session: the hash binds the server. This route sends the app RECORD's server beside the
 *   hash, and the agent refuses the call unless it is the server that served the app, so the server a consent sheet names is
 *   provably the one called. A `resources/read` is `ui://` only. The tool's `app` visibility is checked ONLY by the agent: this
 *   daemon has no tool list, so the route cannot check it (a gap the docs declare: the agent's own check is the only one). The
 *   request's own 120 s deadline (the ferret's ask for the person, then the 30 s call) and the 10 MB bound are enforced here as well.
 * - What leaves is masked by the kernel's redaction, key by key and value by value, and a failure of the agent is a fixed
 *   sentence, never the agent's own text.
 */
export function appRoutes(deps: RouteDeps) {
  const approved = async (ferretId: string, app: AppRef, html: string): Promise<void> => {
    let reason = 'Screen approval could not be checked. Review it in Settings › MCP.';
    try {
      const decision = await deps
        .mcp?.()
        ?.allowScreen?.({ ferretId, server: app.server, resourceUri: app.resourceUri, sha256: app.sha256, html });
      if (decision?.allowed === true) return;
      if (decision?.allowed === false) reason = decision.reason;
    } catch {
      /* A missing, broken or refusing policy never releases screen bytes or a tool call. */
    }
    throw new ApiError(409, reason, 'mcp_screen_refused');
  };
  const target = (call: CallContext): { readonly ferret: FerretId; readonly sha256: string } => {
    const raw = decodeParameter(call.params.get('ferretId') ?? '');
    const sha256 = decodeParameter(call.params.get('sha256') ?? '');
    if (raw === undefined || !isFerretId(raw)) throw new ApiError(400, 'that is not a ferret id', 'invalid_request');
    if (sha256 === undefined || !SHA256.test(sha256))
      throw new ApiError(400, 'an app is named by its lowercase SHA-256', 'invalid_request');
    return { ferret: raw as FerretId, sha256 };
  };
  /** The ferret must exist; the answer is the Ferretry harness it runs on, whose own home holds its apps. */
  const exists = async (ferret: FerretId): Promise<HarnessKeyName> => {
    const ferrets = deps.ferrets();
    if (ferrets === undefined) throw new ApiError(503, 'ferrets are not available here', 'plugin_unavailable');
    const record = await ferrets.get(ferret);
    if (record === undefined) throw new ApiError(404, 'no such ferret', 'not-found');
    const key = Object.values(HARNESS_KEYS).find(name => name === record.harness);
    if (key === undefined) throw new ApiError(404, REFUSALS.missing.sentence, REFUSALS.missing.code);
    return key;
  };
  const recordsOf = async (ferret: string): Promise<readonly AcpRecord[]> =>
    (await deps.acp()?.records(ferret, WINDOW)) ?? [];
  return {
    'GET /v1/ferrets/:ferretId/apps/:sha256': async (call: CallContext): Promise<PlainApiResponse> => {
      const { ferret, sha256 } = target(call);
      const key = await exists(ferret);
      const read = await readStoredApp(ferretryHomes(deps.kernel, key).root(ferret), sha256);
      if (!read.ok) {
        const refusal = REFUSALS[read.refusal];
        throw new ApiError(refusal.status, refusal.sentence, refusal.code);
      }
      // The digest of the config of the server that served this app, from THIS ferret's own record of it (absent when the
      // agent did not write one); a grant is keyed on it.
      const app = appOf(await recordsOf(ferret), sha256);
      if (app === undefined) throw new ApiError(404, REFUSALS.missing.sentence, REFUSALS.missing.code);
      await approved(ferret, app, read.html);
      const { serverDigest } = app;
      return jsonResponse(
        serverDigest === undefined ? { html: read.html } : { html: read.html, serverDigest },
        200,
        DATA_HEADERS,
      );
    },
    'POST /v1/ferrets/:ferretId/apps/:sha256/call': async (call: CallContext): Promise<PlainApiResponse> => {
      const { ferret, sha256 } = target(call);
      let text: string;
      try {
        text = await call.request.text(MAX_APP_CALL_BODY_BYTES);
      } catch {
        throw new ApiError(413, 'the call is larger than an app may send', 'app_call_too_large');
      }
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new ApiError(400, 'the call is not JSON', 'invalid_request');
      }
      const parsed = AppCallRequestSchema.safeParse(body);
      if (!parsed.success) throw new ApiError(400, 'the call is not one an app may make', 'invalid_request');
      const request = parsed.data;
      const key = await exists(ferret);
      const app = appOf(await recordsOf(ferret), sha256);
      if (app === undefined) throw new ApiError(404, REFUSALS.missing.sentence, REFUSALS.missing.code);
      const read = await readStoredApp(ferretryHomes(deps.kernel, key).root(ferret), sha256);
      if (!read.ok) {
        const refusal = REFUSALS[read.refusal];
        throw new ApiError(refusal.status, refusal.sentence, refusal.code);
      }
      await approved(ferret, app, read.html);
      const acp = deps.acp();
      if (acp?.request === undefined)
        throw new ApiError(503, 'this ferret’s agent cannot take an app’s calls here', 'app_calls_unavailable');
      const answered = await acp.request(
        ferret,
        '_ferretry/app_call',
        // The server is the app record's, never the caller's; the agent checks it equals the server that served the app.
        { sha256, server: app.server, method: request.method, params: request.params },
        APP_CALL_DEADLINE_MS,
      );
      if (!answered.ok) {
        if (answered.error.code === -32601)
          throw new ApiError(501, 'this ferret’s agent does not take app calls', 'app_calls_unsupported');
        throw new ApiError(502, 'the app’s call did not come back', 'app_call_failed');
      }
      const result = asJson(answered.value);
      if (result === undefined || JSON.stringify(result).length > MAX_APP_CALL_BYTES)
        throw new ApiError(502, 'the app’s answer was too large to pass on', 'app_call_too_large');
      return await deps.kernel.redaction.read(async scope => {
        const text = asyncMask(scope);
        return jsonResponse(
          {
            result: await scrub(result, text),
            // The tool's name (one the MCP server accepted), for the audit row; never its arguments.
            ...(request.method === 'tools/call' ? { tool: await text(request.params.name) } : {}),
          },
          200,
          DATA_HEADERS,
        );
      });
    },
  };
}

import { ferretOf, STEP_UP_REQUIRED_CODE, type StepUpRequiredBody } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type ApiResponse,
  bytesResponse,
  type CallContext,
  decodeParameter,
  errorResponse,
  jsonResponse,
  parseBody,
} from '@ferretry/kernel/contract';
import {
  AddedPluginListSchema,
  APPROVE_PLUGIN,
  AddedPluginViewSchema,
  DecisionRequestSchema,
  isSecurityPath,
  NewPluginAnswerSchema,
  NewPluginRequestSchema,
  PLUGIN_ERROR_CODES,
  PluginHostIdSchema,
  PluginListSchema,
  PluginLogsSchema,
  PluginReviewSchema,
} from '../../contract/index.ts';
import { answeredHeaders, proxyRequest } from './proxy.ts';
import { PluginHostError, type PluginHost } from './service.ts';
import { NotRunningError } from './supervisor.ts';

/** The one answer a client half is served with: its hash is its address, so it never changes. */
const IMMUTABLE = 'public, max-age=31536000, immutable';
/** The most a request body to a plugin's route may be. */
const MAX_PROXY_BODY = 4 * 1024 * 1024;
const CLIENT_FILE = /^([0-9a-f]{64})\.js$/u;

const idOf = (call: CallContext): string => {
  const parsed = PluginHostIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
  if (!parsed.success) throw new ApiError(404, 'there is no such plugin', PLUGIN_ERROR_CODES.notFound);
  return parsed.data;
};

/** The 403 that names the act to confirm: a plugin runs with the owner's rights, so each yes is its own passkey. */
const approvalProofDemand = (): ApiResponse =>
  jsonResponse(
    {
      error: 'approving a plugin needs a passkey confirmation for this one version, from a paired device',
      code: STEP_UP_REQUIRED_CODE,
      demand: { capability: 'fleet', axis: 'configure', act: APPROVE_PLUGIN },
    } satisfies StepUpRequiredBody,
    403,
  );

/** Plugin Host's refusals, in the person's words. */
async function answered(work: () => Promise<ApiResponse>): Promise<ApiResponse> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof PluginHostError) return errorResponse(error.status, error.message, error.code);
    throw error;
  }
}

/** The routes declared in `manifest.ts`, by key. */
export function pluginHostRoutes(host: PluginHost) {
  const proxy = async (call: CallContext): Promise<ApiResponse> => {
    const plugin = call.params.get('pluginId') ?? '';
    // The body is read only for a call an approved, running plugin declared: anything else is 404 before a byte is read.
    const body = async (): Promise<string | undefined> =>
      call.request.method === 'GET' || call.request.method === 'HEAD'
        ? undefined
        : await call.request.text(MAX_PROXY_BODY);
    try {
      const answer = await host.proxy(
        plugin,
        proxyRequest({
          method: call.request.method,
          path: call.request.path,
          query: call.request.query,
          headers: call.request.headers,
          body: undefined,
        }),
        body,
      );
      if (answer === undefined) return errorResponse(404, 'not found', 'not_found');
      return { status: answer.status, headers: answeredHeaders(answer), body: answer.body };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof NotRunningError) return errorResponse(503, error.message, PLUGIN_ERROR_CODES.notRunning);
      return errorResponse(502, 'the plugin did not answer', 'plugin_failed');
    }
  };
  return {
    'GET /v1/plugins/list': async (): Promise<ApiResponse> => jsonResponse(PluginListSchema.parse(await host.list())),

    'GET /v1/plugins/:id/client/:file': async (call: CallContext): Promise<ApiResponse> => {
      const id = idOf(call);
      const file = CLIENT_FILE.exec(decodeParameter(call.params.get('file') ?? '') ?? '');
      const bytes = file === null || isSecurityPath(id) ? undefined : host.clientHalf(id, file[1] as string);
      if (bytes === undefined)
        return errorResponse(404, 'there is no such client half', PLUGIN_ERROR_CODES.clientNotFound);
      return bytesResponse(bytes, 'text/javascript; charset=utf-8', 200, {
        'cache-control': IMMUTABLE,
        'x-content-type-options': 'nosniff',
      });
    },

    'GET /v1/plugins/added': async (): Promise<ApiResponse> =>
      jsonResponse(AddedPluginListSchema.parse({ plugins: await host.views() })),

    'POST /v1/plugins/added': async (call: CallContext): Promise<ApiResponse> =>
      await answered(async () => {
        const request = await parseBody(call.request, NewPluginRequestSchema);
        const files = await host.create(request.id, request.shape);
        host.noteWriter(request.id, ferretOf(call));
        void host.scan();
        return jsonResponse(
          NewPluginAnswerSchema.parse({ id: request.id, folder: `plugins/${request.id}`, files }),
          201,
        );
      }),

    'GET /v1/plugins/added/:id': async (call: CallContext): Promise<ApiResponse> =>
      await answered(async () => jsonResponse(AddedPluginViewSchema.parse(await host.view(idOf(call))))),

    'GET /v1/plugins/added/:id/review': async (call: CallContext): Promise<ApiResponse> =>
      await answered(async () => jsonResponse(PluginReviewSchema.parse(await host.review(idOf(call))))),

    'GET /v1/plugins/added/:id/logs': async (call: CallContext): Promise<ApiResponse> => {
      const id = idOf(call);
      return jsonResponse(PluginLogsSchema.parse({ id, lines: host.logs(id) }));
    },

    'POST /v1/plugins/added/:id/approve': async (call: CallContext): Promise<ApiResponse> =>
      await answered(async () => {
        const { hash } = await parseBody(call.request, DecisionRequestSchema);
        const id = idOf(call);
        // EVERY CALLER proves it (owner ruling 2026-12-17): no `governance` read, so the machine's token skips nothing, and
        // the proof is taken before anything is built or run. It is bound to this plugin and the hash the person read.
        const subject = `${id}@${hash}` as const;
        if (call.claimFreshStepUp?.(APPROVE_PLUGIN, subject) !== true) return approvalProofDemand();
        return jsonResponse(AddedPluginViewSchema.parse(await host.approve(id, hash)));
      }),

    'POST /v1/plugins/added/:id/reject': async (call: CallContext): Promise<ApiResponse> =>
      await answered(async () => {
        const { hash } = await parseBody(call.request, DecisionRequestSchema);
        return jsonResponse(AddedPluginViewSchema.parse(await host.reject(idOf(call), hash)));
      }),

    'DELETE /v1/plugins/added/:id': async (call: CallContext): Promise<ApiResponse> =>
      await answered(async () => {
        await host.remove(idOf(call));
        return jsonResponse({ removed: true });
      }),

    'GET /v1/:pluginId/*rest': proxy,
    'POST /v1/:pluginId/*rest': proxy,
    'PUT /v1/:pluginId/*rest': proxy,
    'PATCH /v1/:pluginId/*rest': proxy,
    'DELETE /v1/:pluginId/*rest': proxy,
  };
}

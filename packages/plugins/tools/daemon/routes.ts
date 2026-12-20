/**
 * The `/v1/tools` routes: thin. Each parses its input at the edge (a typo is a 400) and hands it to the service, which owns the
 * rules; a refusal is the service's own sentence with its own status.
 */
import { ferretOf } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type ApiResponse,
  type CallContext,
  decodeParameter,
  jsonResponse,
  queryValue,
  REQUEST_ID_HEADER,
} from '@ferretry/kernel/contract';
import type { ZodType } from 'zod';
import {
  InstallNameSchema,
  isToolHeld,
  ToolAddRequestSchema,
  ToolApprovalSchema,
  ToolNameSchema,
  ToolPackageFilesSchema,
  ToolNeedAnswerSchema,
  ToolNeedRequestSchema,
  type ToolNeedRow,
  ToolNeedsAnswerSchema,
  ToolRunAnswerSchema,
  ToolRunRequestSchema,
  ToolSearchAnswerSchema,
  ToolSearchQuerySchema,
  ToolUndoRequestSchema,
  ToolUpdateRequestSchema,
  ToolUpdatesAnswerSchema,
  ToolUseRequestSchema,
} from '../contract/index.ts';
import { ToolsRefused } from './lib/ports.ts';
import type { PackageSearch } from './lib/package-search.ts';
import type { ToolNeedService } from './lib/need-service.ts';
import type { ToolRunService } from './lib/run-service.ts';
import type { ToolsService } from './lib/service.ts';
import type { ToolUpdates } from './lib/update/updates.ts';

async function body<T>(call: Pick<CallContext, 'request'>, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    const text = await call.request.text();
    raw = text === '' ? {} : JSON.parse(text);
  } catch {
    throw new ApiError(400, 'the request body is not JSON', 'invalid');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ApiError(
      400,
      `the request body is not usable: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
      'invalid',
    );
  }
  return parsed.data;
}

/** A path name the schema accepts, or a 400 that names the part. */
function named<T>(call: Pick<CallContext, 'params'>, key: string, schema: ZodType<T>): T {
  const parsed = schema.safeParse(decodeParameter(call.params.get(key) ?? ''));
  if (!parsed.success) throw new ApiError(400, `the ${key} in the path is not usable`, 'invalid');
  return parsed.data;
}

const CODES = { 400: 'invalid', 404: 'not-found', 409: 'conflict', 503: 'unavailable' } as const;

/** A service refusal as its response; anything else is the defect it is. A change the writer HELD for the owner answers 202: kept, not done. */
async function answer(work: () => Promise<object>): Promise<ApiResponse> {
  try {
    const result = await work();
    return jsonResponse(result, isToolHeld(result) ? 202 : 200);
  } catch (error) {
    if (error instanceof ToolsRefused) throw new ApiError(error.status, error.message, CODES[error.status]);
    throw error;
  }
}

const projectQuery = (call: Pick<CallContext, 'request'>): string | undefined => {
  const value = queryValue(call.request, 'project');
  return value === undefined || value === '' ? undefined : value;
};

export function toolRoutes(
  service: ToolsService,
  runs: Pick<ToolRunService, 'run'>,
  needs: Pick<ToolNeedService, 'need'>,
  search: Pick<PackageSearch, 'search'>,
  waiting: () => Promise<readonly ToolNeedRow[]>,
  updates: Pick<ToolUpdates, 'rows' | 'offered' | 'update' | 'undo'>,
) {
  return {
    'GET /v1/tools/updates': async (call: CallContext) =>
      await answer(async () => {
        const only = queryValue(call.request, 'tool');
        return ToolUpdatesAnswerSchema.parse(await updates.rows(projectQuery(call), only === '' ? undefined : only));
      }),
    /** `?tool=&project=`: what an update would change, whole, so it can be read before it is approved. */
    'GET /v1/tools/update-offer': async (call: CallContext) =>
      await answer(async () => {
        const tool = ToolNameSchema.safeParse(queryValue(call.request, 'tool'));
        if (!tool.success) throw new ApiError(400, 'name the tool', 'invalid');
        return ToolApprovalSchema.parse(await updates.offered(tool.data, projectQuery(call)));
      }),
    'POST /v1/tools/update': async (call: CallContext) =>
      await answer(async () => await updates.update(await body(call, ToolUpdateRequestSchema))),
    'POST /v1/tools/undo': async (call: CallContext) =>
      await answer(async () => await updates.undo(await body(call, ToolUndoRequestSchema))),
    'GET /v1/tools': async (call: CallContext) => await answer(async () => await service.list(projectQuery(call))),
    /** `?q=words&limit=n&system=…`: the Nix channel's package list, searched here. A query that does not check is a 400. */
    'GET /v1/tools/search': async (call: CallContext) => {
      const limit = queryValue(call.request, 'limit');
      const system = queryValue(call.request, 'system');
      const parsed = ToolSearchQuerySchema.safeParse({
        q: queryValue(call.request, 'q') ?? '',
        ...(limit === undefined || limit === '' ? {} : { limit: Number(limit) }),
        ...(system === undefined || system === '' ? {} : { system }),
      });
      if (!parsed.success)
        throw new ApiError(400, 'the search is not usable: give q (words), and limit as a number up to 50', 'invalid');
      return jsonResponse(ToolSearchAnswerSchema.parse(await search.search(parsed.data)));
    },
    'GET /v1/tools/needs': async () => jsonResponse(ToolNeedsAnswerSchema.parse({ needs: await waiting() })),
    'GET /v1/tools/sign-ins': async () => await answer(async () => ({ rows: await service.signInRows() })),
    'GET /v1/tools/:tool/package': async (call: CallContext) =>
      await answer(async () =>
        ToolPackageFilesSchema.parse(
          await service.packageFiles(named(call, 'tool', ToolNameSchema), projectQuery(call)),
        ),
      ),
    'GET /v1/tools/:tool': async (call: CallContext) =>
      await answer(async () => await service.show(named(call, 'tool', ToolNameSchema), projectQuery(call))),
    'POST /v1/tools/installs': async (call: CallContext) =>
      await answer(async () => await service.add(await body(call, ToolAddRequestSchema))),
    /** A refusal is a 200 `{refused}`: a sentence for the caller to print, like `fy gh`. A ferret is known from its own credential, never from the body. */
    'POST /v1/tools/run': async (call: CallContext) => {
      const ferret = ferretOf(call);
      const request = await body(call, ToolRunRequestSchema);
      const id = call.request.headers.get(REQUEST_ID_HEADER);
      return jsonResponse(
        ToolRunAnswerSchema.parse(await runs.run(ferret === undefined ? {} : { ferret }, request, id ?? undefined)),
      );
    },
    /** A ferret is known from its own credential, never from the body; a refusal is a 200 `{refused}` the CLI prints. */
    'POST /v1/tools/need': async (call: CallContext) =>
      jsonResponse(
        ToolNeedAnswerSchema.parse(await needs.need(ferretOf(call), await body(call, ToolNeedRequestSchema))),
      ),
    'POST /v1/tools/use': async (call: CallContext) =>
      await answer(async () => await service.use(await body(call, ToolUseRequestSchema))),
    'DELETE /v1/tools/installs/:tool/:install': async (call: CallContext) =>
      await answer(
        async () =>
          await service.remove(
            named(call, 'tool', ToolNameSchema),
            named(call, 'install', InstallNameSchema),
            projectQuery(call),
          ),
      ),
  };
}

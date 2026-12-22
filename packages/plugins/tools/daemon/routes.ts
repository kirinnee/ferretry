/** The JSON routes over Tools' services: the shared rows own body parsing and path decoding. */
import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, jsonResponse, queryValue, REQUEST_ID_HEADER } from '@ferretry/kernel/contract';
import { rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import {
  InstallNameSchema,
  isToolHeld,
  ToolNameSchema,
  type ToolNeedRow,
  ToolSearchQuerySchema,
  ToolsEndpoints,
} from '../contract/index.ts';
import { ToolsRefused } from './lib/ports.ts';
import type { PackageSearch } from './lib/package-search.ts';
import type { ToolNeedService } from './lib/need-service.ts';
import type { ToolRunService } from './lib/run-service.ts';
import type { ToolsService } from './lib/service.ts';
import type { ToolUpdates } from './lib/update/updates.ts';

/** Decoding a path segment does not make it a tool or install name: keep the domain's stricter spelling. */
function name(value: string, part: 'tool' | 'install'): string {
  const parsed = (part === 'tool' ? ToolNameSchema : InstallNameSchema).safeParse(value);
  if (!parsed.success) throw new ApiError(400, `the ${part} in the path is not usable`, 'invalid');
  return parsed.data;
}

const CODES = { 400: 'invalid', 404: 'not-found', 409: 'conflict', 503: 'unavailable' } as const;

/** A write held by the writer is kept, not done: it answers 202 with its own sentence. */
async function written<Result extends object>(work: Promise<Result>) {
  const result = await work;
  return isToolHeld(result) ? rawAnswer(jsonResponse(result, 202)) : result;
}

const projectQuery = (call: Pick<CallContext, 'request'>): string | undefined => {
  const value = queryValue(call.request, 'project');
  return value === undefined || value === '' ? undefined : value;
};

/** These reads and runs have always surfaced unexpected service errors unchanged. */
const plain = new Set<string>([
  ToolsEndpoints.search.key,
  ToolsEndpoints.needs.key,
  ToolsEndpoints.run.key,
  ToolsEndpoints.need.key,
]);

export function toolRoutes(
  service: ToolsService,
  runs: Pick<ToolRunService, 'run'>,
  needs: Pick<ToolNeedService, 'need'>,
  search: Pick<PackageSearch, 'search'>,
  waiting: () => Promise<readonly ToolNeedRow[]>,
  updates: Pick<ToolUpdates, 'rows' | 'offered' | 'update' | 'undo'>,
) {
  return serveEndpoints(
    ToolsEndpoints,
    {
      updates: async ({ call }) => {
        const only = queryValue(call.request, 'tool');
        return ToolsEndpoints.updates.response.parse(
          await updates.rows(projectQuery(call), only === '' ? undefined : only),
        );
      },
      offer: async ({ call }) => {
        const tool = ToolNameSchema.safeParse(queryValue(call.request, 'tool'));
        if (!tool.success) throw new ApiError(400, 'name the tool', 'invalid');
        return ToolsEndpoints.offer.response.parse(await updates.offered(tool.data, projectQuery(call)));
      },
      update: async ({ body }) => await written(updates.update(body)),
      undo: async ({ body }) => await written(updates.undo(body)),
      list: async ({ call }) => await service.list(projectQuery(call)),
      // read-scoped: none — public Nix package names and descriptions; no secret value is read or shown
      search: async ({ call }) => {
        const limit = queryValue(call.request, 'limit');
        const system = queryValue(call.request, 'system');
        const parsed = ToolSearchQuerySchema.safeParse({
          q: queryValue(call.request, 'q') ?? '',
          ...(limit === undefined || limit === '' ? {} : { limit: Number(limit) }),
          ...(system === undefined || system === '' ? {} : { system }),
        });
        if (!parsed.success)
          throw new ApiError(
            400,
            'the search is not usable: give q (words), and limit as a number up to 50',
            'invalid',
          );
        return ToolsEndpoints.search.response.parse(await search.search(parsed.data));
      },
      needs: async () => ToolsEndpoints.needs.response.parse({ needs: await waiting() }),
      signIns: async () => ({ rows: [...(await service.signInRows())] }),
      package: async ({ call, params }) => {
        const tool = name(params.tool, 'tool');
        return ToolsEndpoints.package.response.parse(await service.packageFiles(tool, projectQuery(call)));
      },
      show: async ({ call, params }) => {
        const tool = name(params.tool, 'tool');
        return await service.show(tool, projectQuery(call));
      },
      add: async ({ body }) => await written(service.add(body)),
      // Refusals remain 200 {refused}. The ferret and request id come from the admitted call, never its body.
      run: async ({ call, body }) => {
        const ferret = ferretOf(call);
        const id = call.request.headers.get(REQUEST_ID_HEADER);
        return ToolsEndpoints.run.response.parse(
          await runs.run(ferret === undefined ? {} : { ferret }, body, id ?? undefined),
        );
      },
      need: async ({ call, body }) => ToolsEndpoints.need.response.parse(await needs.need(ferretOf(call), body)),
      use: async ({ body }) => await written(service.use(body)),
      remove: async ({ call, params }) => {
        const tool = name(params.tool, 'tool');
        const install = name(params.install, 'install');
        return await written(service.remove(tool, install, projectQuery(call)));
      },
    },
    (error, route) =>
      error instanceof ToolsRefused && !plain.has(route)
        ? new ApiError(error.status, error.message, CODES[error.status])
        : error,
  );
}

import { parseBody } from '../../contract/body.ts';
import { ApiError, type ApiRequest, jsonResponse } from '../../contract/http.ts';
import type { RouteHandler } from '../../contract/route.ts';
import { PurgeAskSchema, type RetentionDueView, type RetentionPurgeView } from '../../contract/index.ts';
import { purgeAgeMs, RetentionBusyError, type RetentionRunner } from './runner.ts';

/** What the retention routes act through: the runner, and the one place a purge that deleted something is told. */
export interface RetentionRouteSources {
  readonly runner: () => RetentionRunner;
}

const PURGE_BODY_MAX = 1024;

function asked(request: ApiRequest): { kind: string | undefined; ageMs: number } {
  for (const [name] of request.query) {
    if (name !== 'kind' && name !== 'olderThan')
      throw new ApiError(400, `unknown parameter ${name}`, 'unknown_parameter');
  }
  const kind = request.query.get('kind')?.[0];
  const text = request.query.get('olderThan')?.[0];
  const ageMs = purgeAgeMs(text);
  if (ageMs === undefined)
    throw new ApiError(400, 'olderThan is an age like 30d or 72h, or 0 for everything archived', 'invalid_age');
  return { kind, ageMs };
}

/** `GET /v1/retention/due` (the dry run) and `POST /v1/retention/purge` (the delete). Descriptors are in `plugin.ts`. */
export function retentionRoutes(sources: RetentionRouteSources): {
  readonly 'GET /v1/retention/due': RouteHandler;
  readonly 'POST /v1/retention/purge': RouteHandler;
} {
  return {
    'GET /v1/retention/due': async call => {
      const { kind, ageMs } = asked(call.request);
      const reports = await sources.runner().dueForPurge(kind, ageMs);
      if (kind !== undefined && reports.length === 0)
        throw new ApiError(404, `no plugin offers retention for ${kind}`, 'unknown_kind');
      return jsonResponse({
        kinds: reports.map(report => ({
          kind: report.kind,
          items: report.items.map(item => ({ id: item.id, due: item.due as string })),
          more: report.more,
        })),
      } satisfies RetentionDueView);
    },
    'POST /v1/retention/purge': async call => {
      const body = await parseBody(call.request, PurgeAskSchema, { maxBytes: PURGE_BODY_MAX });
      const ageMs = purgeAgeMs(body.olderThan);
      if (ageMs === undefined) throw new ApiError(400, 'olderThan is an age like 30d or 72h', 'invalid_age');
      try {
        const reports = await sources.runner().purge(body.kind, ageMs);
        if (body.kind !== undefined && reports.length === 0)
          throw new ApiError(404, `no plugin offers retention for ${body.kind}`, 'unknown_kind');
        return jsonResponse({
          kinds: reports.map(report => ({
            kind: report.kind,
            deleted: report.deleted,
            gone: report.gone,
            skipped: [...report.skipped],
            more: report.more,
          })),
        } satisfies RetentionPurgeView);
      } catch (error) {
        if (error instanceof RetentionBusyError) throw new ApiError(409, error.message, 'retention_busy');
        throw error;
      }
    },
  };
}

import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  parseBody,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  PULLS_CODES,
  WEBHOOK_ROUTE,
  WebhookOverviewSchema,
  WebhookSwitchSchema,
  WatchProjectIdSchema,
} from '../../../contract/index.ts';
import { parseRepoSegment } from '../../../contract/repo-segment.ts';
import type { WebhookReceiver } from './receiver.ts';
import type { WebhookService } from './service.ts';

/**
 * `GET /v1/pulls/webhook` (what each repository's switch says), `PUT /v1/pulls/webhook/:project/:repo` (turn Instant
 * updates on or off) and the ONE public route a delivery arrives on. The public route is handled by the receiver and
 * reaches nothing else.
 */
export function webhookRoutes(service: WebhookService, receiver: WebhookReceiver) {
  return {
    'GET /v1/pulls/webhook': async () => jsonResponse(WebhookOverviewSchema.parse(await service.overview())),
    'PUT /v1/pulls/webhook/:project/:repo': async (call: CallContext) => {
      const project = WatchProjectIdSchema.safeParse(decodeParameter(call.params.get('project') ?? ''));
      const repo = parseRepoSegment(decodeParameter(call.params.get('repo') ?? '') ?? '');
      if (!project.success || repo === undefined) throw new ApiError(404, 'no such repository', PULLS_CODES.notFound);
      const body = await parseBody(call.request, WebhookSwitchSchema, { maxBytes: 1024 });
      const status = body.enabled
        ? await service.enable(project.data, repo.owner, repo.name)
        : await service.disable(project.data, repo.owner, repo.name);
      return jsonResponse(status);
    },
    [WEBHOOK_ROUTE]: async (call: CallContext) => await receiver.handle(call),
  } satisfies Record<string, RouteHandler>;
}

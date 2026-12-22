import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { PULLS_CODES, WEBHOOK_ROUTE, WebhookEndpoints, WatchProjectIdSchema } from '../../../contract/index.ts';
import { parseRepoSegment } from '../../../contract/repo-segment.ts';
import type { WebhookReceiver } from './receiver.ts';
import type { WebhookService } from './service.ts';

/**
 * `GET /v1/pulls/webhook` (what each repository's switch says), `PUT /v1/pulls/webhook/:project/:repo` (turn Instant
 * updates on or off) and the ONE public route a delivery arrives on. The public route is handled by the receiver and
 * reaches nothing else: it reads raw bytes and checks a signature, so it is not a row.
 */
export function webhookRoutes(service: WebhookService, receiver: WebhookReceiver) {
  return {
    ...serveEndpoints(WebhookEndpoints, {
      webhooks: async () => await service.overview(),
      switchWebhook: async ({ params, body }) => {
        const project = WatchProjectIdSchema.safeParse(params.project);
        const repo = parseRepoSegment(params.repo);
        if (!project.success || repo === undefined) throw new ApiError(404, 'no such repository', PULLS_CODES.notFound);
        return body.enabled
          ? await service.enable(project.data, repo.owner, repo.name)
          : await service.disable(project.data, repo.owner, repo.name);
      },
    }),
    [WEBHOOK_ROUTE]: async (call: CallContext) => await receiver.handle(call),
  };
}

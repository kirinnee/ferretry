import { jsonResponse } from '@ferretry/kernel/contract';
import type { FeedService } from './service.ts';

/**
 * `GET /v1/feed` and `POST /v1/feed/refresh`. Refresh awaits the shared read, so what it answers is what that read
 * found; a read that ends badly is still a 200 whose status carries the sentence, because the daemon did what was asked.
 */
export function feedRoutes(service: FeedService) {
  return {
    'GET /v1/feed': async () => jsonResponse(await service.view()),
    'POST /v1/feed/refresh': async () => {
      await service.refresh();
      return jsonResponse(await service.view());
    },
  };
}

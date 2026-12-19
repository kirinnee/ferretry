import type { RouteHandler } from '@ferretry/kernel/contract';
import type { PullsServices } from '../../routes.ts';
import { contentRoute } from './content-route.ts';
import { filesRoute } from './routes.ts';

/** The files route (r9 E5) and the Markdown content route (P13). */
export const filesRoutes = (
  services: PullsServices,
): Readonly<
  Record<'GET /v1/pulls/:project/:repo/:number/files' | 'GET /v1/pulls/:project/:repo/:number/content', RouteHandler>
> => ({
  'GET /v1/pulls/:project/:repo/:number/files': filesRoute(services),
  'GET /v1/pulls/:project/:repo/:number/content': contentRoute(services),
});

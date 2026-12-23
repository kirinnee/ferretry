/** SCRATCH (not for merge): the Settings shell scene over a machine that is AWAY: it answers the plugin list, health and grants, and nothing else, ever. The real Voice, Terminals and Layouts pages. */
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';

const ANSWERED = new Set(['/v1/plugins', '/v1/health', '/v1/grants']);
const answer = (request: TransportRequest): Promise<TransportAnswer> | undefined =>
  ANSWERED.has(request.path.split('?')[0] ?? '') ? undefined : new Promise(() => undefined);

(globalThis as { __FY_SCENE__?: unknown }).__FY_SCENE__ = { real: ['voice', 'terminals', 'layouts'], answer };
await import('./settings-shell-scene.tsx');

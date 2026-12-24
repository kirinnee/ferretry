/** SCRATCH (not for merge): the Settings shell scene over a machine that is AWAY until the picture says it is back. Made-up values only. */
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { json } from '../../unit/client/fixtures.ts';

const ANSWERED = new Set(['/v1/plugins', '/v1/health', '/v1/grants']);
let away = true;
const LIMITS = {
  switchedOn: true,
  enforcement: 'cgroups',
  file: 'limits.yaml',
  lines: ['ferrets together may use 56 GB of memory'],
  warnings: [],
};
const row = (id: string, name: string, folder: string) => ({
  id,
  name,
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  runtime: 'claude-main',
  folder,
  state: 'idle',
  createdAt: '2026-01-01T00:00:00.000Z',
  stateAt: '2026-01-01T00:00:00.000Z',
});
const answer = (request: TransportRequest): Promise<TransportAnswer> | TransportAnswer | undefined => {
  const path = request.path.split('?')[0] ?? '';
  if (ANSWERED.has(path)) return undefined;
  if (away) return new Promise(() => undefined);
  if (path === '/v1/cgroups/config') return json(LIMITS);
  if (path === '/v1/ferrets')
    return json([row('f-nadia', 'nadia', '/home/example/garden'), row('f-omar', 'omar', '/home/example/harbour')]);
  return undefined;
};

(globalThis as { __FY_SCENE__?: unknown }).__FY_SCENE__ = { real: ['ferrets', 'terminals'], answer };
(globalThis as { __FY_BACK__?: unknown }).__FY_BACK__ = {
  come: (): void => {
    away = false;
    (globalThis as { __FY_SCENE_TRANSPORT__?: { openFeed: () => void } }).__FY_SCENE_TRANSPORT__?.openFeed();
  },
};
await import('./settings-shell-scene.tsx');

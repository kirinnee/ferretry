/** Work-3 pictures: the two Loops ask cards over a fake client, invented values only. ?state=a..g &theme=studio-light|studio-dark */
import { createRoot } from 'react-dom/client';
import { loopsAskRenderer } from '../../../app/features/ask-cards/renderer.tsx';
import { heldAskKey, watchAskKey } from '../../../contract/ask-keys.ts';
import { taskView } from '../../support/task-view.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'a';

const DIGEST = 'a1'.repeat(32);
const HOLD = 'loops.trip:F12:g1:3';
const refused = (status: number, words: string) => Object.assign(new Error(words), { status });

const watchRow = (extra: Record<string, unknown> = {}, target = 'sort pine-ledger --quiet') => ({
  task: 'F12',
  state: 'active',
  approval: 'pending',
  digest: DIGEST,
  lead: 'mvudnuly-ec442385',
  creator: 'mvudnuly-ec442385',
  folder: '/srv/example/pine-ridge',
  spec: {
    probe: { kind: 'command', target, timeoutSec: 20 },
    everySec: 300,
    window: { until: '2026-12-24T18:00:00.000Z' },
    rules: [{ kind: 'exit-nonzero' }],
    wake: ':maple',
    decisionApi: false,
    modelFilter: false,
  },
  stats: { checks: 0, wakes: 0, quietRun: 0, startedAt: '2026-12-23T18:00:00.000Z', failuresInARow: 0 },
  brokenReported: false,
  window: { state: 'running', canProve: true },
  recent: [],
  ...extra,
});

const heldTask = () =>
  taskView('F12', {
    title: 'Sort the pine ledger',
    work: {
      kind: 'make',
      stage: 'stalled',
      ownerHold: { by: 'rounds', ask: HOLD, since: '2026-12-23T17:00:00.000Z', words: 'three rounds ended with the same open finding' },
    },
  });

let taskReads = 0;
const handlers: Record<string, () => unknown> = {
  'GET /v1/watches/:task': () => {
    if (state === 'b') return watchRow({ approval: 'approved', folder: undefined });
    if (state === 'c') throw refused(500, 'The daemon did not answer the read of this watch.');
    if (state === 'g') return watchRow({}, 'sort\u202Eecho\u200B x');
    return watchRow();
  },
  'GET /v1/board/tasks/:taskId': () => {
    taskReads += 1;
    // e, f: the first read draws the card; every read after a press fails, so the unreadable card shows.
    if ((state === 'e' || state === 'f') && taskReads > 1) throw refused(500, 'the board is busy');
    return { task: heldTask() };
  },
  'POST /v1/board/tasks/:taskId/hold': () => {
    if (state === 'f') throw new Error('network down');
    return {};
  },
};
const client = {
  call: async (route: string) => {
    const handler = handlers[route];
    if (handler === undefined) throw refused(404, `no ${route}`);
    return handler() as never;
  },
};

const Card = loopsAskRenderer(client as never);
const key = state === 'd' || state === 'e' || state === 'f' ? heldAskKey('F12', 1, 3) : watchAskKey('F12', DIGEST);
createRoot(document.getElementById('root') as HTMLElement).render(
  <main style={{ padding: 16, maxWidth: 720, margin: '0 auto' }}>
    <Card value={{ raiseKey: key, subject: 'x', ask: 'A5' }} />
  </main>,
);

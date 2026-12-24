/** Throwaway scene: the held-change card with a warning beside Allow (invented values). ?theme=studio-light|studio-dark */
import { createRoot } from 'react-dom/client';
import { HeldChangeCard } from '../../../../app/config-files/held-change-request.tsx';
import type { KernelClient } from '../../../../app/lib/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const noop = () => undefined;
const client = { call: async () => ({}) } as unknown as KernelClient;
const pending = {
  path: 'lessons.yaml',
  etag: 'etag-1',
  changes: ['the lesson miners one run may start goes up from 2 to 5'],
  madeByLine: 'Made by the ferret :wren (named by its session credential).',
};
const warnings = [
  {
    severity: 'warning' as const,
    path: 'lessons.yaml',
    message:
      'Not in effect yet, so a change does nothing: how many lesson miners one run may start (maxMinersPerRun). What limits a scan today: how many ferrets one run reads (maxFerretsPerRun) and how many go into one batch (batchSize).',
    fix: 'They change nothing today, so do not rely on them. Nothing else needs doing; take them out if you do not want this reminder.',
  },
];
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main data-scene-ready="" style={{ padding: 16, maxWidth: 560 }}>
      <HeldChangeCard client={client} pending={pending} warnings={warnings} onDone={noop} onRefresh={noop} />
    </main>,
  );

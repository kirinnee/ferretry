/**
 * The browser entry for the Queue tab of a ferret: the REAL `QueueTabView` (and, for the "before" shot, the old
 * `QueuePageView` over the same rows) over fixed fake data: two messages this browser has not yet handed over, two
 * waiting on the machine, and one delivered and one read (which are the chat's, not the tab's).
 *
 *   ?theme=<palette>-<mode>   ?style=<style>   ?view=tab (default) | old   ?empty=1  nothing waits anywhere
 */
import { createRoot } from 'react-dom/client';
import { QueuePageView, QueueTabView } from '../../../../app/queue/queue-page.tsx';
import { ferretRows, queueSections } from '../../../../app/queue/queue-view.ts';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
const root = document.documentElement;
root.dataset.theme = theme;
root.dataset.style = params.get('style') ?? 'studio';
root.dataset.palette = theme.split('-')[0] ?? 'studio';
root.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';

const NOW = Date.now();
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const message = (id: string, text: string, minutes: number, state: string, over: Record<string, unknown> = {}) => ({
  v: 1,
  id,
  sender: 'human',
  text,
  attachmentIds: [],
  state,
  stateAt: ago(minutes),
  revision: 1,
  enqueuedAt: ago(minutes),
  ...over,
});
const entry = (id: string, text: string, minutes: number, over: Record<string, unknown> = {}) => ({
  id,
  daemonId: 'd1',
  format: 1 as const,
  ferretId: 's1',
  message: text,
  attachmentIds: [],
  files: [],
  now: false,
  createdAt: ago(minutes),
  seq: 1,
  ...over,
});

const empty = params.get('empty') === '1';
const messages = empty
  ? []
  : [
      message('q1', 'Please rebase the branch on main once the current run finishes.', 12, 'queued', {
        waitReason: 'busy',
      }),
      message('q2', 'Update the changelog before you open the pull request.', 4, 'queued', { waitReason: 'busy' }),
      message('q3', 'The migration ran fine, thank you.', 30, 'delivered'),
      message('q4', 'Which environment is the preview on?', 45, 'read'),
    ];
const entries = empty
  ? []
  : [
      entry('o1', 'Also check the Windows build.', 2, { seq: 1 }),
      entry('o2', 'And the docs link in the README.', 1, { seq: 2, reason: 'waiting for connection' }),
    ];
const handlers = { edit: async () => undefined, cancel: async () => undefined };
const rows = ferretRows('d1', 's1', 'Casen', messages as never, entries as never, NOW);

createRoot(document.getElementById('root') as HTMLElement).render(
  params.get('view') === 'old' ? (
    <QueuePageView
      groups={[{ key: 'd1/s1', daemonId: 'd1', machine: 'Laptop', ferretId: 's1', ferret: 'Casen', rows }]}
      handlers={handlers}
      loading={false}
      onOpenFerret={() => undefined}
      onShowAll={() => undefined}
      showMachine={false}
      title="Queue — Casen"
    />
  ) : (
    <div style={{ boxSizing: 'border-box', display: 'flex', height: '100vh', flexDirection: 'column' }}>
      <QueueTabView handlers={handlers} loading={false} sections={queueSections(rows, NOW)} />
    </div>
  ),
);

/**
 * The browser entry for the quiet line of a watch its ferret started for itself (`AloneCard`): the page's styles come from the scene builder (the app's own),
 * a fake client with made-up words, and nothing else. ?theme=<family>-<mode>  ?style=<pack>  ?long=1 draws a long command.  ?place=task draws the
 * same watch as the page of its task does (`TaskWatchPanel`); with it ?as=page is a page with a long address, ?as=refused a stop that is refused, ?as=looks a
 * device that may only look, ?as=unread a watch that cannot be read any more after the stop.
 */
import { WithViewPlace } from '@ferretry/app/testing/router';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { AloneCard } from '../../../app/features/ask-cards/alone-card.tsx';
import { taskWatchPanel } from '../../../app/views/task-watch.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';

const as = params.get('as');
const page = as === 'page';
const target = page
  ? `https://pinewood.example.com/${'a-long-part-of-an-address-'.repeat(4)}end`
  : params.get('long') === '1'
    ? `./check-oak.sh ${'--flag-with-a-long-name '.repeat(8)}--last`
    : 'bun test packages/oak --bail';
let state = 'active';
const client: Pick<PluginClient, 'call'> = {
  call: async <T,>(route: string): Promise<T> => {
    if (route === 'POST /v1/watches/:task/stop') {
      if (as === 'unread') state = 'gone';
      if (as === 'refused' || as === 'unread')
        throw Object.assign(new Error('the watch changed since you read it: read it again'), { status: 409 });
      state = 'stopped';
      return {} as T;
    }
    if (state === 'gone') throw Object.assign(new Error('no answer'), { status: 503 });
    return watchRow({ approval: 'approved', startedAlone: true, state }, target) as T;
  },
};

/** A stored watch as the daemon serves it (made-up words): the unit rig's row, written out here because the rig imports test tools a browser cannot build. */
const watchRow = (extra: Record<string, unknown>, command: string) => ({
  task: 'F12',
  state: 'active',
  approval: 'approved',
  digest: 'a1'.repeat(32),
  lead: 'mvudnuly-ec442385',
  creator: 'mvudnuly-ec442385',
  folder: '/work/pine-ridge',
  spec: {
    probe: { kind: page ? 'http' : 'command', target: command, timeoutSec: 20 },
    everySec: 300,
    window: { until: '2026-12-24T18:00:00.000Z' },
    rules: [{ kind: 'exit-nonzero' }],
    wake: ':maple',
    decisionApi: false,
    modelFilter: false,
  },
  stats: { checks: 0, wakes: 0, quietRun: 0, startedAt: '2026-12-23T18:00:00.000Z', failuresInARow: 0 },
  brokenReported: false,
  window: { state: 'running', canProve: false },
  messagesToday: 0,
  recent: [],
  ...extra,
});

const TaskWatch = taskWatchPanel(client) as (props: PanelProps) => ReactNode;
createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ padding: 16 }} data-scene="alone">
    {params.get('place') === 'task' ? (
      <WithViewPlace
        place={
          {
            daemon: 'd1',
            machine: 'studio',
            online: true,
            authorityOf: () => (as === 'looks' ? { kind: 'refused', refusal: 'device-not-granted' } : { kind: 'open' }),
          } as never
        }
      >
        <TaskWatch {...({ subject: 'F12' } as PanelProps)} />
      </WithViewPlace>
    ) : (
      <AloneCard
        card={{ kind: 'alone', task: 'F12', generation: 1 }}
        client={client}
        name="the watch “Sort the pine ledger”"
      />
    )}
  </div>,
);

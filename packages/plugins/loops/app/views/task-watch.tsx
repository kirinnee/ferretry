/** THE WATCH OF A TASK, on the task's own page (the slot `card.detail`): what it does and Stop. Nothing while the task has none, or none can be read. */
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { endpointsClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { WatchEndpoints } from '../../contract/index.ts';
import { WatchFacts } from '../components/watch-facts.tsx';
import { useLiveRead } from '../hooks/use-live-read.ts';

type Client = Pick<PluginClient, 'call'>;

function TaskWatch({ client, task }: { readonly client: Client; readonly task: string }): ReactNode {
  const { state, reload } = useLiveRead(
    () => endpointsClient(WatchEndpoints, client).watch({ params: { task }, quiet: true }),
    [client, task],
  );
  if (state.kind !== 'ready') return null;
  return (
    <section aria-label="Watch" className="fy-watch kt-panel" data-task-watch={task} data-state={state.value.state}>
      <h3 className="fy-watch__title">Watch</h3>
      <WatchFacts again={reload} client={client} watch={state.value} />
    </section>
  );
}

export const taskWatchPanel = (client: Client): AppComponent<PanelProps> =>
  function TaskWatchPanel({ subject }: PanelProps): ReactNode {
    return subject === undefined ? null : <TaskWatch client={client} key={subject} task={subject} />;
  };

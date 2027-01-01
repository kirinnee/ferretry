/** THE WATCH OF A TASK, on the task's own page (the slot `card.detail`): what it does and Stop. Nothing while the task has none; one that cannot be read says so. */
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useRef } from 'react';
import { WatchFacts } from '../components/watch-facts.tsx';
import { useLiveRead } from '../hooks/use-live-read.ts';
import { useMayStop } from '../hooks/use-stop-watch.ts';
import { readTaskWatch } from '../lib/topic-watches.ts';

type Client = Pick<PluginClient, 'call'>;

function TaskWatch({ client, task }: { readonly client: Client; readonly task: string }): ReactNode {
  const { state, reload } = useLiveRead(() => readTaskWatch(client, task), [client, task]);
  const mayStop = useMayStop();
  /** One was drawn here: when it cannot be read any more, its Stop does not go without a word. */
  const seen = useRef(false);
  if (state.kind === 'reading') return null;
  const watch = state.kind === 'ready' ? state.value : 'unreadable';
  if (watch === 'none' || (state.kind === 'failed' && !seen.current)) return null;
  if (watch !== 'unreadable') seen.current = true;
  return (
    <section
      aria-label="Watch"
      className="fy-watch kt-panel"
      data-state={watch === 'unreadable' ? watch : watch.state}
      data-task-watch={task}
    >
      <h3 className="fy-watch__title">Watch</h3>
      {watch === 'unreadable' ? (
        <p className="fy-watch__line" role="alert">
          The watch could not be read.{mayStop ? ' Open this page again to stop it.' : ''}
        </p>
      ) : (
        <WatchFacts again={reload} client={client} watch={watch} />
      )}
    </section>
  );
}

export const taskWatchPanel = (client: Client): AppComponent<PanelProps> =>
  function TaskWatchPanel({ subject }: PanelProps): ReactNode {
    return subject === undefined ? null : <TaskWatch client={client} key={subject} task={subject} />;
  };

/**
 * The `ferret.side` panel `topic`: the topics of the ferret whose chat is open, beside the chat on a wide screen and a tab of the row on top
 * on a phone (`features/ferret-topics.tsx`). It reads through a client that rests while another tab is on show.
 */
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { useMemo } from 'react';
import { FerretTopics } from '../features/ferret-topics.tsx';
import { quietClient } from '../lib/quiet-client.ts';
import { topicRuntime } from '../lib/topic-runtime.ts';
import { useWorkspaceInstances } from '../shell.ts';

/** The shell's name for this panel, and so for its tab. */
const PANEL = 'topics.topic';

export function createFerretTopicPanel(client: PluginClient) {
  const runtime = topicRuntime(client);
  return function FerretTopicPanel({ subject }: PanelProps) {
    const tabs = useWorkspaceInstances();
    const quiet = useMemo(() => {
      if (tabs === null) return runtime;
      const shown = { now: () => tabs.active() === PANEL, subscribe: tabs.subscribe };
      return { ...runtime, client: quietClient(runtime.client, shown) };
    }, [tabs]);
    return subject === undefined ? null : <FerretTopics ferret={subject} key={subject} runtime={quiet} />;
  };
}

/** The `topics` screen (`topics` under its machine): the list (`features/topics-page.tsx`); a row opens `topic/:topic`. */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { TopicsPage } from '../features/topics-page.tsx';
import { topicRuntime } from '../lib/topic-runtime.ts';
import { useRouter, useScreenHref } from '../shell.ts';

export function createTopicsScreen(client: PluginClient) {
  const runtime = topicRuntime(client);
  return function TopicsScreen() {
    const { navigate } = useRouter();
    const href = useScreenHref();
    return (
      <TopicsPage
        onOpen={topic => {
          const to = href(runtime.daemon, 'topics', 'topic', { topic });
          if (to !== undefined) navigate(to);
        }}
        runtime={runtime}
      />
    );
  };
}

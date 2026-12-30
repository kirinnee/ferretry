/** EVERY SURFACE LOOPS DRAWS, built once per daemon from the generated client. Loaded on first use by `../index.ts`. */

import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { taskWatchPanel } from './task-watch.tsx';
import { topicChecksPanel } from './topic-checks.tsx';
import { topicWatches } from './topic-watches.tsx';

export interface LoopsSurfaces {
  readonly panels: {
    readonly 'topic-watches': AppComponent<PanelProps>;
    readonly 'topic-checks': AppComponent<PanelProps>;
    readonly 'task-watch': AppComponent<PanelProps>;
  };
}

export const createSurfaces = (client: PluginClient): LoopsSurfaces => ({
  panels: {
    'topic-watches': topicWatches(client),
    'topic-checks': topicChecksPanel(client),
    'task-watch': taskWatchPanel(client),
  },
});

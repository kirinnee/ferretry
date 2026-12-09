/** EVERY SURFACE THE LOOPS HALF DRAWS, built once per daemon from the shell's client: six screens and one Settings tab. */
import type { AppComponent, PluginClient, ScreenProps, SettingsProps } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import { loopsRuntimeOf } from '../lib/loops-runtime.ts';
import { LoopEditPage } from './loop-edit-page.tsx';
import { LoopNewPage } from './loop-new-page.tsx';
import { LoopPage } from './loop-page.tsx';
import { LoopRunsPage } from './loop-runs-page.tsx';
import { LoopSettingsPage } from './loop-settings-page.tsx';
import { LoopsPage } from './loops-page.tsx';
import { MachineSettingsTab } from './machine-settings-tab.tsx';

export const createSurfaces = (client: PluginClient) => {
  const runtime = loopsRuntimeOf(client);
  const screens: Record<string, AppComponent<ScreenProps>> = {
    loops: () => createElement(LoopsPage, { runtime }),
    loop: ({ params }) => createElement(LoopPage, { runtime, id: params.id ?? '', key: params.id }),
    'loop-runs': ({ params }) => createElement(LoopRunsPage, { runtime, id: params.id ?? '', key: params.id }),
    'loop-new': () => createElement(LoopNewPage, { runtime }),
    'loop-edit': ({ params }) => createElement(LoopEditPage, { runtime, id: params.id ?? '', key: params.id }),
    'loop-settings': ({ params }) =>
      createElement(LoopSettingsPage, { runtime, project: params.project ?? 'unfiled', key: params.project }),
  };
  const settings: Record<string, AppComponent<SettingsProps>> = {
    loops: () => createElement(MachineSettingsTab, { runtime }),
  };
  return { screens, settings };
};

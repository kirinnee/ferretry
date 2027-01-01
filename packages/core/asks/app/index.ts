import { type BackgroundViewProps, provideToShell } from '@ferretry/app';
import type { AppComponent, PanelProps, PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import manifest from '../manifest.ts';
import { askFromUrl } from './features/requests/requests-model.ts';
import { requestsBadgeOf } from './features/requests/requests-badge.ts';
import { tappedAsks } from './features/requests/requests-seat.ts';
import { lazyComponent } from './lazy.ts';

type Surfaces = {
  readonly asks: AppComponent<ScreenProps>;
  readonly 'ferret-asks': AppComponent<PanelProps>;
  readonly rules: AppComponent<PanelProps>;
  readonly 'item-rules': AppComponent<PanelProps>;
  readonly 'home-needs': AppComponent<PanelProps>;
  readonly 'task-questions': AppComponent<PanelProps>;
};

/**
 * The view module (React), loaded on first use. The specifier is a Vite dynamic-import variable, so the registry generator,
 * which only inspects this module, never loads React.
 */
const loadSurfaces = (): Promise<Record<string, unknown>> => import(`./views/${'surfaces'}.tsx`);

/** The Requests modal's host, loaded with the views on first draw. */
const requestsHost = lazyComponent<BackgroundViewProps>(
  async () => (await loadSurfaces()).RequestsHost as AppComponent<BackgroundViewProps>,
);

/**
 * Asks' app half (§2.2): the Inbox of a machine whose Agenda is off, with its number: the Requests, and the questions and asks across the machine's
 * ferrets, each ferret's own open asks above its composer, and what a task asks on the task's page. They read and answer through the core
 * routes, and none draws when the Agenda is on (its page is then the Inbox).
 *
 * It also owns the one Requests modal (`shell.background`, once per paired machine): the queue, the seat, the tap that names an
 * ask (`notificationOpened`, `openRequest`) and the dialog. Plugins give it cards through the shell's request seam.
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => {
      let surfaces: Promise<Surfaces> | undefined;
      const surfacesOf = (): Promise<Surfaces> => {
        surfaces ??= loadSurfaces().then(module =>
          (module.createSurfaces as (client: PluginClient) => Surfaces)(client),
        );
        return surfaces;
      };
      return {
        screens: {
          asks: lazyComponent<ScreenProps>(async () => (await surfacesOf()).asks),
          inbox: lazyComponent<ScreenProps>(async () => (await surfacesOf()).asks),
        },
        panels: {
          'ferret-asks': lazyComponent<PanelProps>(async () => (await surfacesOf())['ferret-asks']),
          rules: lazyComponent<PanelProps>(async () => (await surfacesOf()).rules),
          'item-rules': lazyComponent<PanelProps>(async () => (await surfacesOf())['item-rules']),
          'home-needs': lazyComponent<PanelProps>(async () => (await surfacesOf())['home-needs']),
          'task-questions': lazyComponent<PanelProps>(async () => (await surfacesOf())['task-questions']),
        },
      };
    },
  }),
  {
    // The number on the Inbox while the Agenda is off: the Requests, the questions and the asks that wait, each once (`waiting-count.ts`).
    navBadges: { inbox: ({ client }) => requestsBadgeOf(client) },
    // The Requests modal (react) loads when first drawn, like the views above; the shell draws a view as nodes.
    background: {
      requests: props => requestsHost(props) as ReactNode,
    },
    notificationOpened: ({ daemon }, { url }) => {
      const ask = askFromUrl(url);
      if (ask !== undefined) tappedAsks.want(daemon, ask);
    },
  },
);

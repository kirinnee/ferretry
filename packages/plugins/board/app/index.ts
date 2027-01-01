import type {
  AppComponent,
  PanelProps,
  PluginClient,
  RendererProps,
  ScreenProps,
  SettingsProps,
} from '@ferretry/kernel/manifest';
import { type AppHookProviders, provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { agendaHooks } from './agenda-hooks.ts';
import { referenceProofHooks } from './reference-proof-hooks.ts';
import { boardForFerretCommands, boardPlaces } from './command-bar.ts';
import { lazyComponent } from './lazy.ts';
import { boardRuntimeOf } from './views/runtime.ts';

type Surfaces = {
  readonly screens: Record<string, AppComponent<ScreenProps>>;
  readonly panels: Record<string, AppComponent<PanelProps>>;
  readonly settings: Record<string, AppComponent<SettingsProps>>;
  readonly renderers: Record<string, AppComponent<RendererProps>>;
};

/**
 * The view module (React), loaded on first use. The specifier is a Vite dynamic-import variable (`./views/*.tsx`), which
 * is also why the type-checker, which has no React in this workspace yet, does not follow it into the views.
 */
const loadSurfaces = (): Promise<Record<string, unknown>> => import(`./views/${'surfaces'}.tsx`);

/** The view module for a project's page (React), loaded on first draw like the surfaces. */
const loadProjectHooks = (): Promise<Record<string, unknown>> => import(`./views/${'project-hooks'}.tsx`);

interface ProjectHookValues {
  readonly board: { readonly panel: AppComponent<never> };
  readonly needsAsks: { readonly source: AppComponent<never> };
}

const projectValues = async (client: PluginClient): Promise<ProjectHookValues> =>
  ((await loadProjectHooks()).projectHooks as (runtime: unknown) => ProjectHookValues)(boardRuntimeOf(client));

/** What Board gives a project's page (Projects' hooks, by name): its Board tab and the asks that wait on the owner. */
const projectsHooks: AppHookProviders = {
  'projects.board': ({ client }) => ({
    title: 'Board',
    panel: lazyComponent<never>(async () => (await projectValues(client)).board.panel),
  }),
  'projects.needs-asks': ({ client }) => ({
    source: lazyComponent<never>(async () => (await projectValues(client)).needsAsks.source),
  }),
};

/**
 * Board's app half: the board and one card as screens, a ferret's cards and a card's progress as panels, the Board
 * Settings tab, and the renderers for the `card` ask and a `&F12` reference. Every surface reads the board through
 * the one generated client and draws it read-only: a card never asks, and the owner answers in the Agenda (#1552).
 * The answer that moves a card is Agenda's to draw and Board's to make: the half provides Agenda's app hooks
 * (`agenda-hooks.ts`) over the same client and runtime as its views.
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
      const screen = (id: 'board' | 'task' | 'card') =>
        lazyComponent<ScreenProps>(async () => (await surfacesOf()).screens[id] as AppComponent<ScreenProps>);
      const panel = (
        id:
          | 'cards-of-ferret'
          | 'ferret-work-mode'
          | 'card-progress'
          | 'topic-tasks'
          | 'topic-health'
          | 'decision-action'
          | 'item-work'
          | 'who-has-it',
      ) => lazyComponent<PanelProps>(async () => (await surfacesOf()).panels[id] as AppComponent<PanelProps>);
      const renderer = (key: 'reference:&') =>
        lazyComponent<RendererProps>(async () => (await surfacesOf()).renderers[key] as AppComponent<RendererProps>);
      return {
        screens: { board: screen('board'), task: screen('task'), card: screen('card') },
        panels: {
          'cards-of-ferret': panel('cards-of-ferret'),
          'ferret-work-mode': panel('ferret-work-mode'),
          'card-progress': panel('card-progress'),
          'topic-tasks': panel('topic-tasks'),
          'topic-health': panel('topic-health'),
          'decision-action': panel('decision-action'),
          'item-work': panel('item-work'),
          'who-has-it': panel('who-has-it'),
        },
        settings: {
          board: lazyComponent<SettingsProps>(
            async () => (await surfacesOf()).settings.board as AppComponent<SettingsProps>,
          ),
        },
        renderers: {
          'reference:&': renderer('reference:&'),
          // The block of tasks a chat once drew is gone. Its name stays in the manifest until that changes for another reason: taken out alone, it
          // would close every plugin that reads the Board on a page that is open while its computer updates.
          'reference:&board': () => null,
        },
      };
    },
  }),
  {
    commands: context => [boardPlaces(context), boardForFerretCommands(context)],
    hooks: { ...agendaHooks, ...referenceProofHooks, ...projectsHooks },
  },
);

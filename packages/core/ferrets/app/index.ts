import { provideToShell, type ShellProvides } from '@ferretry/app';
import type { AppComponent, PanelProps, RendererProps, ScreenProps, SettingsProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { FERRETS_FILE_OPEN_HOOK, FERRETS_FILE_READER_HOOK, FERRETS_TEXT_READER_HOOK } from '../contract/app-hooks.ts';
import { createFileOpen } from './features/files/file-open-hook.ts';
import { createFileReader } from './features/files/project-file-reader.tsx';
import { createTextReader } from './features/references/text-reader.tsx';
import { ferretsCommands } from './command-bar.ts';
import { lazyComponent } from './lazy.ts';
import { askOwnersList } from './lib/ask-owners.ts';
import type { LiveFerretsClient } from './lib/client.ts';

/** Conversation's hook (`CONVERSATION_ASK_OWNERS_HOOK`), given by name: the name and the shape are the whole agreement. */
const ASK_OWNERS_HOOK = 'conversation.ask-owners';

type ViewName =
  | 'home'
  | 'list'
  | 'new-ferret'
  | 'move'
  | 'header'
  | 'info'
  | 'files'
  | 'device-settings'
  | 'due-ferrets'
  | 'instructions';

/**
 * A view module (React), loaded on first use. The specifier is a Vite dynamic-import variable (`./views/*.tsx`), which
 * is also why the type-checker does not follow it: each module exports `create…(client)`, called once the surface is
 * first drawn, so this module imports no React and stays loadable by the registry generator.
 */
const loadView = (name: ViewName): Promise<Record<string, unknown>> => import(`./views/${name}.tsx`);

const screen = (name: ViewName, factory: string, client: LiveFerretsClient): AppComponent<ScreenProps> =>
  lazyComponent<ScreenProps>(async () =>
    ((await loadView(name))[factory] as (client: LiveFerretsClient) => AppComponent<ScreenProps>)(client),
  );

const panel = (name: ViewName, factory: string, client: LiveFerretsClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    ((await loadView(name))[factory] as (client: LiveFerretsClient) => AppComponent<PanelProps>)(client),
  );

/**
 * Ferrets' app half: the new-ferret page and the move page (each OFFERS the account slot Runtimes contributes its
 * runtime picker to), the ferret's header as panels on `ferret.toolbar` (name, status, info, actions) and the file
 * browser on `ferret.side`. Every surface reads and writes through the one generated client by route key.
 */
/** A `device.settings` panel (no daemon, no client): the view module loads on first use. */
const deviceSetting = (id: 'needs-you') =>
  lazyComponent<Record<string, never>>(async () => {
    const panels = (await loadView('device-settings')).deviceSettingsPanels as Record<
      string,
      AppComponent<Record<string, never>>
    >;
    return panels[id] as AppComponent<Record<string, never>>;
  }) as NonNullable<ShellProvides['deviceSettings']>[string];

/** Drawn from `shell.deviceSettings` (no daemon), never from a machine's half, so the per-daemon entry draws nothing. */
const notDrawnPerDaemon: AppComponent<PanelProps> = () => null;

export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      renderers: {
        'ask:due-ferrets': lazyComponent<RendererProps>(async () =>
          (
            (await loadView('due-ferrets')).createDueFerretsView as (
              client: LiveFerretsClient,
            ) => AppComponent<RendererProps>
          )(client),
        ),
      },
      settings: {
        'old-ferrets': lazyComponent<SettingsProps>(async () =>
          (
            (await loadView('due-ferrets')).createOldFerretsSettings as (
              client: LiveFerretsClient,
            ) => AppComponent<SettingsProps>
          )(client),
        ),
      },
      screens: {
        ferrets: screen('list', 'createFerretListScreen', client),
        'new-ferret': screen('new-ferret', 'createNewFerretScreen', client),
        move: screen('move', 'createMoveScreen', client),
      },
      panels: {
        name: panel('header', 'createNamePanel', client),
        status: panel('header', 'createStatusPanel', client),
        info: panel('info', 'createInfoPanel', client),
        'ferret-info': panel('info', 'createInfoOverviewPanel', client),
        'ferret-runtime': panel('info', 'createInfoRuntimePanel', client),
        actions: panel('header', 'createActionsPanel', client),
        files: panel('files', 'createFilesPanel', client),
        instructions: panel('instructions', 'createInstructionsPanel', client),
        'home-ferrets': panel('home', 'createHomeFerretsPanel', client),
        'home-parked': panel('home', 'createHomeParkedPanel', client),
        'needs-you': notDrawnPerDaemon,
      },
    }),
  }),
  {
    commands: ferretsCommands,
    // Conversation's work search names whose ask it found: the one list of callsigns, read once per daemon.
    hooks: {
      [ASK_OWNERS_HOOK]: ({ client }) => askOwnersList(client),
      // Conversation's and Agenda's `@file` links ask Files to show a path (a request only; Files reads through the daemon).
      [FERRETS_FILE_OPEN_HOOK]: ({ client }) => createFileOpen(client),
      // Projects draws one file of a project's folder with Ferrets' own viewer (read only; Projects owns the route).
      [FERRETS_FILE_READER_HOOK]: ({ client, daemon }) => createFileReader(client, createTextReader(client, daemon)),
      // Pages with no readers of their own (a loop's runs, Warden's report, a project's file) borrow the ones every sign is proved with.
      [FERRETS_TEXT_READER_HOOK]: ({ client, daemon }) => createTextReader(client, daemon),
    },
    deviceSettings: { 'needs-you': deviceSetting('needs-you') },
    // The words typed on New ferret for a machine this browser is no longer paired with go with it.
    forget: daemon => import('./features/new-ferret/new-ferret-kept.ts').then(({ forgetForms }) => forgetForms(daemon)),
  },
);

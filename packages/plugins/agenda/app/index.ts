import { type BackgroundViewProps, type DeviceViewProps, provideToShell, type ShellProvides } from '@ferretry/app';
import type { AppComponent, PanelProps, PluginClient, ScreenProps, SettingsProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { agendaCommands } from './command-bar.ts';
import { notifySettingBindings } from './features/chat-settings/setting-bindings.ts';
import { referenceProofHooks } from './reference-proof-hooks.ts';
import { lazyComponent } from './lazy.ts';
import type { RuntimeClient } from './lib/agenda-runtime.ts';
import { inboxBadgeOf } from './lib/agenda-nav-badge.ts';
import { fleetIn } from './lib/agenda-fleet.ts';
import { deviceFilterStore } from './lib/device-filter-store.ts';
import { needsYouOf } from './lib/needs-you-hook.ts';
import { openItemsOf } from './lib/open-items-hook.ts';
import { putAside } from './lib/put-aside.ts';

type Surfaces = {
  readonly screens: Record<string, AppComponent<ScreenProps>>;
  readonly panels: Record<string, AppComponent<PanelProps>>;
  readonly settings: Record<string, AppComponent<SettingsProps>>;
};

/**
 * The view module (React), loaded on first use. The specifier is a Vite dynamic-import variable (`./views/*.tsx`), so
 * the registry generator, which only inspects this module, never loads React.
 */
let views: Record<string, unknown> | undefined;
const loadSurfaces = async (): Promise<Record<string, unknown>> => {
  views ??= (await import(`./views/${'surfaces'}.tsx`)) as Record<string, unknown>;
  return views;
};

/** A `device.settings` panel (no daemon, no client), loaded on first use with the rest of the surfaces. */
const deviceSetting = (id: 'notification-mute') =>
  lazyComponent<Record<string, never>>(async () => {
    const panels = (await loadSurfaces()).deviceSettingsPanels as Record<string, AppComponent<Record<string, never>>>;
    return panels[id] as AppComponent<Record<string, never>>;
  }) as NonNullable<ShellProvides['deviceSettings']>[string];

/** The typed `panels` name every manifest panel; a `device.settings` one is drawn from `shell.deviceSettings`, not per machine. */
const notDrawnPerDaemon: AppComponent<PanelProps> = () => null;

/** What every machine's surfaces and the device view share their one fleet through (`lib/agenda-fleet.ts`). */
const fleet = {};

/**
 * Agenda's app half: the `agenda` page and the page a buzz opens (`agenda-ask`), one ferret's agenda beside its chat
 * (`ferret-agenda`) and the `agenda` Settings tab. Every surface reads and answers through the one generated client,
 * over one runtime built for the daemon (`views/surfaces.tsx`). The ask page offers the `agenda.conversation` slot
 * (contract/slots.ts) where the ferret's conversation goes.
 */
const half = implementApp(manifest, {
  build: ({ client }) => {
    let surfaces: Surfaces | undefined;
    const made = (module: Record<string, unknown>): Surfaces => {
      surfaces ??= (module.createSurfaces as (client: PluginClient, holder: object) => Surfaces)(client, fleet);
      return surfaces;
    };
    const surfacesOf = async (): Promise<Surfaces> => made(await loadSurfaces());
    const lazyCard = lazyComponent<PanelProps>(
      async () => (await surfacesOf()).panels['agenda-message'] as AppComponent<PanelProps>,
    );
    /**
     * The card of a reply. Where the views are here already it draws in its FIRST frame: a lazy part always leaves one frame to what stands
     * in for it, and in a chat that was the text the ferret gets (the hook below loads the views as soon as a chat is open).
     */
    const card: AppComponent<PanelProps> = props =>
      (
        (views === undefined ? undefined : (made(views).panels['agenda-message'] as AppComponent<PanelProps>)) ??
        lazyCard
      )(props);
    const screen = (id: 'agenda' | 'agenda-ask') =>
      lazyComponent<ScreenProps>(async () => (await surfacesOf()).screens[id] as AppComponent<ScreenProps>);
    return {
      screens: {
        agenda: screen('agenda'),
        'agenda-ask': screen('agenda-ask'),
      },
      panels: {
        'notification-mute': notDrawnPerDaemon,
        'ferret-agenda': lazyComponent<PanelProps>(
          async () => (await surfacesOf()).panels['ferret-agenda'] as AppComponent<PanelProps>,
        ),
        'ferret-agenda-line': lazyComponent<PanelProps>(
          async () => (await surfacesOf()).panels['ferret-agenda-line'] as AppComponent<PanelProps>,
        ),
        'ferret-agenda-mode': lazyComponent<PanelProps>(
          async () => (await surfacesOf()).panels['ferret-agenda-mode'] as AppComponent<PanelProps>,
        ),
        'home-needs': lazyComponent<PanelProps>(
          async () => (await surfacesOf()).panels['home-needs'] as AppComponent<PanelProps>,
        ),
        'topic-decisions': lazyComponent<PanelProps>(
          async () => (await surfacesOf()).panels['topic-decisions'] as AppComponent<PanelProps>,
        ),
        'topic-log': lazyComponent<PanelProps>(
          async () => (await surfacesOf()).panels['topic-log'] as AppComponent<PanelProps>,
        ),
        // Conversation's `conversation.row-body` slot: the owner's reply on an item drawn as its card instead of its words.
        'agenda-message': card,
        // Drawn from `shell.navPanels` below (no machine), never from a machine's half.
        'needs-you': () => null,
      },
      settings: {
        agenda: lazyComponent<SettingsProps>(
          async () => (await surfacesOf()).settings.agenda as AppComponent<SettingsProps>,
        ),
      },
    };
  },
});

/**
 * Beside the half, Agenda claims the `#agenda/<id>?session=…&machine=…` link (shell contract S3): the shell takes it
 * off the address and hands it to the one device view, which opens the ask on the machine that runs it.
 */
const deepLinkView = lazyComponent<DeviceViewProps>(
  async () =>
    (await import('./views/agenda-deep-link-view.tsx')).agendaDeepLinkView(fleet) as AppComponent<DeviceViewProps>,
) as NonNullable<ShellProvides['device']>[string];

/**
 * Agenda writes the worker's notification filter document (shell contract S6) at app boot, from a second device view
 * that draws nothing; every change of its settings writes it again (`lib/device-filter-store.ts`).
 */
const filterBootView = lazyComponent<DeviceViewProps>(
  async () =>
    (await import('./views/agenda-filter-boot-view.tsx')).AgendaFilterBootView as AppComponent<DeviceViewProps>,
) as NonNullable<ShellProvides['device']>[string];

/**
 * The Needs you panel (shell contract S4): the ferrets waiting on the owner, drawn once under the nav entries, in a
 * column or a rail. Device-level: it lists the machines itself and reads each through its own runtime.
 */
const needsYouPanel = lazyComponent<Record<string, never>>(
  async () =>
    (await import('./views/agenda-needs-you-panel.tsx')).agendaNeedsYouPanel(fleet) as AppComponent<
      Record<string, never>
    >,
) as NonNullable<ShellProvides['navPanels']>[string];

/**
 * The in-app notification watch (shell contract S5): mounted once per paired daemon at the frame root, so a ferret that
 * dies while the app is open is notified whichever page is showing. It draws nothing and never asks for permission.
 */
const notificationWatchView = lazyComponent<BackgroundViewProps>(
  async () =>
    (await import('./views/agenda-notification-watch-view.tsx'))
      .AgendaNotificationWatchView as AppComponent<BackgroundViewProps>,
) as NonNullable<ShellProvides['background']>[string];

/**
 * The answer outbox's host (`features/outbox`): mounted once per paired daemon at the frame root, so an answer queued before a
 * reload goes out when the machine answers again, with no Agenda page open. It draws nothing.
 */
const outboxHostView = lazyComponent<BackgroundViewProps>(
  async () =>
    (await import('./features/outbox/agenda-outbox-host.ts')).agendaOutboxHost(
      fleet,
    ) as AppComponent<BackgroundViewProps>,
) as NonNullable<ShellProvides['background']>[string];

/**
 * The kind that draws a question whose yes is a right (a merge, a push, a GitHub command, a tool): mounted once per paired daemon, it
 * registers itself with the Requests window and draws nothing (`features/requests/right-question-kind.tsx`).
 */
const rightQuestionView = lazyComponent<BackgroundViewProps>(
  async () =>
    (await import('./features/requests/right-question-kind.tsx')).rightQuestionHost(
      fleet,
    ) as AppComponent<BackgroundViewProps>,
) as NonNullable<ShellProvides['background']>[string];

export default provideToShell(half, {
  commands: agendaCommands,
  fragments: [{ form: 'keyed', key: 'agenda' }],
  device: { 'deep-link': deepLinkView, 'notification-filter': filterBootView },
  background: {
    'notification-watch': notificationWatchView,
    'outbox-host': outboxHostView,
    'right-questions': rightQuestionView,
  },
  // The person's own unpair: the answers still queued for that machine are not theirs to send any more (O2: never on a
  // closed session, which a relay can forge). The roll-up this device holds of that machine is the shell's to wipe (the
  // device's sealed held store goes on an unpair and on a `4403`), so nothing of it is dropped here; the answer outbox
  // NEVER goes on a refusal (an answer the person gave is not lost to one, which a relay can forge).
  // His half-filled forms for that machine go too (hooks/use-kept.ts), as the message box's drafts do.
  forget: daemon =>
    Promise.all([
      import('./lib/agenda-fleet.ts').then(({ fleetIn }) => {
        const { answers } = fleetIn(fleet);
        answers.replies.forget(daemon);
        return answers.outbox.wipe(daemon);
      }),
      import('./hooks/use-kept.ts').then(({ forgetKeptFor }) => forgetKeptFor(daemon)),
      import('./lib/closed-items.ts').then(({ closedItems }) => closedItems.forgetMachine(daemon)),
    ]).then(([wiped]) => wiped),
  // Ferrets' list gathers the ferrets that wait on the owner (`ferrets.needs-you`); which they are is this half's fact.
  hooks: {
    // Over the device's one ask store (the nav panel and the badge read the same list), so the list is read once.
    'ferrets.needs-you': ({ client }) =>
      needsYouOf(
        client,
        fleetIn(fleet).store,
        titles =>
          fleetIn(fleet)
            .runtimeOf(client as RuntimeClient)
            .names.learn(titles),
        () => {
          const { daemonId } = fleetIn(fleet).runtimeOf(client as RuntimeClient).connection;
          return fleetIn(fleet)
            .answers.outbox.refusals()
            .filter(each => each.daemonId === daemonId);
        },
      ),
    // A person who stops a ferret is asked whether its open items are closed too: Ferrets asks, this half counts and closes them.
    'ferrets.open-items': ({ client }) =>
      openItemsOf(client as RuntimeClient, ferret =>
        // The runtime of this machine listens to it, so it is there first.
        putAside.put(fleetIn(fleet).runtimeOf(client as RuntimeClient).connection.daemonId, ferret),
      ),
    // An answer on an item stands in its ferret's chat at the press: Conversation draws what this device still holds of it.
    'conversation.device-replies': ({ daemon }) => {
      // A chat is open: the card of an answer must be here before the press.
      void loadSurfaces().catch(() => undefined);
      return fleetIn(fleet).answers.replies.hookFor(daemon);
    },
    ...referenceProofHooks,
  },
  // The count on the Agenda nav entry: this machine's share of the Inbox page's own number (`lib/inbox-count.ts`),
  // summed by the shell across every unlocked machine, over this machine's background client.
  navBadges: { agenda: ({ client }) => inboxBadgeOf(client as unknown as RuntimeClient) },
  navPanels: { 'needs-you': needsYouPanel },
  // Settings › This device (S4): one Mute per machine, next to Access's Notifications panel. No machine, no client.
  deviceSettings: { 'notification-mute': deviceSetting('notification-mute') },
  // What a person asks a ferret for ("stop pinging me at night"), bound to this device's one notification filter.
  settings: () => notifySettingBindings(deviceFilterStore()),
});

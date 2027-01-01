import type {
  AppComponent,
  PanelProps,
  PluginClient,
  RendererProps,
  ScreenProps,
  SettingsProps,
} from '@ferretry/kernel/manifest';
import {
  type BackgroundViewProps,
  type MarkdownDiffProps,
  type ProseProps,
  provideToShell,
  type ShellProvides,
} from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import {
  CONVERSATION_ADD_TO_CHAT_HOOK,
  CONVERSATION_KEEP_WORDS_HOOK,
  CONVERSATION_DEVICE_OUTBOX_HOOK,
  CONVERSATION_ENQUEUE_SEND_HOOK,
  CONVERSATION_FOLLOW_FERRET_HOOK,
  CONVERSATION_INTERRUPT_TURN_HOOK,
} from '../contract/app-hooks.ts';
import { CONVERSATION_REFERENCE_PROOF_ATTACHMENT_HOOK } from '../contract/reference-proof.ts';
import { addToChatFor } from './composer/add-to-chat.ts';
import { clearAttachmentCaches } from './composer/attachment-blob-cache.ts';
import { keepWordsFor } from './composer/keep-words-hook.ts';
import { forgetAttachmentShelves } from './composer/attachment-shelf.ts';
import { deviceOutboxFor } from './composer/device-outbox-hook.ts';
import { enqueueSendFor } from './composer/enqueue-send-hook.ts';
import { followFerretFor } from './composer/follow-ferret-hook.ts';
import { doingFor } from './doing/ferret-doing-hook.ts';
import { attachmentProof } from './files/attachment-proof.ts';
import { interruptTurnFor } from './composer/interrupt-turn-hook.ts';
import { documentDraftStore, documentRestoreStore } from './composer/drafts.ts';
import { forgetOutbox } from './composer/send-outbox-wiring.ts';
import { lazyComponent } from './lazy.ts';
import { queueCommands } from './queue/queue-commands.ts';
import { workSearchCommandSource } from './search/work-search-commands.ts';

type Surfaces = {
  readonly screens: Record<string, AppComponent<ScreenProps>>;
  readonly panels: Record<string, AppComponent<PanelProps>>;
  readonly settings: Record<string, AppComponent<SettingsProps>>;
  readonly renderers: Record<string, AppComponent<RendererProps>>;
};

/**
 * The view module (React), loaded on first use. The specifier is a Vite dynamic-import variable, which keeps this file
 * free of React so anything that only inspects the half (the registry generator, `manifest-match`) can load it.
 */
const loadSurfaces = (): Promise<Record<string, unknown>> => import(`./${'surfaces'}.tsx`);

/** A `device.settings` panel (no daemon, no client), loaded on first use with the rest of the surfaces. */
const deviceSetting = (id: 'chat-width' | 'message-marks') =>
  lazyComponent<Record<string, never>>(async () => {
    const panels = (await loadSurfaces()).deviceSettingsPanels as Record<string, AppComponent<Record<string, never>>>;
    return panels[id] as AppComponent<Record<string, never>>;
  }) as NonNullable<ShellProvides['deviceSettings']>[string];

/**
 * The half's typed `panels` still name every panel the manifest declares, a `device.settings` one included; those two
 * are drawn from `shell.deviceSettings` (no daemon), never from a machine's half, so their per-daemon entry draws nothing.
 */
const notDrawnPerDaemon: AppComponent<PanelProps> = () => null;

/**
 * Conversation's app half: the chat as a screen, the past-conversation list in New ferret's slot, the attachment entry, the queue and the compaction
 * setting as panels in the slots Ferrets' screen and the composer offer, the Conversation Settings tab and the renderer
 * for a ferret's question. Every surface reads through the one generated client and the client context (`client.ts`).
 * Bodies arrive by area: composer (`composer/`), chat and transcript (`chat/`, `transcript/`), queue, questions,
 * search and links (`queue/`, `questions/`, `search/`, `links/`); a surface whose body has not arrived draws one line.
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
      const screen = (id: 'chat' | 'queues') =>
        lazyComponent<ScreenProps>(async () => (await surfacesOf()).screens[id] as AppComponent<ScreenProps>);
      const panel = (
        id:
          | 'attachments'
          | 'queue'
          | 'compact-at'
          | 'hypermedia'
          | 'turn'
          | 'files-search'
          | 'interrupt-row'
          | 'fork-row'
          | 'stuck-messages-row'
          | 'agenda-conversation'
          | 'new-ferret-continue'
          | 'message-box',
      ) => lazyComponent<PanelProps>(async () => (await surfacesOf()).panels[id] as AppComponent<PanelProps>);
      return {
        screens: { chat: screen('chat'), queues: screen('queues') },
        panels: {
          attachments: panel('attachments'),
          queue: panel('queue'),
          'compact-at': panel('compact-at'),
          hypermedia: panel('hypermedia'),
          turn: panel('turn'),
          'chat-width': notDrawnPerDaemon,
          'message-marks': notDrawnPerDaemon,
          'files-search': panel('files-search'),
          'interrupt-row': panel('interrupt-row'),
          'fork-row': panel('fork-row'),
          'stuck-messages-row': panel('stuck-messages-row'),
          'agenda-conversation': panel('agenda-conversation'),
          'new-ferret-continue': panel('new-ferret-continue'),
          'message-box': panel('message-box'),
        },
        settings: {
          conversation: lazyComponent<SettingsProps>(
            async () => (await surfacesOf()).settings.conversation as AppComponent<SettingsProps>,
          ),
        },
        renderers: {
          'ask:question': lazyComponent<RendererProps>(
            async () => (await surfacesOf()).renderers['ask:question'] as AppComponent<RendererProps>,
          ),
        },
      };
    },
  }),
  // Lead decision Q10: the shell's command bar lists the cards and asks the daemon's work search finds, and (G6) a "Queue" place that opens All queues.
  {
    commands: context => [workSearchCommandSource(context), queueCommands(context)],
    // S15: the shared "Add to chat" any surface calls (Board's cards today), over this plugin's own daemon.
    hooks: {
      [CONVERSATION_ADD_TO_CHAT_HOOK]: ({ daemon }) => addToChatFor(daemon),
      // Words at the end of a ferret's own unsent words, safe against a draft that is read a moment after its box is drawn (Projects' Ask a ferret).
      [CONVERSATION_KEEP_WORDS_HOOK]: ({ daemon }) => keepWordsFor(daemon),
      // `%attachment:<id>/<name>`: proved by the list of the ferret's stored files, shown by the file's own name, opened beside the chat.
      [CONVERSATION_REFERENCE_PROOF_ATTACHMENT_HOOK]: ({ client, daemon }) => attachmentProof(client, daemon),
      // This device's unsent words for a ferret, read only (Agenda's History draws "Saved on this device" from it).
      [CONVERSATION_DEVICE_OUTBOX_HOOK]: ({ daemon }) => deviceOutboxFor(daemon),
      // A message into this device's durable outbox, by the caller's own send id (Voice's phone fallback). Not built yet: it refuses.
      [CONVERSATION_ENQUEUE_SEND_HOOK]: ({ daemon }) => enqueueSendFor(daemon),
      // Stop a ferret's turn now, no message (Voice mode: speech while the ferret works).
      [CONVERSATION_INTERRUPT_TURN_HOOK]: ({ client }) => interruptTurnFor(client),
      // Follow one ferret's chat with no page open (a voice call that goes on while the owner is elsewhere).
      [CONVERSATION_FOLLOW_FERRET_HOOK]: ({ client, deviceSync }) => followFerretFor(client, deviceSync),
      // Ferrets' first page asks what a working ferret does (`ferrets.doing`): the last step of its conversation, in the chat's words.
      'ferrets.doing': ({ client }) => doingFor(client),
    },
    // S12: a later pairing that mints the same daemon id must not read this machine's unsent words back,
    forget: (daemon: string) => {
      documentDraftStore.clearDaemon(daemon);
      documentRestoreStore.clearDaemon(daemon);
      // ...and neither may it read the cached attachment images (object URLs) of that machine.
      clearAttachmentCaches(daemon);
      // ...nor go on uploading files to it: its shelves of pending files are stopped and gone.
      forgetAttachmentShelves(daemon);
      // ...nor the messages typed for it and not yet sent (the person's own unpair only: a `4403` never wipes the outbox).
      // What this device held of its chats is the shell's own store, wiped by the shell on unpair and on `4403`.
      return forgetOutbox(daemon);
    },
    // B12: each paired machine's saved messages are retried with no chat open (today's boot drain). The host's module
    // loads on first mount, so this file still holds no view code.
    background: {
      outbox: lazyComponent<BackgroundViewProps>(
        async () => (await import('./composer/outbox-host.ts')).OutboxHost,
      ) as NonNullable<ShellProvides['background']>[string],
      // The panel that shows a stored file beside the chat (a press on a file chip): drawn on the page's side, nothing else.
      'file-viewer': lazyComponent<BackgroundViewProps>(
        async () => (await import('./files/file-viewer-host.tsx')).FileViewerHost,
      ) as NonNullable<ShellProvides['background']>[string],
      // The Durian worker that reads Work text too, started at idle so the first Work view waits for no load (r12 H11: no parser on the page).
      'durian-warmup': lazyComponent<BackgroundViewProps>(
        async () => (await import('./hypermedia/durian-warmup-host.ts')).DurianWarmupHost,
      ) as NonNullable<ShellProvides['background']>[string],
      // The chats a person talks in, followed before they are opened, so that their last words stand at the press.
      'ready-chats': lazyComponent<BackgroundViewProps>(
        async () => (await import('./chat/ready-chats.ts')).ReadyChatsHost,
      ) as NonNullable<ShellProvides['background']>[string],
    },
    // How a ferret's text is drawn for a surface that is not the chat's (the agenda): Durian hypermedia, loaded on
    // first draw so this file still holds no view code. The shell shows its Markdown until it arrives.
    // Durian's stylesheet comes with it: it is otherwise loaded by the chat's surfaces, which an agenda may open first.
    prose: lazyComponent<ProseProps>(async () => {
      await import('./hypermedia/dh-styles.ts');
      return (await import('./hypermedia/demoting-prose.tsx')).DemotingProse;
    }) as NonNullable<ShellProvides['prose']>,
    // How a changed Markdown file is drawn as a diff (Durian's own viewer, loaded at the press of Rendered).
    markdownDiff: lazyComponent<MarkdownDiffProps>(
      async () => (await import('./hypermedia/md-diff.tsx')).default,
    ) as NonNullable<ShellProvides['markdownDiff']>,
    // Settings › Appearance (S4): this device's conversation width and the key to a message's marks. No machine, no client.
    deviceSettings: {
      'chat-width': deviceSetting('chat-width'),
      'message-marks': deviceSetting('message-marks'),
    },
  },
);

/**
 * EVERY SURFACE CONVERSATION DRAWS, built once per daemon from the generated client: the chat screen, the past-conversation list, the
 * attachments, queue, compact-at, hypermedia and chat-width panels, the Conversation Settings tab and the question
 * renderer.
 *
 * Each is wrapped in the client context ({@link ConversationClientProvider}) and loaded on first use.
 */

import type {
  AppComponent,
  PanelProps,
  PluginClient,
  RendererProps,
  ScreenProps,
  SettingsProps,
} from '@ferretry/kernel/manifest';
import { SettingDisclosureRow } from '@ferretry/app';
import type { ReactNode } from 'react';
import { ChatScreen } from './chat/chat-screen.tsx';
import { MessageMarksLegend } from './chat/message-marks-legend.tsx';
import { ChatWidthPanel } from './chat-width-control.tsx';
import { ConversationClientProvider } from './client.ts';
import './hypermedia/dh-styles.ts';
import { ComposerAttachPanel } from './composer/composer-attach.tsx';
import { ConversationSettings } from './composer/conversation-settings.tsx';
import { CompactAtPanel } from './compact-at/compact-at-panel.tsx';
import { QuestionRenderer } from './questions/question-renderer.tsx';
import { AllQueuesScreen } from './queue/all-queues-screen.tsx';
import { QueuePanel } from './queue/queue-page.tsx';
import { AgendaConversationPanel } from './slots/agenda-conversation-panel.tsx';
import { FilesSearchPanel } from './slots/files-search-panel.tsx';
import { ForkRowPanel } from './slots/fork-row-panel.tsx';
import { MessageBoxPanel } from './slots/message-box-panel.tsx';
import { InterruptRowPanel } from './slots/interrupt-row-panel.tsx';
import { NewFerretContinuePanel } from './slots/new-ferret-continue-panel.tsx';
import { StuckMessagesRowPanel } from './slots/stuck-messages-row-panel.tsx';
import { HypermediaPanel } from './toolbar/hypermedia-panel.tsx';
import { TurnPanel } from './toolbar/turn-panel.tsx';

/** A surface body inside the client context. */
const scoped =
  <Props,>(client: PluginClient, Body: (props: Props) => ReactNode): AppComponent<Props> =>
  props => (
    <ConversationClientProvider client={client}>
      <Body {...(props as Props & object)} />
    </ConversationClientProvider>
  );

export interface ConversationSurfaces {
  readonly screens: {
    readonly chat: AppComponent<ScreenProps>;
    readonly queues: AppComponent<ScreenProps>;
  };
  readonly panels: {
    readonly attachments: AppComponent<PanelProps>;
    readonly queue: AppComponent<PanelProps>;
    readonly 'compact-at': AppComponent<PanelProps>;
    readonly hypermedia: AppComponent<PanelProps>;
    readonly turn: AppComponent<PanelProps>;
    readonly 'files-search': AppComponent<PanelProps>;
    readonly 'interrupt-row': AppComponent<PanelProps>;
    readonly 'fork-row': AppComponent<PanelProps>;
    readonly 'stuck-messages-row': AppComponent<PanelProps>;
    readonly 'agenda-conversation': AppComponent<PanelProps>;
    readonly 'new-ferret-continue': AppComponent<PanelProps>;
    readonly 'message-box': AppComponent<PanelProps>;
  };
  readonly settings: { readonly conversation: AppComponent<SettingsProps> };
  readonly renderers: { readonly 'ask:question': AppComponent<RendererProps> };
}

/**
 * The `device.settings` panels (Settings › Appearance), drawn with NO daemon and NO client (shell contract S4): both read
 * and write only this device's controls, so they need none. They show with no machine paired, offline or locked.
 */
export const deviceSettingsPanels = {
  'chat-width': ChatWidthPanel,
  // As v4 draws it: the last row of Appearance, closed until opened, with its one-line hint.
  'message-marks': () => (
    <ul className="m-0 list-none p-0">
      <SettingDisclosureRow settingId="message-marks" name="Message marks" hint="What the clock, ticks and ! mean">
        <MessageMarksLegend />
      </SettingDisclosureRow>
    </ul>
  ),
} as const;

export const createSurfaces = (client: PluginClient): ConversationSurfaces => ({
  screens: {
    chat: scoped<ScreenProps>(client, ChatScreen),
    queues: scoped<ScreenProps>(client, AllQueuesScreen),
  },
  panels: {
    attachments: scoped<PanelProps>(client, ComposerAttachPanel),
    queue: scoped<PanelProps>(client, QueuePanel),
    'compact-at': scoped<PanelProps>(client, CompactAtPanel),
    hypermedia: scoped<PanelProps>(client, HypermediaPanel),
    turn: scoped<PanelProps>(client, TurnPanel),
    'files-search': scoped<PanelProps>(client, FilesSearchPanel),
    'interrupt-row': scoped<PanelProps>(client, InterruptRowPanel),
    'fork-row': scoped<PanelProps>(client, ForkRowPanel),
    'stuck-messages-row': scoped<PanelProps>(client, StuckMessagesRowPanel),
    'agenda-conversation': scoped<PanelProps>(client, AgendaConversationPanel),
    'new-ferret-continue': scoped<PanelProps>(client, NewFerretContinuePanel),
    'message-box': scoped<PanelProps>(client, MessageBoxPanel),
  },
  settings: { conversation: scoped<SettingsProps>(client, ConversationSettings) },
  renderers: { 'ask:question': scoped<RendererProps>(client, QuestionRenderer) },
});

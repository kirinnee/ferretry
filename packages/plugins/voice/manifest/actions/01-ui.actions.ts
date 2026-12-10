/**
 * What Voice draws: its panels in other pages' slots (the composer, Conversation's transcript, Onboarding and Settings)
 * and its three settings tabs.
 *
 * One fragment, not one per feature: a panel's place in `ui.panels` is part of the built manifest and the order the
 * panels were first declared in is not grouped by feature, so splitting them would move an entry.
 */
import { panel, settingsTab } from '@ferretry/kernel/manifest';
import {
  CONVERSATION_ABOVE_COMPOSER_SLOT,
  CONVERSATION_COMPOSER_SLOT,
  CONVERSATION_ROW_ACTIONS_SLOT,
} from '@ferretry/plugin-conversation/contract';
import { fragment } from '../kit.ts';

export default fragment({
  ui: {
    panels: [
      panel('composer.tools', { id: 'dictation', order: 20 }),
      // "Read aloud" in an assistant message's footer (Conversation's `conversation.row-actions` slot).
      panel(CONVERSATION_ROW_ACTIONS_SLOT, { id: 'read-aloud', order: 10 }),
      // "Read replies aloud": reads a finished reply (or a question) while the device setting is on (Conversation's `conversation.above-composer` slot).
      panel(CONVERSATION_ABOVE_COMPOSER_SLOT, { id: 'auto-read', order: 40 }),
      // Voice mode: its button in the composer's tools, and its panel standing in front of the composer (Conversation's `conversation.composer` slot).
      panel('composer.tools', { id: 'voice-mode-button', order: 25 }),
      panel(CONVERSATION_COMPOSER_SLOT, { id: 'voice-mode', order: 10 }),
      // First-run steps (Onboarding's steps screen offers this slot): this device's two client steps, Voice then Speed-ups.
      panel('onboarding.step', { id: 'onboarding-voice', order: 3 }),
      panel('onboarding.step', { id: 'onboarding-speedups', order: 4 }),
      // One provider's key row (subject = the provider): a page that is not Settings (the Warden's first run) mounts the Jev one.
      panel('settings', { id: 'speedup-key', order: 80 }),
    ],
    settings: [
      // Split by where it is kept (r10 S5): Voice holds what THIS BROWSER does (dictation, engine, shortcut, auto-read, device keys);
      // Voice clean-up is the machine's own `voice.yaml` prompts, shared by every device paired to it.
      settingsTab('voice', { icon: 'mic', group: 'behaviour', label: 'Voice', order: 60, scope: 'device' }),
      settingsTab('voice-cleanup', {
        icon: 'sparkles',
        group: 'behaviour',
        label: 'Voice clean-up',
        order: 61,
        scope: 'machine',
      }),
      settingsTab('speedups', { icon: 'zap', group: 'advanced', label: 'Speed-ups', order: 70 }),
    ],
  },
});

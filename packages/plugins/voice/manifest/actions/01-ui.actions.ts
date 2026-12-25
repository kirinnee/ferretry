/**
 * What Voice draws: its panels in other pages' slots (the composer, Conversation's transcript, Onboarding and Settings),
 * its settings tabs and the settings a person can ask for in the chat.
 *
 * One fragment, not one per feature: a panel's place in `ui.panels` is part of the built manifest and the order the
 * panels were first declared in is not grouped by feature, so splitting them would move an entry.
 */
import { panel, settable, settingsTab } from '@ferretry/kernel/manifest';
import {
  CONVERSATION_ABOVE_COMPOSER_SLOT,
  CONVERSATION_COMPOSER_SLOT,
  CONVERSATION_ROW_ACTIONS_SLOT,
  CONVERSATION_ROW_BODY_SLOT,
} from '@ferretry/plugin-conversation/contract';
import { fragment } from '../kit.ts';

export default fragment({
  ui: {
    panels: [
      panel('composer.tools', { id: 'dictation', order: 20 }),
      // "Read aloud" in an assistant message's footer (Conversation's `conversation.row-actions` slot).
      panel(CONVERSATION_ROW_ACTIONS_SLOT, { id: 'read-aloud', order: 10 }),
      // A spoken turn's markers ("Spoken", "You cut in after: '…'") drawn as quiet chips in place of the raw `(voice)` text (Conversation's `conversation.row-body` slot).
      panel(CONVERSATION_ROW_BODY_SLOT, { id: 'voice-markers', order: 20 }),
      // "Read replies aloud": reads a finished reply (or a question) while the device setting is on (Conversation's `conversation.above-composer` slot).
      panel(CONVERSATION_ABOVE_COMPOSER_SLOT, { id: 'auto-read', order: 40 }),
      // Voice mode: its button in the composer's tools, and its panel standing in front of the composer (Conversation's `conversation.composer` slot).
      panel('composer.tools', { id: 'voice-mode-button', order: 25 }),
      panel(CONVERSATION_COMPOSER_SLOT, { id: 'voice-mode', order: 10 }),
      // First-run steps (Onboarding's steps screen offers this slot): this device's two client steps, Voice then Speed-ups, and (below) the machine's own voice step.
      panel('onboarding.step', { id: 'onboarding-voice', order: 3 }),
      panel('onboarding.step', { id: 'onboarding-speedups', order: 4 }),
      // New machine setup's voice step (a daemon step: the speech engine and the reply voice live on the machine).
      panel('onboarding.step', { id: 'onboarding-machine-voice', order: 70 }),
      // One provider's key row (subject = the provider): a page that is not Settings (the Warden's first run) mounts the Jev one.
      panel('settings', { id: 'speedup-key', order: 80 }),
    ],
    settings: [
      // Audio: one page per job, split by where it is kept (r10 S5). Dictation (microphone, engine, models, vocabulary), Read aloud
      // and Voice mode are what THIS BROWSER does; Voice mode also names the machine that runs the speech. Voice clean-up is the
      // machine's own `voice.yaml` prompts, shared by every device paired to it.
      settingsTab('voice', { icon: 'mic', group: 'audio', label: 'Dictation', order: 60, scope: 'device' }),
      settingsTab('voice-mode', {
        icon: 'audio-lines',
        group: 'audio',
        label: 'Voice mode',
        order: 61,
        scope: 'device',
      }),
      settingsTab('voice-reply', { icon: 'volume-2', group: 'audio', label: 'Read aloud', order: 62, scope: 'device' }),
      settingsTab('voice-cleanup', {
        icon: 'sparkles',
        group: 'audio',
        label: 'Voice clean-up',
        order: 63,
        scope: 'machine',
      }),
      // Speed-up keys: optional provider keys that make voice faster, kept apart from the voice settings themselves.
      settingsTab('speedup-keys', {
        icon: 'key-round',
        group: 'speedups',
        label: 'Keys in this browser',
        order: 70,
        scope: 'device',
      }),
      settingsTab('speedups', {
        icon: 'zap',
        group: 'speedups',
        label: 'Keys on this machine',
        order: 71,
        scope: 'machine',
      }),
    ],
    // What a person can change by asking a ferret (`fy setting`), each kept in this browser (`app/features/chat-settings/`).
    settables: [
      settable('voice.speed', {
        where: 'device',
        title: 'Reading speed',
        says: ['voice', 'speech', 'reading', 'talk', 'talks', 'fast', 'slow', 'speed', 'rate'],
        value: { kind: 'number', min: 0.8, max: 2, step: 0.1, less: 'slower', more: 'faster', unit: 'x' },
        // The computer's own voice has its own line, `replyVoice.speed` in `voice.yaml` (Settings, Voice, Voice mode, Computer's voice).
        note: 'This is for replies this device reads itself. The computer’s own voice has its own line: Settings, Voice, Voice mode, Computer’s voice.',
        page: { tab: 'voice-reply' },
      }),
      settable('voice.voice', {
        where: 'device',
        title: 'Voice',
        says: ['voice', 'accent', 'sound', 'woman', 'man', 'speaker'],
        value: { kind: 'named', maxLength: 200 },
        note: 'Each device has voices of its own. “best” is the device’s best voice.',
        page: { tab: 'voice-reply' },
      }),
      settable('voice.read-aloud', {
        where: 'device',
        title: 'Read replies aloud',
        says: ['read', 'aloud', 'speak', 'say', 'silent', 'quiet', 'voice'],
        value: { kind: 'switch' },
        page: { tab: 'voice-reply' },
      }),
      settable('voice.read-button', {
        where: 'device',
        title: 'Read aloud button on each reply',
        says: ['read', 'aloud', 'button'],
        value: { kind: 'switch' },
        page: { tab: 'voice-reply' },
      }),
      settable('voice.pause', {
        where: 'device',
        title: 'Pause before sending',
        says: ['voice', 'pause', 'wait', 'interrupt', 'interrupts', 'cuts', 'cut', 'soon', 'early'],
        value: {
          kind: 'choice',
          options: [
            { id: 'quick', label: 'Quick' },
            { id: 'normal', label: 'Normal' },
            { id: 'thinker', label: 'Thinker' },
          ],
          less: 'shorter',
          more: 'longer',
        },
        note: 'It counts from the next time voice mode is turned on.',
        page: { tab: 'voice-mode' },
      }),
    ],
  },
});

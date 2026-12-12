import { afterEach, describe, expect, test } from 'bun:test';
import { RouterProvider } from '@ferretry/app/testing';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import {
  SPEECH_ROW_ID,
  VoiceSettingsJump,
  voiceModeSettingsHref,
} from '../../../app/components/voice-settings-jump.tsx';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** B5-26: when nothing can run voice mode, the notice jumps to Settings › Voice mode for THIS machine, at the speech row. */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  window.history.replaceState(null, '', '/');
});

describe('the jump to voice settings', () => {
  test('it names the machine, the Audio tab and the exact row', () => {
    expect(voiceModeSettingsHref('desk-1')).toBe(`/d/desk-1/settings/voice/voice-mode#${SPEECH_ROW_ID}`);
    expect(SPEECH_ROW_ID).toBe('settings-voice-mode-speech');
  });

  test('the target picks the row: speech, the Keep audio row, or the dictation engines', () => {
    expect(voiceModeSettingsHref('desk-1', 'keep')).toBe(
      '/d/desk-1/settings/voice/voice-mode#settings-voice-mode-on-phone',
    );
    expect(voiceModeSettingsHref('desk-1', 'dictation')).toBe('/d/desk-1/settings/voice/voice');
  });

  test('on a machine page, pressing it opens that machine’s voice settings at the speech row', async () => {
    window.history.replaceState(null, '', '/d/desk-1/settings');
    mounted = await mount(
      <RouterProvider>
        <VoiceSettingsJump />
      </RouterProvider>,
    );
    const jump = mounted.container.querySelector('[data-voice-mode-settings-jump]') as HTMLElement;
    await interact(() => jump.click());
    expect(window.location.pathname).toBe('/d/desk-1/settings/voice/voice-mode');
    expect(window.location.hash).toBe(`#${SPEECH_ROW_ID}`);
  });

  test('with no router or no machine in the address, nothing is drawn (never a dead button)', async () => {
    mounted = await mount(<VoiceSettingsJump />);
    expect(mounted.container.querySelector('[data-voice-mode-settings-jump]')).toBeNull();
    await mounted.unmount();
    window.history.replaceState(null, '', '/settings');
    mounted = await mount(
      <RouterProvider>
        <VoiceSettingsJump />
      </RouterProvider>,
    );
    expect(mounted.container.querySelector('[data-voice-mode-settings-jump]')).toBeNull();
  });
});

describe('the notice over the composer', () => {
  const slot = (store: ReturnType<typeof createVoiceModeStore>) => (
    <RouterProvider>
      <VoiceModeSlot
        client={{ socket: undefined } as never}
        fallback={<textarea />}
        ferretId="ferret-1"
        store={store}
        turn={undefined}
      />
    </RouterProvider>
  );

  test('RED→GREEN B5-26 (before: a sentence and Dismiss, then nowhere to go): a notice that needs set-up carries the jump', async () => {
    window.history.replaceState(null, '', '/d/desk-1');
    const store = createVoiceModeStore();
    mounted = await mount(slot(store));
    await interact(() => store.end('ferret-1', 'Voice mode cannot listen yet.', undefined, 'speech'));
    expect(mounted.container.querySelector('[data-voice-mode-notice]')?.textContent).toContain('cannot listen yet');
    expect(mounted.container.querySelector('[data-voice-mode-settings-jump]')).not.toBeNull();
  });

  test('a plain notice has no jump', async () => {
    window.history.replaceState(null, '', '/d/desk-1');
    const store = createVoiceModeStore();
    mounted = await mount(slot(store));
    await interact(() => store.end('ferret-1', 'The machine stopped.'));
    expect(mounted.container.querySelector('[data-voice-mode-settings-jump]')).toBeNull();
  });
});

/** PROBE (not committed): a dictation running in the item's own box, then the item's sheet leaves (a press went to the chat). */
import { describe, expect, it } from 'bun:test';
import { DictationControl } from '../../../app/components/dictation-control.tsx';
import { DEFAULT_STT_SETTINGS } from '../../../app/lib/stt/stt-settings.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { fakeRecognitionProvider } from '../../support/app/browser-recognition.ts';
import { interact, mount, must } from '../../support/app/dom.ts';

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const settings = { ...DEFAULT_STT_SETTINGS, engine: 'browser' } as const;

describe('PROBE the item sheet leaves while its own box dictates', () => {
  for (const sayThenWait of ['final words', 'interim words'] as const) {
    it(`words said (${sayThenWait}) then the box unmounts`, async () => {
      const drafts = { item: 'typed before' };
      const rec = fakeRecognitionProvider({ endsOnStop: true });
      const box = (
        <div data-item="">
          <DictationControl
            daemon={daemon}
            draft={drafts.item}
            onDraftChange={next => {
              drafts.item = next.text;
            }}
            recognition={rec}
            settings={settings}
            shortcutHost={null}
            waveformRuntime={() => null}
          />
        </div>
      );
      const view = await mount(box);
      await interact(() =>
        must(view.container.querySelector<HTMLButtonElement>('[data-item] > button[aria-pressed]'), 'mic').click(),
      );
      await interact(() => rec.begin());
      await interact(() =>
        sayThenWait === 'final words'
          ? rec.result([{ text: 'and some more', final: true }])
          : rec.result([{ text: 'and some more', final: false }]),
      );
      await view.unmount();
      console.log(
        `PROBE ${sayThenWait}: draft=${JSON.stringify(drafts.item)} created=${rec.created} stops=${rec.recognition.stops} aborts=${rec.recognition.aborts}`,
      );
      expect(true).toBe(true);
    });
  }
});

import { afterEach, describe, expect, test } from 'bun:test';
import { formatSpokenTurn } from '@ferretry/plugin-conversation/contract';
import { VoiceMarkerBody } from '../../../app/components/voice-markers.tsx';
import { type Mounted, mount } from '../../support/app/dom.ts';

/**
 * The voice markers, drawn (`voice-markers.tsx`, a `conversation.row-body` panel): a spoken turn is quiet chips above the
 * person's words, never the raw `(voice)` or `[cut after: …]` text; any other message is the chat's own words.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const FALLBACK = <p data-fallback="">plain words</p>;
const draw = async (text: string) => {
  mounted = await mount(<VoiceMarkerBody fallback={FALLBACK} text={text} />);
  return mounted;
};

describe('VoiceMarkerBody', () => {
  test('a line the Board wrote passes through this panel untouched: the chat’s own words, not a marker', async () => {
    const view = await draw(
      'The owner pressed "Commit it" on the result of &F2. Then tell the owner here what you committed.',
    );
    expect(view.container.querySelector('[data-fallback]')?.textContent).toBe('plain words');
    expect(view.container.querySelector('[data-voice-marker]')).toBeNull();
  });

  test('draws a spoken turn as a “Spoken” chip and the words, with no raw marker anywhere', async () => {
    const view = await draw(formatSpokenTurn('check the logs'));
    expect(view.container.querySelector('[data-voice-marker="spoken"]')?.textContent).toBe('Spoken');
    expect(view.container.querySelector('p')?.textContent).toBe('check the logs');
    expect(view.container.textContent).not.toContain('(voice');
  });

  test('draws where the person cut in as a second chip', async () => {
    const note = '[cut after: "I found two files"]';
    const view = await draw(formatSpokenTurn('use the other one', note));
    const chips = [...view.container.querySelectorAll('[data-voice-marker]')].map(chip => chip.textContent);
    expect(chips).toEqual(["You cut in after: 'I found two files'", 'Spoken']);
    expect(view.container.textContent).not.toContain('[cut after');
  });

  test('draws the ON marker as a quiet chip beside Spoken, in the same bubble as the words', async () => {
    const view = await draw(formatSpokenTurn('check the logs', undefined, true));
    const chips = [...view.container.querySelectorAll('[data-voice-marker]')].map(chip => chip.textContent);
    expect(chips).toEqual(['Voice mode on', 'Spoken']);
    expect(view.container.querySelector('p')?.textContent).toBe('check the logs');
    expect(view.container.textContent).not.toContain('(voice');
  });

  test('draws a cut note, the ON marker and Spoken as three chips, each key unique', async () => {
    const view = await draw(formatSpokenTurn('use the other one', '[cut after: "two files"]', true));
    const kinds = [...view.container.querySelectorAll('[data-voice-marker]')].map(chip =>
      chip.getAttribute('data-voice-marker'),
    );
    expect(kinds).toEqual(['cut', 'entry', 'spoken']);
  });

  test('a message that says voice mode is off is plain text: there is no off marker', async () => {
    const view = await draw('(voice mode off) back to normal');
    expect(view.container.querySelector('[data-voice-markers]')).toBeNull();
  });

  test('leaves any other message as the chat’s own words', async () => {
    const view = await draw('(voice mail) call me back');
    expect(view.container.querySelector('[data-fallback]')?.textContent).toBe('plain words');
    expect(view.container.querySelector('[data-voice-markers]')).toBeNull();
  });
});

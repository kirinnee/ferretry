import { describe, expect, test } from 'bun:test';
import { readVoiceMessage } from '@ferretry/plugin-conversation/contract';
import { VOICE_ENTRY_MESSAGE } from '../../contract/index.ts';

/**
 * What voice mode tells the ferret when it is entered (round 8): speak first, assume nobody is looking, keep it short, never
 * read out what is on screen, and point at the screen by saying it is "in our chat". Pinned in words so a change shows in review.
 */
describe('the voice-mode entry message', () => {
  test('is the entry marker the chat draws as one chip, with no words of the person', () => {
    expect(readVoiceMessage(VOICE_ENTRY_MESSAGE)).toEqual({ markers: [{ kind: 'entry' }], words: '' });
  });

  test('says to speak a short reply FIRST, before any tool or long work', () => {
    expect(VOICE_ENTRY_MESSAGE).toContain('Speak a short reply first, before any tool or long work');
    expect(VOICE_ENTRY_MESSAGE).toContain('Sure, checking the logs now.');
  });

  test('says the person is not looking at the screen and only listens', () => {
    expect(VOICE_ENTRY_MESSAGE).toContain('not looking at the screen');
  });

  test('says never to read out code, tables, long lists or paths, and to keep spoken lines short', () => {
    expect(VOICE_ENTRY_MESSAGE).toContain('never read out code, tables, long lists or paths');
    expect(VOICE_ENTRY_MESSAGE).toContain('keep every spoken line short');
  });

  test('says to point at something visual by saying it is in our chat', () => {
    expect(VOICE_ENTRY_MESSAGE).toContain('put it in our chat');
  });
});

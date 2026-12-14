import { describe, expect, test } from 'bun:test';
import { readVoiceMessage } from '@ferretry/plugin-conversation/contract';
import { VOICE_EXIT_MESSAGE } from '../../contract/index.ts';

/** The exit message is sent at once, so it must not make the ferret answer it: it says so in plain words. */
describe('the voice-mode exit message', () => {
  test('is the exit marker the chat draws as one chip, with no words of the person', () => {
    expect(readVoiceMessage(VOICE_EXIT_MESSAGE)).toEqual({ markers: [{ kind: 'exit' }], words: '' });
  });

  test('tells the ferret to carry on if mid-task, otherwise that no reply is needed', () => {
    expect(VOICE_EXIT_MESSAGE).toContain('If you are in the middle of a task, carry on with it;');
    expect(VOICE_EXIT_MESSAGE).toContain('otherwise no reply is needed to this message.');
  });

  test('still says to stop writing <voice> lines and answer in normal text', () => {
    expect(VOICE_EXIT_MESSAGE).toContain('stop writing <voice> lines');
    expect(VOICE_EXIT_MESSAGE).toContain('normal text');
  });
});

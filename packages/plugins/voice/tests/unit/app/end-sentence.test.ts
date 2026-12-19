import { describe, expect, test } from 'bun:test';
import { closedBeforeSpeaking, refusalSentence } from '../../../app/lib/stream/end-sentence.ts';

describe('what to say when a voice stream ends without a sentence', () => {
  test('each named close has its own plain sentence', () => {
    expect(refusalSentence(4408, 'desk')).toBe('desk stopped hearing this device.');
    expect(refusalSentence(4429, 'desk')).toBe('desk is already serving voice chats.');
    expect(refusalSentence(4450, 'desk')).toBe('desk could not keep up.');
    expect(refusalSentence(4401, 'desk')).toBe('This device may no longer use voice on this machine.');
    expect(refusalSentence(4403, 'desk')).toContain('permission');
    expect(refusalSentence(1006, 'desk')).toBe('Lost desk (closed 1006).');
  });

  test('voice mode says its own end in the same sentences', () => {
    expect(refusalSentence(4408, 'desk', 'voice mode')).toBe('desk stopped hearing this device, so voice mode ended.');
    expect(refusalSentence(4450, 'desk', 'voice mode')).toBe('desk could not keep up, so voice mode ended.');
    expect(refusalSentence(1006, 'desk', 'voice mode')).toBe('Lost desk (closed 1006). Voice mode ended.');
  });

  test('Hear it names a known close, and says only "closed before it spoke" for any other', () => {
    expect(closedBeforeSpeaking(4408, 'desk')).toBe('desk stopped hearing this device.');
    expect(closedBeforeSpeaking(1006, 'desk')).toBe('The connection to desk closed before it spoke.');
    expect(closedBeforeSpeaking(undefined, 'desk')).toBe('The connection to desk closed before it spoke.');
  });
});

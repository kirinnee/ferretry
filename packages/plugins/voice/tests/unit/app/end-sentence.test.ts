import { describe, expect, test } from 'bun:test';
import { STREAM_CLOSES } from '../../../contract/index.ts';
import {
  closedBeforeSpeaking,
  closeSentence,
  gaveUpSentence,
  refusalSentence,
  tooManyConnections,
} from '../../../app/lib/stream/end-sentence.ts';

describe('4429 has two meanings', () => {
  const machine = { ...STREAM_CLOSES.busy };
  // The words of the relay and of the listener, as they arrive.
  const links = ['too many connections', 'session limit reached', 'too many sessions are awaiting a credential'];

  test('the machine whose voice chats are taken says so', () => {
    expect(tooManyConnections(machine)).toBe(false);
    expect(closeSentence(machine, 'desk')).toBe('desk is already serving voice chats.');
    expect(gaveUpSentence(machine, 'desk')).toBe('desk is already serving voice chats.');
  });

  test.each(links)('a full link (%s) is never said to be about voice chats', reason => {
    const ended = { code: 4429, reason };
    expect(tooManyConnections(ended)).toBe(true);
    for (const said of [
      closeSentence(ended, 'desk'),
      gaveUpSentence(ended, 'desk'),
      closedBeforeSpeaking(ended, 'desk'),
    ])
      expect(said).toBe('Too many connections just now. Try again in a minute.');
  });

  test('a call that gave up says the machine’s own words first, then a named close, then that it is lost', () => {
    expect(gaveUpSentence({ code: 4429, reason: 'x', sentence: 'Its own words.' }, 'desk')).toBe('Its own words.');
    expect(gaveUpSentence({ code: 4450, reason: '' }, 'desk')).toBe('desk could not keep up, so voice mode ended.');
    expect(gaveUpSentence({ code: 1006, reason: '' }, 'desk')).toContain('Lost desk and could not reconnect');
  });
});

describe('what to say when a voice stream ends without a sentence', () => {
  test('each named close has its own plain sentence', () => {
    expect(refusalSentence(4408, 'desk')).toBe('desk stopped hearing this device.');
    expect(refusalSentence(4429, 'desk')).toBe('desk is already serving voice chats.');
    expect(refusalSentence(4450, 'desk')).toBe('desk could not keep up.');
    expect(refusalSentence(4401, 'desk')).toBe('This device may no longer use voice on this machine.');
    expect(refusalSentence(4403, 'desk')).toContain('permission');
    // Never "lost", never a number: the machine is there, it has no room.
    for (const said of [
      refusalSentence(4413, 'desk', 'voice mode'),
      closeSentence(STREAM_CLOSES.noRoom, 'desk', 'voice mode'),
      closedBeforeSpeaking(STREAM_CLOSES.noRoom, 'desk'),
    ])
      expect(said).toBe('There is not enough free memory for voice on desk right now.');
    expect(refusalSentence(1006, 'desk')).toBe('Lost desk (closed 1006).');
  });

  test('voice mode says its own end in the same sentences', () => {
    expect(refusalSentence(4408, 'desk', 'voice mode')).toBe('desk stopped hearing this device, so voice mode ended.');
    expect(refusalSentence(4450, 'desk', 'voice mode')).toBe('desk could not keep up, so voice mode ended.');
    expect(refusalSentence(1006, 'desk', 'voice mode')).toBe('Lost desk (closed 1006). Voice mode ended.');
  });

  test('Hear it names a known close, and says only "closed before it spoke" for any other', () => {
    expect(closedBeforeSpeaking({ code: 4408, reason: '' }, 'desk')).toBe('desk stopped hearing this device.');
    expect(closedBeforeSpeaking({ code: 1006, reason: '' }, 'desk')).toBe(
      'The connection to desk closed before it spoke.',
    );
    expect(closedBeforeSpeaking({ code: undefined, reason: '' }, 'desk')).toBe(
      'The connection to desk closed before it spoke.',
    );
  });
});

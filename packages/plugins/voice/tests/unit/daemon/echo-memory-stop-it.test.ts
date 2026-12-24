import { describe, expect, test } from 'bun:test';
import { isStopWordOnly } from '../../../contract/index.ts';
import { isStopItOnly, overReplyDrop, type OverReplyInput } from '../../../daemon/lib/stream/echo-memory.ts';

/**
 * "Stop it." said over the reply is the cut itself, like "Stop.": the page has already stopped the reply on it, so it is no
 * message. Only as the WHOLE utterance and only over a playing reply: "stop it from printing" is an instruction and goes out, and
 * "Stop it." in silence is as it always was.
 */
const input = (text: string, over: boolean): OverReplyInput => ({
  text,
  chat: true,
  over,
  near: false,
  recent: [],
  recentRead: [],
  log: { info: () => undefined },
  stream: 's1',
  turn: 1,
});

describe('"Stop it." over the reply', () => {
  test.each(['Stop it.', 'stop it', 'Stop it!', 'Stop it, er.', 'Uh, stop it.', 'STOP IT'])(
    '%s over a reply is the cut, no message',
    text => {
      expect(overReplyDrop(input(text, true))).toBe('stop_word');
    },
  );

  test.each([
    'stop it from printing',
    'Stop it, use the other file.',
    'Please stop it.',
    'Stop it now.',
    'Do not stop it.',
  ])('%s over a reply is a message', text => {
    expect(overReplyDrop(input(text, true))).toBeUndefined();
  });

  test('"Stop it." with no reply playing is as today: a message', () => {
    expect(overReplyDrop(input('Stop it.', false))).toBeUndefined();
  });

  test('a dictation turn is never dropped', () => {
    expect(overReplyDrop({ ...input('Stop it.', true), chat: false })).toBeUndefined();
  });

  test('the bare-stop rule everyone else reads is not widened: "Stop it." is still not a bare stop word', () => {
    expect(isStopWordOnly('Stop it.')).toBe(false);
    expect(isStopItOnly('Stop it.')).toBe(true);
    expect(isStopItOnly('Stop.')).toBe(false);
  });
});

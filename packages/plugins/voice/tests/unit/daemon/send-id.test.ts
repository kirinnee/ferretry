import { describe, expect, test } from 'bun:test';
import { sendIdOf } from '../../../daemon/lib/stream/send-id.ts';

describe('the send id of a voice stream', () => {
  test('one id per turn, apart from the note and the stop of the same number', () => {
    expect([
      sendIdOf('80ae1814009e', 1),
      sendIdOf('80ae1814009e', 1, 'heard'),
      sendIdOf('80ae1814009e', 1, 'stop'),
    ]).toEqual(['80ae1814009e-1', '80ae1814009e-heard-1', '80ae1814009e-stop-1']);
  });

  test('every id can name the file a long message to a busy ferret goes by (a colon could not: the message was held)', () => {
    for (const kind of [undefined, 'heard', 'stop'] as const)
      expect(sendIdOf('80ae1814009e', 9_998, kind)).toMatch(/^[a-z0-9_-]{1,128}$/u);
  });
});

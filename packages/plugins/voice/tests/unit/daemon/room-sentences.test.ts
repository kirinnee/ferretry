import { describe, expect, test } from 'bun:test';
import { decodeDownlinkUnit, type StreamSnapshot, UNIT_SAMPLES } from '../../../contract/index.ts';
import * as room from '../../../daemon/lib/room/room-keeper.ts';
import { packUnit } from '../../../daemon/lib/stream/units.ts';

const GB = 1e9;
/** Every sentence the room can end a call with: the fixed ones as they are exported, a refusal for every model with the longest numbers. */
const FIXED = Object.entries(room).flatMap(([name, value]) =>
  typeof value === 'string' ? [[name, value] as const] : [],
);
const REFUSALS = (Object.keys(room.MODEL_NEEDS) as room.VoiceModel[]).flatMap(model =>
  [true, false].flatMap(fast =>
    [99.8, 98.85, 10.5].map(
      free => [`${model}, ${free} free, ${fast}`, room.doesNotFit(model, 99.9 * GB, free * GB, fast)] as const,
    ),
  ),
);

describe('a sentence that says why a call ends can never fail to arrive', () => {
  test('all of them are looked at, each way out once at least', () => {
    expect(FIXED.length).toBeGreaterThanOrEqual(6);
    const said = REFUSALS.map(([, sentence]) => sentence).join(' ');
    for (const way of ['press Remove, then Install', '“Google, small”', 'on your own device', 'try again.'])
      expect(said).toContain(way);
  });

  test.each([...FIXED, ...REFUSALS])(
    '%s fits the smallest unit, beside sound and the last turn, and arrives as it was',
    (_name, sentence) => {
      const base: StreamSnapshot = {
        v: 2,
        state: 'listening',
        nonce: 'aaaaaaaaaaaaaaaa',
        turn: 999_999,
        scanned: 9_999_999,
        last: { turn: 999_998, outcome: 'sent' },
        error: { code: 'voice_no_memory', message: sentence },
      };
      const packets = Array.from({ length: 5 }, () => new Uint8Array(80));
      for (const linkClass of ['a', 'clean'] as const) {
        const unit = packUnit({
          linkClass,
          base,
          words: undefined,
          reply: {
            state: 'ready',
            sound: { audio: { id: 999, samples: 5 * UNIT_SAMPLES, last: false }, packets },
          },
        });
        expect(decodeDownlinkUnit(linkClass, unit).snapshot.error?.message).toBe(sentence);
      }
    },
  );
});

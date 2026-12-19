import { describe, expect, test } from 'bun:test';
import { Corrector } from '../../../daemon/lib/stream/correct.ts';
import { extractTerms } from '../../../daemon/lib/stream/context-terms.ts';

describe('conversation repairs preserve playback commands', () => {
  test.each(['Stop.', 'wait', 'Hold on.', 'Shut up.', 'Pause.', 'Cancel.', 'Stop, er.', 'Okay, stop.', 'No.'])(
    'keeps %p exactly as heard in both interim and final text',
    said => {
      const terms = extractTerms(['I checked with Kansell this morning.']);
      let asked = false;
      const corrector = new Corrector({
        parts: () => ({
          streamId: 'stop-regression',
          terms: () => {
            asked = true;
            return terms;
          },
          log: { info: () => undefined },
        }),
        ferretId: () => 'review-ferret',
      });
      expect(corrector.fix(said)).toBe(said);
      expect(corrector.final(said, 1)).toBe(said);
      expect(asked).toBe(false);
    },
  );
});

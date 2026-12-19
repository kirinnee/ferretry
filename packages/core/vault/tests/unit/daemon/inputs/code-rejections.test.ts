import { describe, it } from 'bun:test';
import should from 'should';
import {
  CODE_REJECTION_LIMIT,
  CODE_REJECTION_WINDOW_MS,
  CodeRejections,
} from '../../../../daemon/lib/inputs/code-rejections.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';

describe('codes a site refused (W1-18)', () => {
  it('should ask again until the limit, then stop and start counting again', () => {
    const rejections = new CodeRejections();
    const verdicts = [1, 2, 3, 4].map(second => rejections.record('GITHUB', second * 1000));

    should(CODE_REJECTION_LIMIT).equal(3);
    should(verdicts).eql(['ask-again', 'ask-again', 'stop', 'ask-again']);
  });

  it('should count each account on its own', () => {
    const rejections = new CodeRejections();

    should(['A', 'B', 'A', 'B'].map(account => rejections.record(account, 0))).eql([
      'ask-again',
      'ask-again',
      'ask-again',
      'ask-again',
    ]);
  });

  it('should forget a rejection once the window has passed', () => {
    const rejections = new CodeRejections();
    rejections.record('A', 0);
    rejections.record('A', 1);

    // The first two are now out of the window, so these two are the first and second of a new count.
    should(rejections.record('A', CODE_REJECTION_WINDOW_MS + 1)).equal('ask-again');
    should(rejections.record('A', CODE_REJECTION_WINDOW_MS + 2)).equal('ask-again');
    should(rejections.record('A', CODE_REJECTION_WINDOW_MS + 3)).equal('stop');
  });
});

describe('letting a typed value go at once (W1-18)', () => {
  const clock = { now: () => 1_000 };

  it('should release only the values held under that card, never a secure copy', () => {
    const values = new EphemeralValues(clock);
    values.hold('s1', '123456', 'A1');
    values.hold('s1', '654321', 'A2');
    values.holdUntil('s1', 'copied-secret', '[sealed:x]', 60_000);

    values.release('s1', 'A1');
    values.release('s1', 'A9');
    values.release('other', 'A1');

    should(values.heldCount('s1')).equal(2);
    should(values.scrub('s1', 'a 123456 b 654321 c copied-secret')).not.containEql('654321');
    should(values.scrub('s1', 'a 123456 b')).equal('a 123456 b');
  });
});

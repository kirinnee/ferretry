import { describe, it } from 'bun:test';
import should from 'should';
import {
  CODE_REJECTION_LIMIT,
  CODE_REJECTION_WINDOW_MS,
  CodeRejections,
} from '../../../../daemon/lib/inputs/code-rejections.ts';

describe('codes a site refused (W1-18)', () => {
  it('should ask again until the limit, then stop, and keep stopping until the window ends', () => {
    const rejections = new CodeRejections();
    const verdicts = [1, 2, 3, 4].map(second => rejections.record('github.com', second * 1000));

    should(CODE_REJECTION_LIMIT).equal(3);
    should(verdicts).eql(['ask-again', 'ask-again', 'stop', 'stop']);
    should(rejections.stopped('github.com', 5_000)).be.true();
  });

  it('should count each place on its own', () => {
    const rejections = new CodeRejections();

    should(['a.com', 'b.com', 'a.com', 'b.com'].map(place => rejections.record(place, 0))).eql([
      'ask-again',
      'ask-again',
      'ask-again',
      'ask-again',
    ]);
    should(rejections.stopped('a.com', 0)).be.false();
  });

  it('should keep the stop after it, and let it go once the window has passed', () => {
    const rejections = new CodeRejections();
    for (const at of [0, 1, 2]) rejections.record('a.com', at);

    should(rejections.stopped('a.com', 3)).be.true();
    should(rejections.stopped('a.com', CODE_REJECTION_WINDOW_MS - 1)).be.true();
    should(rejections.stopped('a.com', CODE_REJECTION_WINDOW_MS + 2)).be.false();
    should(rejections.stopped('never-seen.com', 0)).be.false();
  });

  it('should forget a rejection once the window has passed', () => {
    const rejections = new CodeRejections();
    rejections.record('a.com', 0);
    rejections.record('a.com', 1);

    // The first two are now out of the window, so these two are the first and second of a new count.
    should(rejections.record('a.com', CODE_REJECTION_WINDOW_MS + 1)).equal('ask-again');
    should(rejections.record('a.com', CODE_REJECTION_WINDOW_MS + 2)).equal('ask-again');
    should(rejections.record('a.com', CODE_REJECTION_WINDOW_MS + 3)).equal('stop');
  });
});

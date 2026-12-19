/**
 * The live-words state every showing-as-you-speak engine reports, and the one helper that joins it into a line.
 * (The 0.6B model's own re-reading of a rolling window was removed with that engine, V-6b.)
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { joinWords, MIN_SPEECH_SAMPLES, NEAR_LIVE_PAUSED_COPY } from '../../../../app/lib/stt/near-live.ts';

describe('joinWords', () => {
  it('joins the non-empty parts with single spaces', () => {
    should(joinWords(' hello ', '', 'world  ')).equal('hello world');
    should(joinWords('', ' ')).equal('');
  });
});

describe('the shared constants', () => {
  it('treats a take shorter than a quarter of a second as a tap, not speech', () => {
    should(MIN_SPEECH_SAMPLES).equal(4_000);
  });

  it('says why live words paused, verbatim', () => {
    should(NEAR_LIVE_PAUSED_COPY).equal('live words paused — device too slow');
  });
});

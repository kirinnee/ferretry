/**
 * Proves every engine card carries the research benchmark's numbers, said the same way: word error
 * rates for everyday and technical speech with the key terms caught, and the wait after Stop with the
 * memory used.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import { ON_DEVICE_MODELS } from '../../../../app/lib/stt/model-catalog.ts';
import { RESEARCH } from '../../../../app/lib/stt/research-numbers.ts';

describe('the research numbers', () => {
  it('are on every on-device engine, from the one benchmark', () => {
    // TinyASR was measured by another yardstick and carries no research row.
    for (const model of ON_DEVICE_MODELS.filter(entry => entry.family !== 'tinyasr')) {
      should(Object.values(RESEARCH)).containEql(model.measured);
      // The Google live transcriber was measured later, with its own where and its own sentences (below).
      if (model.id === 'google-audio-transcriber') continue;
      should(model.measured?.where).startWith('research benchmark');
      should(model.measured?.accuracy).match(/WER on everyday speech; .* on technical speech, \d+ of 33 key terms$/u);
      should(model.measured?.speed).match(/from Stop to text; .* of memory$/u);
    }
  });

  it('say how the Google live transcriber was measured, and what was not', () => {
    should(RESEARCH.googleAudioTranscriber.where).containEql('quarter of one core');
    should(RESEARCH.googleAudioTranscriber.accuracy).containEql('the 33 key terms were not run');
    should(RESEARCH.googleAudioTranscriber.speed).startWith('8.2 s from Stop to text');
  });

  it('say Parakeet 110M is quick on a phone', () => {
    should(RESEARCH.parakeetTdt110m.speed).startWith('1.7 s from Stop to text');
  });
});

/**
 * Proves TinyASR's language table: each language belongs to the first pack that has it (English takes the first
 * pack, one value in one place), a language no pack has is `null`, and a device language tag reads as its two
 * letters.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import {
  dictationLanguage,
  isTinyPackId,
  languageOfTag,
  MEASURED_LANGUAGES,
  TINY_LANGUAGES,
  TINY_PACK_IDS,
  TINY_PACKS,
  tinyPackFor,
  visibleModels,
} from '../../../../app/lib/stt/tiny-packs.ts';

describe('tinyPackFor', () => {
  it('gives English to the first pack and every other language to the pack that has it', () => {
    should(tinyPackFor('en')?.id).equal('tinyasr-en-ru-uk');
    should(tinyPackFor('ru')?.id).equal('tinyasr-en-ru-uk');
    should(tinyPackFor('uk')?.id).equal('tinyasr-en-ru-uk');
    for (const code of ['es', 'it', 'pt']) should(tinyPackFor(code)?.id).equal('tinyasr-en-es-it-pt');
    for (const code of ['fr', 'de']) should(tinyPackFor(code)?.id).equal('tinyasr-fr-de');
  });

  it('has no pack for a language it does not speak', () => {
    should(tinyPackFor('ja')).be.null();
    should(tinyPackFor('zh')).be.null();
    should(tinyPackFor(null)).be.null();
  });

  it('lists every language once, and the measured ones are all spoken', () => {
    should(TINY_LANGUAGES).deepEqual(['en', 'ru', 'uk', 'es', 'it', 'pt', 'fr', 'de']);
    for (const code of MEASURED_LANGUAGES) should(TINY_LANGUAGES).containEql(code);
  });

  it('keeps each pack id a lowercase slug the catalog accepts, and a model file named after it', () => {
    for (const pack of TINY_PACKS) {
      should(pack.id).equal(`tinyasr-${pack.file}`);
      should(/^[a-z0-9][a-z0-9-]{1,39}$/u.test(pack.id)).equal(true);
      should(isTinyPackId(pack.id)).equal(true);
    }
    should(TINY_PACK_IDS.length).equal(3);
    should(isTinyPackId('parakeet-tdt-110m')).equal(false);
    should(isTinyPackId(null)).equal(false);
  });
});

describe('the language dictation is heard in', () => {
  it('reads a device tag as its two letters, in lowercase', () => {
    should(languageOfTag('de-CH')).equal('de');
    should(languageOfTag('EN_us')).equal('en');
    should(languageOfTag('fr')).equal('fr');
    should(languageOfTag('')).be.null();
    should(languageOfTag(null)).be.null();
    should(languageOfTag('1234')).be.null();
  });

  it('takes the person’s pick over the device’s', () => {
    should(dictationLanguage('es', 'en-US')).equal('es');
    should(dictationLanguage(null, 'en-US')).equal('en');
    should(dictationLanguage(null, undefined)).be.null();
  });
});

describe('visibleModels: one TinyASR card', () => {
  const models = [
    { id: 'parakeet-tdt-110m' },
    { id: 'google-audio-transcriber' },
    ...TINY_PACK_IDS.map(id => ({ id })),
  ];
  const ids = (language: string | null, chosen: string | null): string[] =>
    visibleModels(models, language, chosen).map(model => model.id);

  it('keeps every other engine and shows the one pack of the language', () => {
    should(ids('en', null)).eql(['parakeet-tdt-110m', 'google-audio-transcriber', 'tinyasr-en-ru-uk']);
    should(ids('de', null)).eql(['parakeet-tdt-110m', 'google-audio-transcriber', 'tinyasr-fr-de']);
    should(ids('es', null)).eql(['parakeet-tdt-110m', 'google-audio-transcriber', 'tinyasr-en-es-it-pt']);
  });

  it('shows no TinyASR card for a language no pack has, or none known', () => {
    should(ids('ja', null)).eql(['parakeet-tdt-110m', 'google-audio-transcriber']);
    should(ids(null, null)).eql(['parakeet-tdt-110m', 'google-audio-transcriber']);
  });

  it('never hides the pack that was chosen, even when the language moved on', () => {
    should(ids('de', 'tinyasr-en-ru-uk')).eql([
      'parakeet-tdt-110m',
      'google-audio-transcriber',
      'tinyasr-en-ru-uk',
      'tinyasr-fr-de',
    ]);
  });
});

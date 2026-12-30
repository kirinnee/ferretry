/**
 * Proves the default engine. TinyASR is the default only for a device that never chose: a chosen engine always
 * stays, a device that holds today's model (Parakeet 110M) keeps it until TinyASR is installed, a device that
 * holds neither gets TinyASR, a language TinyASR does not have keeps today's model, and what has not been read
 * yet counts as "holds today's model" so no take starts on a model nobody asked for.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import {
  CLASSIC_ENGINE,
  type DefaultContext,
  defaultOnDeviceEngine,
  deviceClassOf,
  effectiveEngine,
  heldFromPhases,
  lighterOffer,
  lightEngineFor,
  NOTHING_READ,
} from '../../../../app/lib/stt/engine-defaults.ts';
import { onDeviceModel } from '../../../../app/lib/stt/model-catalog.ts';

const page = (coarse: boolean | null, deviceMemory?: unknown) => ({
  ...(coarse === null ? {} : { matchMedia: (query: string) => ({ matches: coarse && query === '(pointer: coarse)' }) }),
  ...(deviceMemory === undefined ? {} : { navigator: { deviceMemory } }),
});

const context = (language: string | null, classic: boolean | null, light: boolean | null = false): DefaultContext => ({
  language,
  held: { classic, light },
});

describe('deviceClassOf', () => {
  it('calls a touch-first device or one with at most 4 GB a phone, anything else a computer', () => {
    should(deviceClassOf(page(true))).equal('phone');
    should(deviceClassOf(page(false, 4))).equal('phone');
    should(deviceClassOf(page(false, 0.5))).equal('phone');
    should(deviceClassOf(page(false, 8))).equal('computer');
    should(deviceClassOf(page(false, 'lots'))).equal('computer');
    should(deviceClassOf(page(null))).equal('computer');
  });
});

describe('the default on-device engine', () => {
  it('is TinyASR on a device that holds nothing of today’s model', () => {
    should(defaultOnDeviceEngine(context('en', false))).equal('tinyasr-en-ru-uk');
    should(defaultOnDeviceEngine(context('de', false))).equal('tinyasr-fr-de');
    should(defaultOnDeviceEngine(context('es', false))).equal('tinyasr-en-es-it-pt');
  });

  it('keeps today’s model while the device holds it and TinyASR is not installed', () => {
    should(defaultOnDeviceEngine(context('en', true, false))).equal(CLASSIC_ENGINE);
  });

  it('takes TinyASR over once it is installed, even where today’s model is held', () => {
    should(defaultOnDeviceEngine(context('en', true, true))).equal('tinyasr-en-ru-uk');
    should(defaultOnDeviceEngine(context('en', false, true))).equal('tinyasr-en-ru-uk');
  });

  it('holds today’s model for the moment before storage has been read', () => {
    should(defaultOnDeviceEngine({ language: 'en', held: NOTHING_READ })).equal(CLASSIC_ENGINE);
    should(defaultOnDeviceEngine(context('en', null, true))).equal('tinyasr-en-ru-uk');
  });

  it('keeps today’s model where TinyASR does not have the language, installed or not', () => {
    should(defaultOnDeviceEngine(context('ja', false, true))).equal(CLASSIC_ENGINE);
    should(defaultOnDeviceEngine(context(null, false))).equal(CLASSIC_ENGINE);
  });
});

describe('effectiveEngine', () => {
  it('keeps the device’s own choice, whatever it holds', () => {
    should(effectiveEngine('google-audio-transcriber', 'browser', context('en', false, true))).equal(
      'google-audio-transcriber',
    );
    should(effectiveEngine('browser', null, context('en', false))).equal('browser');
    should(effectiveEngine(CLASSIC_ENGINE, null, context('en', false, true))).equal(CLASSIC_ENGINE);
  });

  it('honours a machine default of browser voice', () => {
    should(effectiveEngine(null, 'browser', context('en', false))).equal('browser');
  });

  it('reads a machine default of "parakeet" as an engine on this device, which follows the default', () => {
    should(effectiveEngine(null, 'parakeet', context('en', false))).equal('tinyasr-en-ru-uk');
    should(effectiveEngine(null, null, context('en', false))).equal('tinyasr-en-ru-uk');
    should(effectiveEngine(null, 'parakeet', context('en', true))).equal(CLASSIC_ENGINE);
  });

  it('names catalog models only', () => {
    for (const language of ['en', 'de', 'es', 'ja']) {
      const id = defaultOnDeviceEngine(context(language, false));
      should(onDeviceModel(id)).not.be.null();
    }
  });
});

describe('the offer of the lighter model', () => {
  it('is made to a device that never chose and holds today’s model but not TinyASR', () => {
    should(lighterOffer(null, context('en', true, false))).equal('tinyasr-en-ru-uk');
  });

  it('is not made to a device that chose, holds nothing, holds TinyASR, is unread, or has an unspoken language', () => {
    should(lighterOffer(CLASSIC_ENGINE, context('en', true, false))).be.null();
    should(lighterOffer(null, context('en', false, false))).be.null();
    should(lighterOffer(null, context('en', true, true))).be.null();
    should(lighterOffer(null, { language: 'en', held: NOTHING_READ })).be.null();
    should(lighterOffer(null, context('ja', true, false))).be.null();
  });

  it('names TinyASR’s pack for a language, or none', () => {
    should(lightEngineFor('en')).equal('tinyasr-en-ru-uk');
    should(lightEngineFor('pt')).equal('tinyasr-en-es-it-pt');
    should(lightEngineFor('ja')).be.null();
    should(lightEngineFor(null)).be.null();
  });
});

describe('what a device holds, read from the install phases', () => {
  it('counts today’s model as held from the first byte, and not as held when absent or unsupported', () => {
    should(heldFromPhases('installed', 'absent').classic).equal(true);
    should(heldFromPhases('partial', 'absent').classic).equal(true);
    should(heldFromPhases('installing', 'absent').classic).equal(true);
    should(heldFromPhases('absent', 'absent').classic).equal(false);
    should(heldFromPhases('unsupported', 'absent').classic).equal(false);
  });

  it('is "not read" while a voice is checking or being removed, and TinyASR counts only once installed', () => {
    should(heldFromPhases('checking', 'checking')).deepEqual({ classic: null, light: null });
    should(heldFromPhases('removing', 'removing')).deepEqual({ classic: null, light: null });
    should(heldFromPhases('installed', 'installing').light).equal(false);
    should(heldFromPhases('installed', 'partial').light).equal(false);
    should(heldFromPhases('installed', 'installed').light).equal(true);
    should(heldFromPhases('none', 'none')).deepEqual({ classic: null, light: false });
  });
});

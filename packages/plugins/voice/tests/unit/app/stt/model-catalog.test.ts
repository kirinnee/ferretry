/**
 * Proves the on-device model catalog holds every entry to the pinning rules — an immutable
 * `resolve/<commit>` URL in the entry's own repository, an exact size, a SHA-256 — and that the
 * shipped catalog keeps them. Each broken copy below is one rule broken once, so a failure names it.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import {
  modelBundle,
  ON_DEVICE_MODEL_IDS,
  ON_DEVICE_MODELS,
  type OnDeviceModel,
  onDeviceModel,
  runtimeBundle,
  SPEECH_RUNTIMES,
  type SpeechRuntime,
  validateModelCatalog,
} from '../../../../app/lib/stt/model-catalog.ts';
import { PARAKEET_TDT_110M_MODEL, type SherpaCatalogModel } from '../../../../app/lib/stt/sherpa-models.ts';

const COMMIT = 'a'.repeat(40);
const SHA = 'b'.repeat(64);

const model = (overrides: Partial<OnDeviceModel> = {}): OnDeviceModel =>
  ({
    ...PARAKEET_TDT_110M_MODEL,
    source: { repository: 'org/model', revision: COMMIT },
    files: [
      {
        role: 'encoder',
        label: 'Encoder',
        url: `https://huggingface.co/org/model/resolve/${COMMIT}/encoder.onnx`,
        bytes: 10,
        sha256: SHA,
      },
    ],
    ...overrides,
  }) as OnDeviceModel;

const sharedRuntime: SpeechRuntime = {
  id: 'sherpa-onnx',
  label: 'Test runtime',
  version: '1.0.0',
  licence: 'MIT',
  file: { role: 'runtime', label: 'Speech runtime', bytes: 5, sha256: SHA },
  shared: { cache: 'fy:voice:runtime-test', keyRoot: '/fy-stt/runtime/test' },
};

/** The item at `index`, which the test has just made exist. */
const at = <T>(items: readonly T[], index: number): T => {
  const item = items[index];
  if (item === undefined) throw new Error(`no item ${index}`);
  return item;
};

const only = <T>(item: T | undefined): T => at(item === undefined ? [] : [item], 0);

describe('the shipped catalog', () => {
  it('keeps every pinning rule (the open pins of TinyASR allowed here, and listed by tiny-models.test.ts)', () => {
    should(validateModelCatalog(ON_DEVICE_MODELS, SPEECH_RUNTIMES, { allowPending: true })).eql([]);
  });

  it('lists the models in the id order Settings shows', () => {
    should(ON_DEVICE_MODELS.map(entry => entry.id)).eql([...ON_DEVICE_MODEL_IDS]);
  });

  it('ships Parakeet 110M, Parakeet 0.6B · live and the three TinyASR packs', () => {
    should([...ON_DEVICE_MODEL_IDS]).eql([
      'parakeet-tdt-110m',
      'google-audio-transcriber',
      'tinyasr-en-ru-uk',
      'tinyasr-en-es-it-pt',
      'tinyasr-fr-de',
    ]);
    should(Object.keys(SPEECH_RUNTIMES)).eql(['sherpa-onnx', 'mediapipe-audio', 'tinyasr-wasm']);
  });

  it('keeps Parakeet 110M in its own cache', () => {
    should(PARAKEET_TDT_110M_MODEL.cache).equal('fy:voice:parakeet-tdt-110m');
    should(PARAKEET_TDT_110M_MODEL.keyRoot).equal('/fy-stt/parakeet-tdt-110m');
  });

  it('finds an entry by id, and nothing for browser voice or an unknown id', () => {
    should(onDeviceModel('parakeet-tdt-110m')).equal(PARAKEET_TDT_110M_MODEL);
    should(onDeviceModel('parakeet')).be.null();
    should(onDeviceModel('moonshine-tiny-en')).be.null();
    should(onDeviceModel('browser')).be.null();
    should(onDeviceModel('nope')).be.null();
    should(onDeviceModel(null)).be.null();
    should(onDeviceModel(undefined)).be.null();
  });
});

describe('modelBundle / runtimeBundle', () => {
  it('turns a model into the store bundle its install uses', () => {
    should(modelBundle(PARAKEET_TDT_110M_MODEL)).eql({
      name: 'Parakeet 110M',
      cache: 'fy:voice:parakeet-tdt-110m',
      keyRoot: '/fy-stt/parakeet-tdt-110m',
      versionLabel: PARAKEET_TDT_110M_MODEL.versionLabel,
      files: PARAKEET_TDT_110M_MODEL.files,
    });
  });

  it('gives a shared runtime its own bundle at the URL the build emitted, and none to an embedded one', () => {
    should(runtimeBundle(sharedRuntime, '/assets/runtime.wasm')).eql({
      name: 'Test runtime',
      cache: 'fy:voice:runtime-test',
      keyRoot: '/fy-stt/runtime/test',
      versionLabel: 'Test runtime',
      files: [{ role: 'runtime', label: 'Speech runtime', bytes: 5, sha256: SHA, url: '/assets/runtime.wasm' }],
    });
    should(runtimeBundle({ ...sharedRuntime, shared: null }, '/assets/x.wasm')).be.null();
  });
});

describe('validateModelCatalog', () => {
  it('accepts a sound entry', () => {
    should(validateModelCatalog([model()])).eql([]);
  });

  it('refuses a file that is not pinned at the entry’s own commit', () => {
    for (const url of [
      'https://huggingface.co/org/model/resolve/main/encoder.onnx',
      `https://huggingface.co/other/model/resolve/${COMMIT}/encoder.onnx`,
      `https://huggingface.co/org/model/resolve/${COMMIT}/`,
      `http://huggingface.co/org/model/resolve/${COMMIT}/encoder.onnx`,
    ]) {
      const [file] = model().files;
      should(validateModelCatalog([model({ files: [{ ...only(file), url }] })])).eql([
        `parakeet-tdt-110m: encoder is not pinned at org/model@${COMMIT}.`,
      ]);
    }
  });

  it('refuses a revision that is a branch or tag, not a commit', () => {
    const problems = validateModelCatalog([model({ source: { repository: 'org/model', revision: 'main' } })]);
    should(problems).containEql('parakeet-tdt-110m: the revision is not a 40-hex commit.');
  });

  it('refuses a missing or malformed digest and an impossible size', () => {
    const [file] = model().files;
    should(
      validateModelCatalog([
        model({
          files: [
            { ...only(file), sha256: 'B'.repeat(64) },
            { ...only(file), role: 'decoder', bytes: 0 },
            { ...only(file), role: 'joiner', bytes: 1.5 },
          ],
        }),
      ]),
    ).eql([
      "parakeet-tdt-110m: encoder's SHA-256 is not 64 hex digits.",
      "parakeet-tdt-110m: decoder's size is not a positive whole number of bytes.",
      "parakeet-tdt-110m: joiner's size is not a positive whole number of bytes.",
    ]);
  });

  it('refuses a role, an id, a cache or a key root used twice', () => {
    const [file] = model().files;
    should(validateModelCatalog([model({ files: [only(file), only(file)] })])).eql([
      'parakeet-tdt-110m: role encoder is used twice.',
    ]);
    should(validateModelCatalog([model(), model()])).eql([
      'parakeet-tdt-110m: id parakeet-tdt-110m is used twice.',
      'parakeet-tdt-110m: cache fy:voice:parakeet-tdt-110m is used twice.',
      'parakeet-tdt-110m: key root /fy-stt/parakeet-tdt-110m is used twice.',
    ]);
  });

  it('refuses a bad id, a bad cache name, an unknown runtime, no languages and no files', () => {
    const broken = model({
      id: 'browser' as OnDeviceModel['id'],
      cache: 'models',
      runtime: 'nope' as SherpaCatalogModel['runtime'],
      languages: [],
      files: [],
    });
    should(validateModelCatalog([broken])).eql([
      'browser: the id is not a lowercase slug other than "browser".',
      'browser: cache models is not fy:voice:<model>.',
      'browser: runtime nope is not in the catalog.',
      'browser: it names no language.',
      'browser: it pins no files.',
    ]);
  });

  it('holds a runtime to the same rules, and a shared one to a cache of its own', () => {
    const runtimes = {
      'sherpa-onnx': {
        ...sharedRuntime,
        file: { ...sharedRuntime.file, sha256: 'x', bytes: -1 },
        shared: { cache: 'fy:voice:parakeet-tdt-110m', keyRoot: '/fy-stt/parakeet-tdt-110m' },
      },
      other: { ...sharedRuntime, id: 'sherpa-onnx' as const, shared: { cache: 'bad', keyRoot: '/r' } },
    };
    should(validateModelCatalog([PARAKEET_TDT_110M_MODEL], runtimes)).eql([
      "sherpa-onnx: the runtime's SHA-256 is not 64 hex digits.",
      "sherpa-onnx: the runtime's size is not a positive whole number of bytes.",
      'sherpa-onnx: cache bad is not fy:voice:<model>.',
      'parakeet-tdt-110m: cache fy:voice:parakeet-tdt-110m is used twice.',
      'parakeet-tdt-110m: key root /fy-stt/parakeet-tdt-110m is used twice.',
    ]);
  });
});

/**
 * Proves the TinyASR catalog entries: one per language pack, each pinned at the maker's one commit on GitHub with the pack
 * file and the voice-finder file, sizes as published, a cache of its own and the one shared program; that the validator reads a
 * GitHub pin by its own rule and reports a pin that is still the placeholder unless told it may be; and that EVERY open pin
 * is listed here, so none is forgotten.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import {
  modelBundle,
  modelDownloadBytes,
  ON_DEVICE_MODELS,
  type OnDeviceModel,
  onDeviceModel,
  pinnedBaseOf,
  runtimeBundle,
  SPEECH_RUNTIMES,
  validateModelCatalog,
} from '../../../../app/lib/stt/model-catalog.ts';
import { TINY_PACKS } from '../../../../app/lib/stt/tiny-packs.ts';
import {
  PENDING_SHA256,
  TINYASR_PINS,
  TINY_MODELS,
  TINYASR_REPOSITORY,
  TINYASR_REVISION,
  TINYASR_RUNTIME,
  TINYASR_RUNTIME_RELAXED,
  tinyRuntimeFor,
} from '../../../../app/lib/stt/tiny-models.ts';

const RAW = `https://raw.githubusercontent.com/${TINYASR_REPOSITORY}/${TINYASR_REVISION}/`;

const first = (): OnDeviceModel => {
  const [entry] = TINY_MODELS;
  if (entry === undefined) throw new Error('no TinyASR entry');
  return entry;
};

describe('the TinyASR entries', () => {
  it('are one per pack, in pack order, at the end of the catalog', () => {
    should(TINY_MODELS.map(entry => entry.id)).eql(TINY_PACKS.map(pack => pack.id));
    should(ON_DEVICE_MODELS.slice(-3)).eql([...TINY_MODELS]);
    for (const pack of TINY_PACKS) should(onDeviceModel(pack.id)?.runtime).equal('tinyasr-wasm');
  });

  it('name one commit of the maker’s repository and read each file from it', () => {
    should(TINYASR_REVISION).equal('c2e03f26442ab2e4b9e14c3919a85eede2f86d84');
    for (const entry of TINY_MODELS) {
      should(entry.source).eql({ repository: 'dkaraush/tinyasr', revision: TINYASR_REVISION, host: 'github' });
      should(entry.files.map(file => file.url)).eql([
        `${RAW}models/${entry.pack.file}.tzf.gz`,
        `${RAW}models/silero_vad.onnx.gz`,
      ]);
      should(entry.files.map(file => file.role)).eql(['asr', 'vad']);
    }
  });

  it('carry the sizes the maker publishes, and the languages of their pack', () => {
    should(TINY_MODELS.map(entry => entry.files.map(file => file.bytes))).eql([
      [33_400_935, 1_936_861],
      [32_201_841, 1_936_861],
      [32_274_593, 1_936_861],
    ]);
    should(TINY_MODELS.map(entry => entry.languages)).eql(TINY_PACKS.map(pack => pack.languages));
  });

  it('each keep a cache and a key root of their own, and share one program', () => {
    should(new Set(TINY_MODELS.map(entry => entry.cache)).size).equal(3);
    should(new Set(TINY_MODELS.map(entry => entry.keyRoot)).size).equal(3);
    should(TINY_MODELS.map(entry => entry.cache)).eql([
      'fy:voice:tinyasr-en-ru-uk',
      'fy:voice:tinyasr-en-es-it-pt',
      'fy:voice:tinyasr-fr-de',
    ]);
    should(SPEECH_RUNTIMES['tinyasr-wasm']).equal(TINYASR_RUNTIME);
    should(TINYASR_RUNTIME.shared).eql({ cache: 'fy:voice:runtime-tinyasr', keyRoot: '/fy-stt/runtime/tinyasr' });
  });

  it('are called TinyASR in a sentence, hear whole takes, and say they need less power', () => {
    for (const entry of TINY_MODELS) {
      should(entry.shortName).equal('TinyASR');
      should(entry.streaming).be.false();
      should(entry.summary).containEql('less power');
      should(entry.family).equal('tinyasr');
    }
  });

  it('count the program in the first download, and install it as a bundle of its own', () => {
    const entry = first();
    should(modelDownloadBytes(entry)).equal(33_400_935 + 1_936_861 + TINYASR_RUNTIME.file.bytes);
    should(modelBundle(entry).files).equal(entry.files);
    should(runtimeBundle(TINYASR_RUNTIME, '/assets/tinyasr-abc.wasm')?.cache).equal('fy:voice:runtime-tinyasr');
  });

  it('run the one program in every browser until a relaxed-SIMD build is named', () => {
    should(TINYASR_RUNTIME_RELAXED).be.null();
    should(tinyRuntimeFor(false)).equal(TINYASR_RUNTIME);
    should(tinyRuntimeFor(true)).equal(TINYASR_RUNTIME);
  });
});

describe('the pins', () => {
  it('are these: three packs, the voice finder, the program (size and hash) and the licence', () => {
    should(Object.keys(TINYASR_PINS).sort()).eql(['licence', 'packSha256', 'vadSha256', 'wasmBytes', 'wasmSha256']);
    should(Object.keys(TINYASR_PINS.packSha256)).eql(TINY_PACKS.map(pack => pack.id));
    should(TINYASR_PINS.licence).equal('Apache-2.0');
  });

  it('are the values of the build and of the pinned commit, as named by their makers', () => {
    should(TINYASR_PINS.packSha256).eql({
      'tinyasr-en-ru-uk': '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53',
      'tinyasr-en-es-it-pt': '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20',
      'tinyasr-fr-de': 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226',
    });
    should(TINYASR_PINS.vadSha256).equal('4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13');
    should(TINYASR_PINS.wasmBytes).equal(860_951);
    should(TINYASR_PINS.wasmSha256).equal('37566eb970751d96d0706271a816bc799459a8a305d5735da23f58f11573d841');
  });

  it('leave none open: the whole catalog passes the check with no placeholder allowed', () => {
    should(validateModelCatalog(ON_DEVICE_MODELS)).eql([]);
  });

  it('would report a placeholder, each by name, if one were left', () => {
    const entry = first();
    const open = { ...entry, files: entry.files.map(file => ({ ...file, sha256: PENDING_SHA256 })) } as OnDeviceModel;
    const problems = validateModelCatalog([open], SPEECH_RUNTIMES);
    should(problems).containEql(`${entry.id}: asr: the SHA-256 is still the pending placeholder.`);
    should(problems).containEql(`${entry.id}: vad: the SHA-256 is still the pending placeholder.`);
    should(PENDING_SHA256).equal('0'.repeat(64));
  });
});

describe('where a GitHub pin is read', () => {
  it('is the repository at the commit on raw.githubusercontent.com, and Hugging Face when no host is named', () => {
    should(pinnedBaseOf({ repository: 'a/b', revision: 'c'.repeat(40), host: 'github' })).equal(
      `https://raw.githubusercontent.com/a/b/${'c'.repeat(40)}/`,
    );
    should(pinnedBaseOf({ repository: 'a/b', revision: 'c'.repeat(40) })).equal(
      `https://huggingface.co/a/b/resolve/${'c'.repeat(40)}/`,
    );
  });

  it('refuses a TinyASR file that is read from a branch, not the pinned commit', () => {
    const entry = first();
    const [asr, ...rest] = entry.files;
    if (asr === undefined) throw new Error('no file');
    const moved = {
      ...entry,
      files: [
        {
          ...asr,
          url: `https://raw.githubusercontent.com/${TINYASR_REPOSITORY}/main/models/${(entry as unknown as { readonly pack: { readonly file: string } }).pack.file}.tzf.gz`,
        },
        ...rest,
      ],
    } as OnDeviceModel;
    should(validateModelCatalog([moved], SPEECH_RUNTIMES, { allowPending: true })).eql([
      `${entry.id}: asr is not pinned at ${TINYASR_REPOSITORY}@${TINYASR_REVISION}.`,
    ]);
  });
});

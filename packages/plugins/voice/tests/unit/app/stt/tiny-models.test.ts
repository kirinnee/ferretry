/**
 * Proves the TinyASR catalog entries: one per language pack, each pinned at one commit of the maker's Hugging Face repository
 * with the pack file and the voice-finder file, sizes as published, a cache of its own and the one shared program; that the
 * validator reports a pin read from a branch; and that EVERY pin is as its maker
 * published it.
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
  TINYASR_NOTICE,
  TINYASR_PINS,
  TINY_MODELS,
  TINYASR_REPOSITORY,
  TINYASR_REVISION,
  TINYASR_SOURCE_REVISION,
  TINYASR_RUNTIME,
} from '../../../../app/lib/stt/tiny-models.ts';

const PINNED = `https://huggingface.co/${TINYASR_REPOSITORY}/resolve/${TINYASR_REVISION}/`;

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
    should(TINYASR_REVISION).equal('0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239');
    should(TINYASR_SOURCE_REVISION).equal('c2e03f26442ab2e4b9e14c3919a85eede2f86d84');
    for (const entry of TINY_MODELS) {
      should(entry.source).eql({ repository: 'TelegramMessenger/TinyASR', revision: TINYASR_REVISION });
      should(entry.files.map(file => file.url)).eql([
        `${PINNED}models/${entry.pack.file}.tzf.gz`,
        `${PINNED}models/silero_vad.onnx.gz`,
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

  it('pass the whole-catalog check', () => {
    should(validateModelCatalog(ON_DEVICE_MODELS)).eql([]);
  });
});

describe('the credit', () => {
  it('names the makers, both licences, the training data as "primarily", and every address a person can follow', () => {
    for (const address of [
      'https://github.com/dkaraush/tinyasr',
      'https://huggingface.co/TelegramMessenger/TinyASR',
      'https://www.apache.org/licenses/LICENSE-2.0',
      'https://huggingface.co/datasets/espnet/yodas3',
      'https://creativecommons.org/licenses/by/3.0/',
      'https://github.com/snakers4/silero-vad',
    ])
      should(TINYASR_NOTICE).containEql(address);
    should(TINYASR_NOTICE).containEql('Apache License 2.0');
    should(TINYASR_NOTICE).containEql('Trained primarily on YODAS v3');
    should(TINYASR_NOTICE).containEql('CC BY 3.0');
    should(TINYASR_NOTICE).containEql('Silero VAD');
    should(TINYASR_NOTICE).not.containEql('Trained on YODAS');
  });

  it('is carried by every pack, for the card to show', () => {
    for (const model of TINY_MODELS) should(model.notice).equal(TINYASR_NOTICE);
  });
});

describe('where a pin is read', () => {
  it('is the repository at the commit on Hugging Face', () => {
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
          url: `https://huggingface.co/${TINYASR_REPOSITORY}/resolve/main/models/${(entry as unknown as { readonly pack: { readonly file: string } }).pack.file}.tzf.gz`,
        },
        ...rest,
      ],
    } as OnDeviceModel;
    should(validateModelCatalog([moved], SPEECH_RUNTIMES)).eql([
      `${entry.id}: asr is not pinned at ${TINYASR_REPOSITORY}@${TINYASR_REVISION}.`,
    ]);
  });
});

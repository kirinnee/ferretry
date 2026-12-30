import { describe, expect, test } from 'bun:test';
import { TINY_PACKS } from '../../../contract/index.ts';
import {
  TINY_FILES,
  TINY_TARGETS,
  tinyLabel,
  tinyLanguage,
  tinyLibraryFile,
  tinyPackOf,
  tinyTargetFor,
  tinyThreads,
} from '../../../daemon/lib/tiny/catalog.ts';
import { TINY_MAX_CHARS, TINY_MAX_SAMPLES, TinyModels, wordsOf } from '../../../daemon/lib/tiny/core.ts';
import type { TinyCPort } from '../../../daemon/lib/tiny/port.ts';
import { openTinyWith } from '../../../daemon/worker/tiny-ffi.ts';

const answer = (...pieces: readonly object[]): string => JSON.stringify(pieces);

describe('the words of an answer', () => {
  test('keep their order and times across its pieces, and what is joined stands with no space', () => {
    expect(
      wordsOf([
        answer({ text: 'Fix', start: 0.16, end: 0.4 }, { text: ' ', start: 0.4, end: 0.4 }),
        answer({ text: 'log', start: 1, end: 1.2 }, { text: '-in', start: 1.2, end: 1.5, join: true }),
      ]),
    ).toEqual([
      { text: 'Fix', startMs: 160, lastMs: 320, endMs: 400 },
      { text: 'log-in', startMs: 1000, lastMs: 1420, endMs: 1500 },
    ]);
  });

  test('a joined piece with nothing before it is a word of its own, and times never run backwards', () => {
    expect(wordsOf([answer({ text: 'Up', start: -0.2, end: -0.1, join: true })])).toEqual([
      { text: 'Up', startMs: 0, lastMs: 0, endMs: 0 },
    ]);
  });

  test.each([
    ['an object', '{}'],
    ['a piece with no text', answer({ start: 0, end: 1 })],
    ['a time that is no number', '[{"text":"a","start":null,"end":1}]'],
    ['a list of nothing', '[null]'],
  ])('an answer that is not what the library promises is an error, never half a text: %s', (_what, said) => {
    expect(() => wordsOf([said])).toThrow('TinyASR answered something else');
  });

  test('more text than speech can be is an error', () => {
    const long = answer({ text: 'a'.repeat(TINY_MAX_CHARS), start: 0, end: 1 });
    expect(() => wordsOf([long])).toThrow('more than speech can be');
  });
});

describe('the models of one thread', () => {
  const rig = (heard: (language: string, search: number) => readonly string[] = () => []) => {
    const said: string[] = [];
    const port: TinyCPort = {
      load: model => {
        said.push(`load ${model.length}`);
        return { id: model.length };
      },
      setThreads: (_handle, threads) => void said.push(`threads ${threads}`),
      hear: (handle, _samples, language, search) => {
        said.push(`hear ${(handle as { id: number }).id} ${language} ${search}`);
        return heard(language, search);
      },
      free: handle => void said.push(`free ${(handle as { id: number }).id}`),
    };
    return { said, models: new TinyModels(port, 2) };
  };
  const SOUND = new Float32Array(160).fill(0.1);

  test('hear each language with its own pack, load none twice and give all back', () => {
    const r = rig(() => [answer({ text: 'Ja.', start: 0, end: 0.2 })]);
    r.models.add(['en', 'ru'], new Uint8Array(3), new Uint8Array(1));
    r.models.add(['en'], new Uint8Array(3), new Uint8Array(1));
    r.models.add(['de'], new Uint8Array(5), new Uint8Array(1));
    expect(r.models.hear(SOUND, 'de').text).toBe('Ja.');
    r.models.free();
    expect(r.said).toEqual(['load 3', 'threads 2', 'load 5', 'threads 2', 'hear 5 de 4', 'free 3', 'free 5']);
    expect(() => r.models.hear(SOUND, 'de')).toThrow('no model loaded for that language');
  });

  test('ask narrow only where wide wrote nothing', () => {
    const r = rig((_language, search) => (search === 1 ? [answer({ text: 'up', start: 0, end: 0.2 })] : []));
    r.models.add(['en'], new Uint8Array(3), new Uint8Array(1));
    expect(r.models.hear(SOUND, 'en').text).toBe('up');
    expect(r.said.slice(2)).toEqual(['hear 3 en 4', 'hear 3 en 1']);
  });

  test('no sound, sound that is damaged or too long never reaches the library', () => {
    const r = rig();
    r.models.add(['en'], new Uint8Array(3), new Uint8Array(1));
    expect(r.models.hear(new Float32Array(0), 'en')).toEqual({ text: '', words: [] });
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => r.models.hear(Float32Array.of(0, bad), 'en')).toThrow('damaged');
    expect(() => r.models.hear(new Float32Array(TINY_MAX_SAMPLES + 1), 'en')).toThrow('too long');
    expect(r.said).toEqual(['load 3', 'threads 2']);
  });
});

describe('the calls of the library', () => {
  /** A library whose answers are texts, by their place in `answers`; everything it is asked is noted. */
  const rig = (
    options: { refuses?: 'load' | 'begin'; reason?: string; answers?: readonly (readonly string[])[] } = {},
  ) => {
    const asked: string[] = [];
    const texts: string[] = [];
    let ready: string[] = [];
    let step = 0;
    const more = (): void => {
      ready = [...ready, ...(options.answers?.[step] ?? [])];
      step += 1;
    };
    const symbols = {
      tinyasr_load: () => (options.refuses === 'load' ? null : 11),
      tinyasr_set_threads: (at: unknown, threads: unknown) => void asked.push(`threads ${at} ${threads}`),
      tinyasr_file_new: () => (options.refuses === 'begin' ? 0 : 22),
      tinyasr_file_push: (_at: unknown, _samples: unknown, length: unknown) => {
        asked.push(`push ${length}`);
        more();
      },
      tinyasr_file_finish: () => {
        asked.push('finish');
        more();
      },
      tinyasr_file_next: () => {
        const next = ready.shift();
        return next === undefined ? null : texts.push(next);
      },
      tinyasr_file_free: (at: unknown) => void asked.push(`end ${at}`),
      tinyasr_free: (at: unknown) => void asked.push(`free ${at}`),
    };
    const port = openTinyWith(
      path => {
        asked.push(`open ${path}`);
        return { symbols } as never;
      },
      at => texts[Number(at) - 1] ?? '',
    )('/models/libtinyasr.so');
    return { asked, port };
  };

  test('hand the sound over second by second and take what is ready in between, then end the take', () => {
    const r = rig({ answers: [['one'], [], ['two', 'three']] });
    const handle = r.port.load(new Uint8Array(1), new Uint8Array(1));
    r.port.setThreads(handle, 2);
    expect(r.port.hear(handle, new Float32Array(20_000), 'en', 4)).toEqual(['one', 'two', 'three']);
    r.port.free(handle);
    expect(r.asked).toEqual([
      'open /models/libtinyasr.so',
      'threads 11 2',
      'push 16000',
      'push 4000',
      'finish',
      'end 22',
      'free 11',
    ]);
  });

  test('a model or a take the library refuses is an error', () => {
    expect(() => rig({ refuses: 'load' }).port.load(new Uint8Array(1), new Uint8Array(1))).toThrow(
      'TinyASR would not take its model',
    );
    expect(() => rig({ refuses: 'begin' }).port.hear({ at: 1 }, new Float32Array(1), 'en', 4)).toThrow(
      'TinyASR would not begin',
    );
  });
});

describe('what a machine fetches and carries', () => {
  test('one library for each computer Ferretry is built for, and none for another', () => {
    expect(TINY_TARGETS.map(target => target.key)).toEqual(['linux-x64', 'linux-arm64', 'darwin-arm64']);
    expect(tinyTargetFor('darwin', 'arm64')?.file).toBe('darwin-arm64/libtinyasr.dylib');
    expect(tinyTargetFor('win32', 'x64')).toBeUndefined();
    const target = TINY_TARGETS[0] as (typeof TINY_TARGETS)[number];
    expect(tinyLibraryFile(target)).toMatchObject({
      role: 'libtinyasr.so',
      bytes: target.bytes,
      sha256: target.sha256,
    });
  });

  test('the models are the pinned ones, each under a name of its own', () => {
    expect(Object.keys(TINY_FILES.packs)).toEqual(TINY_PACKS.map(pack => pack.id));
    const roles = [...Object.values(TINY_FILES.packs), TINY_FILES.finder].map(file => file.role);
    expect(new Set(roles).size).toBe(4);
    for (const role of roles) expect(role).toMatch(/^tiny-[a-z.-]+\.gz$/u);
  });

  test('the language of a caller: none said is English, one it lacks is nobody’s', () => {
    expect([tinyLanguage(undefined), tinyLanguage('de'), tinyLanguage('other')]).toEqual(['en', 'de', undefined]);
    expect([tinyPackOf(undefined)?.id, tinyPackOf('fr')?.id, tinyPackOf('other')]).toEqual([
      'en-ru-uk',
      'fr-de',
      undefined,
    ]);
    expect(tinyLabel(tinyPackOf('de') as (typeof TINY_PACKS)[number])).toBe(
      'TinyASR (French, German) with Silero voice detection',
    );
  });

  test('it uses one or two threads, never more', () => {
    expect([0, 1, 2, 8].map(tinyThreads)).toEqual([1, 1, 2, 2]);
  });
});

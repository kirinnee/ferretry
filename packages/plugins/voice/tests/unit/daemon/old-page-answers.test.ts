import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import {
  type ReplyVoiceView,
  ReplyVoiceViewSchema,
  VOICE_DETAIL_QUERY,
  VOICE_PACE_QUERY,
  VOICE_STOP_WORDS_QUERY,
  VOICE_TINY_QUERY,
  VOICE_WAITING_QUERY,
  type VoiceEngineView,
  VoiceEngineViewSchema,
} from '../../../contract/index.ts';
import { engineRoutes } from '../../../daemon/routes/engine.ts';
import { replyVoiceRoutes } from '../../../daemon/routes/reply-voice.ts';
import { detailOf } from '../../../daemon/lib/engine/detail.ts';
import { BaseReplyVoiceViewSchema, BaseVoiceEngineViewSchema } from '../../support/base-voice-schemas.ts';

/**
 * A page opened BEFORE an update parses the engine and reply voice views with schemas that are strict: one field it does not know and it
 * refuses the whole answer, and Talk then says the machine cannot be reached until the page is reloaded. So an answer holds none of the
 * newer fields (`runtime.detail`, `failure.detail`, `choice.options[].measured`) unless the caller asked (`?detail=1`), on EVERY
 * request that answers with the view. The old page here is the schemas of bcddccd551, copied (tests/support/base-voice-schemas.ts).
 */

const call = (asked: boolean): CallContext =>
  ({
    request: {
      query: new Map(
        asked
          ? [
              [VOICE_DETAIL_QUERY, ['1']],
              [VOICE_STOP_WORDS_QUERY, ['1']],
              [VOICE_PACE_QUERY, ['1']],
              [VOICE_WAITING_QUERY, ['1']],
              [VOICE_TINY_QUERY, ['1']],
            ]
          : [],
      ),
    },
  }) as unknown as CallContext;
/** A page from between the two: it knows `detail` and refuses an answer with `stopWords`. */
const between = { request: { query: new Map([[VOICE_DETAIL_QUERY, ['1']]]) } } as unknown as CallContext;

const RAW = 'libEGL.so.1: cannot open shared object file';
const OPTION = {
  label: 'Google',
  description: 'The larger model.',
  measured: '12.6% word errors, measured on the build machine.',
  credit: 'Parakeet by NVIDIA (CC-BY-4.0).',
  sizeBytes: 614_588_752,
};
const CHOICE = {
  selected: 'google',
  options: [
    { id: 'google', ...OPTION },
    { id: 'google-small', ...OPTION, label: 'Google, small' },
  ],
};
const base = { machine: 'Studio Mac', label: 'Parakeet', sizeBytes: 100, doneBytes: 100, loaded: false };

/** Every state a view can be in that carries a newer field. */
const ENGINE_VIEWS: readonly [string, unknown][] = [
  ['ready, without its stop words', { ...base, state: 'ready', stopWords: { state: 'failed', sizeBytes: 6_000_000 } }],
  ['not installed, with the choice', { ...base, state: 'not_installed', doneBytes: 0, choice: CHOICE }],
  ['installing, its test waits', { ...base, state: 'installing', waiting: true }],
  ['installing, with the choice', { ...base, state: 'installing', doneBytes: 40, choice: CHOICE }],
  [
    'ready on a fallback, with its reason',
    {
      ...base,
      state: 'ready',
      choice: CHOICE,
      runtime: {
        kind: 'wasm',
        threads: 1,
        sentence: 'Speech works on Studio Mac, with the built-in engine.',
        detail: RAW,
      },
    },
  ],
  [
    'failed, with its reason',
    {
      ...base,
      state: 'failed',
      failure: { code: 'load_failed', sentence: 'Speech could not start. Try again.', detail: RAW },
    },
  ],
];
const REPLY_VIEWS: readonly [string, unknown][] = [
  ['ready, and held to the speed it keeps up with', { ...base, state: 'ready', keepsUpTo: 2.1 }],
  ['ready, and too slow to speak', { ...base, state: 'ready', tooSlow: true }],
  ['installing, its test waits', { ...base, state: 'installing', waiting: true }],
  [
    'ready on a fallback, with its reason',
    {
      ...base,
      state: 'ready',
      runtime: {
        kind: 'wasm',
        threads: 1,
        sentence: 'The voice works on Studio Mac, with the built-in engine.',
        detail: RAW,
      },
    },
  ],
  [
    'failed, with its reason',
    {
      ...base,
      state: 'failed',
      failure: { code: 'load_failed', sentence: 'The voice could not start. Try again.', detail: RAW },
    },
  ],
];

describe('an engine answer for a page that did not ask for the newer fields', () => {
  for (const [name, raw] of ENGINE_VIEWS) {
    const view = VoiceEngineViewSchema.parse(raw) as VoiceEngineView;
    const routes = engineRoutes({
      view: async () => view,
      install: async () => view,
      cancelInstall: async () => view,
      fetchStopWords: async () => view,
      remove: async () => view,
    });
    const requests = [
      ['GET /v1/voice/engine', routes['GET /v1/voice/engine']],
      ['POST /v1/voice/engine/install', routes['POST /v1/voice/engine/install']],
      ['POST /v1/voice/engine/cancel', routes['POST /v1/voice/engine/cancel']],
      ['POST /v1/voice/engine/stop-words', routes['POST /v1/voice/engine/stop-words']],
      ['DELETE /v1/voice/engine', routes['DELETE /v1/voice/engine']],
    ] as const;
    for (const [route, handler] of requests) {
      test(`${route}, ${name}: the old page's strict schema accepts it; the new page, asking, gets everything`, async () => {
        const old = JSON.parse((await handler(call(false))).body);
        expect(BaseVoiceEngineViewSchema.safeParse(old).success).toBe(true);
        expect(JSON.stringify(old)).not.toContain(RAW);
        expect(JSON.stringify(old)).not.toContain('measured');
        const asked = JSON.parse((await handler(call(true))).body);
        expect(VoiceEngineViewSchema.parse(asked)).toEqual(view);
        const { stopWords: _stopWords, waiting: _waiting, ...known } = view;
        expect(JSON.parse((await handler(between)).body)).toEqual(known);
      });
    }
  }
});

describe('a page that does not know TinyASR', () => {
  const FOUR = (selected: string) => ({
    selected,
    options: ['tiny', 'fast', 'google', 'google-small'].map(id => ({ id, ...OPTION })),
  });
  const seen = async (raw: object) => {
    const view = VoiceEngineViewSchema.parse({ ...base, state: 'ready', ...raw }) as VoiceEngineView;
    const answer = async () => view;
    const routes = engineRoutes({
      view: answer,
      install: answer,
      cancelInstall: answer,
      fetchStopWords: answer,
      remove: answer,
    });
    const old = JSON.parse((await routes['GET /v1/voice/engine'](between)).body);
    expect(
      BaseVoiceEngineViewSchema.safeParse(JSON.parse((await routes['GET /v1/voice/engine'](call(false))).body)).success,
    ).toBe(true);
    return old as VoiceEngineView;
  };
  const RUNS = { kind: 'tiny', threads: 2, sentence: 'Speech works.' };

  test('reads it as a fast engine, with nothing to choose and no lighter model', async () => {
    const old = await seen({ runtime: RUNS, choice: FOUR('tiny'), lighter: { sizeBytes: 5 } });
    expect(old.runtime).toEqual({ ...RUNS, kind: 'native' } as VoiceEngineView['runtime']);
    expect([old.choice, old.lighter]).toEqual([undefined, undefined]);
  });

  test("still chooses between Google's two where one of them was picked or runs", async () => {
    const old = await seen({ choice: FOUR('google-small') });
    expect([old.choice?.selected, old.choice?.options.map(option => option.id)]).toEqual([
      'google-small',
      ['google', 'google-small'],
    ]);
  });
});

describe('a reply voice answer for a page that did not ask for the newer fields', () => {
  for (const [name, raw] of REPLY_VIEWS) {
    const view = ReplyVoiceViewSchema.parse(raw) as ReplyVoiceView;
    const routes = replyVoiceRoutes(
      { view: async () => view, install: async () => view, cancelInstall: async () => view, remove: async () => view },
      { status: async () => ({}) as never, voices: async () => ({}) as never },
    );
    const requests = [
      ['GET /v1/voice/reply-voice', routes['GET /v1/voice/reply-voice']],
      ['POST /v1/voice/reply-voice/install', routes['POST /v1/voice/reply-voice/install']],
      ['POST /v1/voice/reply-voice/cancel', routes['POST /v1/voice/reply-voice/cancel']],
      ['DELETE /v1/voice/reply-voice', routes['DELETE /v1/voice/reply-voice']],
    ] as const;
    for (const [route, handler] of requests) {
      test(`${route}, ${name}: the old page's strict schema accepts it; the new page, asking, gets everything`, async () => {
        const old = JSON.parse((await handler(call(false))).body);
        expect(BaseReplyVoiceViewSchema.safeParse(old).success).toBe(true);
        expect(JSON.stringify(old)).not.toContain(RAW);
        const asked = JSON.parse((await handler(call(true))).body);
        expect(ReplyVoiceViewSchema.parse(asked)).toEqual(view);
        const { waiting: _waiting, tooSlow: _tooSlow, ...known } = view;
        expect(JSON.parse((await handler(between)).body)).toEqual(known);
      });
    }
  }

  test('the copy of the old schema really is strict: it refuses an answer with a newer field', () => {
    const [, raw] = REPLY_VIEWS[0] as [string, unknown];
    expect(BaseReplyVoiceViewSchema.safeParse(raw).success).toBe(false);
    const [, engine] = ENGINE_VIEWS[0] as [string, unknown];
    expect(BaseVoiceEngineViewSchema.safeParse(engine).success).toBe(false);
  });
});

describe('the reasons kept for the (i)', () => {
  test('a home folder is a ~, whoever it is, and the rest of the reason stays', () => {
    const reason = detailOf([
      'Failed to open library "/home/ada/.ferretry/state/voice/libmediapipe": libEGL.so.1: cannot open shared object file',
      'C:\\Users\\Ada\\AppData\\x failed',
      'read /Users/ada/Library/y and /root/z',
    ]).detail;
    expect(reason).toContain('"~/.ferretry/state/voice/libmediapipe": libEGL.so.1');
    expect(reason).toContain('~\\AppData\\x failed');
    expect(reason).toContain('read ~/Library/y and ~/z');
    expect(reason).not.toMatch(/\/home\/ada|Ada|\/Users\/ada|\/root/u);
  });

  test('nothing found is no detail at all', () => {
    expect(detailOf([undefined, ''])).toEqual({});
  });
});

test('a page from between the two, which knows `detail` and refuses `tooSlow`, is not sent it', async () => {
  const view = ReplyVoiceViewSchema.parse({ ...base, state: 'ready', keepsUpTo: 2.1, tooSlow: true });
  const routes = replyVoiceRoutes(
    { view: async () => view, install: async () => view, cancelInstall: async () => view, remove: async () => view },
    { status: async () => ({}) as never, voices: async () => ({}) as never },
  );
  const { tooSlow, ...known } = view;
  expect(tooSlow).toBe(true);
  expect(JSON.parse((await routes['GET /v1/voice/reply-voice'](between)).body)).toEqual(known);
});

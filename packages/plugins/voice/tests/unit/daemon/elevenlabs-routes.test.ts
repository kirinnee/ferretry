import { describe, expect, test } from 'bun:test';
import type { AuthorizedOutcome, OutboundHttpRequest } from '@ferretry/core-vault/contract';
import { ferret, owner, warden } from '@ferretry/kernel/testing';
import {
  ELEVENLABS_COST_SENTENCE,
  ElevenLabsStatusSchema,
  ElevenLabsVoicesSchema,
  SpeedupTestResultSchema,
  SpeedupsViewSchema,
  VoiceConfigSchema,
  voiceLoosens,
} from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';
import { voiceHost } from '../parity/host.ts';

const XI_KEY = 'xi_test_0123456789abcdef';
const VOICE = 'JBFqnCBsd6RMkjVDRZzb';
const config = { replyVoice: { provider: 'elevenlabs', elevenlabs: { voiceId: VOICE } } };

const voices = (): AuthorizedOutcome => ({
  kind: 'completion',
  payload: { voices: [{ voice_id: VOICE, name: 'George', category: 'premade' }], has_more: false },
});

describe('the ElevenLabs reply voice on the daemon', () => {
  test('its two routes are declared: the status is a voice.use read, the voice list is a person’s use of a secret, audited', () => {
    const status = manifest.actions.routes.find(route => route.key === 'GET /v1/voice/reply-voice/elevenlabs');
    const list = manifest.actions.routes.find(route => route.key === 'GET /v1/voice/reply-voice/elevenlabs/voices');
    expect(status?.capability).toMatchObject({ capability: 'voice', axis: 'use' });
    expect(list?.capability).toMatchObject({ capability: 'secrets', axis: 'use' });
    expect(list?.caller).toBe('person');
    expect(JSON.stringify(list?.audit)).toContain('secrets.used');
    expect([status?.noStore, list?.noStore]).toEqual([true, true]);
  });

  test('the manifest lets the key reach ElevenLabs and nowhere else, by name', () => {
    expect(manifest.permissions?.network).toContain('api.elevenlabs.io');
    expect(manifest.permissions?.secrets).toContain('ELEVENLABS_API_KEY');
  });

  test('the status says whether a key is set and what is spent, and never the key', async () => {
    const { host } = await voiceHost({ ELEVENLABS_API_KEY: XI_KEY }, () => voices(), config);
    const response = await host.request('GET', '/v1/voice/reply-voice/elevenlabs', { as: owner() });
    expect(response.status).toBe(200);
    const status = ElevenLabsStatusSchema.parse(response.json());
    expect(status).toMatchObject({ keySet: true, voiceId: VOICE, model: 'eleven_flash_v2_5' });
    expect(status.usage).toMatchObject({ usedChars: 0, dailyChars: 20_000 });
    expect(String(response.body)).not.toContain(XI_KEY);
    const bare = await voiceHost({}, () => voices(), config);
    expect(
      ElevenLabsStatusSchema.parse(
        (await bare.host.request('GET', '/v1/voice/reply-voice/elevenlabs', { as: owner() })).json(),
      ).keySet,
    ).toBe(false);
  });

  test('the status names the reply voice provider IN EFFECT (the version the stream speaks with), whichever it is', async () => {
    const free = await voiceHost({}, () => voices(), { replyVoice: { provider: 'kokoro' } });
    const eleven = await voiceHost({}, () => voices(), config);
    const bare = await voiceHost({}, () => voices(), {});
    const read = async (made: typeof free) =>
      ElevenLabsStatusSchema.parse(
        (await made.host.request('GET', '/v1/voice/reply-voice/elevenlabs', { as: owner() })).json(),
      ).provider;
    // No voice.yaml at all is the shipped default: the free voice.
    expect([await read(free), await read(eleven), await read(bare)]).toEqual(['kokoro', 'elevenlabs', 'kokoro']);
  });

  test('the voice list reads the account through the holder with the xi-api-key placement; the answer holds only ids and names', async () => {
    const { host, sent } = await voiceHost({ ELEVENLABS_API_KEY: XI_KEY }, () => voices(), config);
    const response = await host.request('GET', '/v1/voice/reply-voice/elevenlabs/voices', { as: owner() });
    expect(ElevenLabsVoicesSchema.parse(response.json())).toEqual({
      voices: [{ id: VOICE, name: 'George', category: 'premade' }],
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toStartWith('https://api.elevenlabs.io/v2/voices');
    // The fake holder's own view of the request: the key is placed by it, as xi-api-key, and only there.
    expect((sent[0] as OutboundHttpRequest).headers['xi-api-key']).toBe(XI_KEY);
    expect(String(response.body)).not.toContain(XI_KEY);
  });

  test('a ferret and a warden may not list the voices (no unattended use of the key); nothing is sent', async () => {
    const { host, sent } = await voiceHost({ ELEVENLABS_API_KEY: XI_KEY }, () => voices(), config);
    for (const caller of [ferret('f1'), warden()]) {
      expect((await host.request('GET', '/v1/voice/reply-voice/elevenlabs/voices', { as: caller })).status).toBe(403);
    }
    expect(sent).toHaveLength(0);
  });

  test('a list with no key says not_set instead of an empty page', async () => {
    const { host } = await voiceHost({}, () => voices(), config);
    const listed = ElevenLabsVoicesSchema.parse(
      (await host.request('GET', '/v1/voice/reply-voice/elevenlabs/voices', { as: owner() })).json(),
    );
    expect(listed).toMatchObject({ voices: [], failure: { code: 'not_set' } });
  });

  test('it is the fourth Speed-up: the key row lists it, and Test is a free GET of /v1/models with the xi-api-key placement', async () => {
    const { host, sent } = await voiceHost(
      { ELEVENLABS_API_KEY: XI_KEY },
      () => ({ kind: 'completion', payload: [] }),
      config,
    );
    const view = SpeedupsViewSchema.parse((await host.request('GET', '/v1/speedups', { as: owner() })).json());
    expect(view.providers.find(entry => entry.provider === 'elevenlabs')).toMatchObject({
      label: 'ElevenLabs',
      secretName: 'ELEVENLABS_API_KEY',
      set: true,
    });
    const tested = await host.request('POST', '/v1/speedups/elevenlabs/test', { as: owner() });
    expect(SpeedupTestResultSchema.parse(tested.json())).toMatchObject({
      provider: 'elevenlabs',
      ok: true,
      code: 'ok',
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'GET', url: 'https://api.elevenlabs.io/v1/models' });
    expect(sent[0]?.headers['xi-api-key']).toBe(XI_KEY);
    expect(sent[0]?.headers.authorization).toBeUndefined();
    expect(sent[0]?.body).toBeUndefined();
  });

  test('voice.yaml: the default is Kokoro, and a key-shaped field in the reply voice is refused', () => {
    expect(VoiceConfigSchema.parse({}).replyVoice).toMatchObject({
      provider: 'kokoro',
      elevenlabs: { model: 'eleven_flash_v2_5', dailyChars: 20_000 },
    });
    expect(VoiceConfigSchema.safeParse({ replyVoice: { elevenlabs: { apiKey: 'xi_x' } } }).success).toBe(false);
    expect(VoiceConfigSchema.safeParse({ replyVoice: { elevenlabs: { voiceId: '../../v1/user' } } }).success).toBe(
      false,
    );
    expect(VoiceConfigSchema.safeParse({ replyVoice: { elevenlabs: { dailyChars: 0 } } }).success).toBe(false);
    expect(VoiceConfigSchema.safeParse({ replyVoice: { provider: 'openai' } }).success).toBe(false);
  });
});

describe('what loosens in the reply voice is held for the owner', () => {
  const voiceWith = (replyVoice: Record<string, unknown>) => VoiceConfigSchema.parse({ replyVoice });

  test('moving the spoken lines to ElevenLabs is held; moving back, or choosing another voice, is not', () => {
    const on = voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: VOICE } });
    // The held change says WHAT CHANGES first and then the cost sentence, word for word: what a person who confirms reads in
    // the Files panel, `fy config confirm` and a ferret's answer is exactly what Settings showed.
    expect(voiceLoosens(undefined, on)).toEqual([
      'turning on ElevenLabs to read a ferret’s spoken lines aloud. ElevenLabs is optional and uses your own account: the text of each spoken line goes to ElevenLabs to be turned into sound, and ElevenLabs bills you for it by the character. It never receives your voice or the rest of the chat',
    ]);
    // The list entry is the cost sentence without its final full stop: the reader of the list adds one.
    expect(`${voiceLoosens(undefined, on)[0]}.`).toEndWith(ELEVENLABS_COST_SENTENCE);
    expect(voiceLoosens(on, undefined)).toEqual([]);
    expect(voiceLoosens(on, voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: 'a'.repeat(20) } }))).toEqual(
      [],
    );
  });

  test('turning it on with a higher cap too: the list joins with "; " and has no double full stop', () => {
    const both = voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: VOICE, dailyChars: 50_000 } });
    const held = voiceLoosens(undefined, both);
    expect(held).toHaveLength(2);
    expect(held[0]).toBe('the most ElevenLabs may speak in a day rises to 50,000 characters');
    expect(`${held[1]}.`).toEndWith(ELEVENLABS_COST_SENTENCE);
    expect(held[1]?.endsWith('.')).toBe(false);
    expect(`${held.join('; ')}.`).not.toContain('..');
  });

  test('a pricier model and a higher daily cap are held; a lower cap is not', () => {
    const base = voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: VOICE, dailyChars: 10_000 } });
    expect(
      voiceLoosens(base, voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: VOICE, dailyChars: 50_000 } })),
    ).toEqual(['the most ElevenLabs may speak in a day rises to 50,000 characters']);
    expect(
      voiceLoosens(
        base,
        voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: VOICE, dailyChars: 10_000, model: 'eleven_v3' } }),
      ),
    ).toEqual(['ElevenLabs would use the model eleven_v3']);
    expect(
      voiceLoosens(base, voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: VOICE, dailyChars: 5_000 } })),
    ).toEqual([]);
  });

  test('the cap and the model are judged whatever the provider is: taking the provider away never lets a higher limit through', () => {
    const inEffect = voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: VOICE, dailyChars: 10_000 } });
    // A ferret's edit raises the cap to 200,000 and takes ElevenLabs away in the same text: the cap still waits.
    const away = voiceWith({ provider: 'kokoro', elevenlabs: { voiceId: VOICE, dailyChars: 200_000 } });
    expect(voiceLoosens(inEffect, away)).toEqual([
      'the most ElevenLabs may speak in a day rises to 200,000 characters',
    ]);
    // The same from a machine that has no voice.yaml yet: a higher cap than the default is held even on Kokoro.
    expect(voiceLoosens(undefined, voiceWith({ elevenlabs: { voiceId: VOICE, dailyChars: 200_000 } }))).toEqual([
      'the most ElevenLabs may speak in a day rises to 200,000 characters',
    ]);
    // A pricier model on Kokoro is named too.
    expect(
      voiceLoosens(
        inEffect,
        voiceWith({ provider: 'kokoro', elevenlabs: { voiceId: VOICE, dailyChars: 10_000, model: 'eleven_v3' } }),
      ),
    ).toEqual(['ElevenLabs would use the model eleven_v3']);
    // A move to ElevenLabs names its model beside the cost sentence.
    const off = voiceWith({ provider: 'kokoro', elevenlabs: { voiceId: VOICE, dailyChars: 10_000 } });
    const moved = voiceLoosens(
      off,
      voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: VOICE, dailyChars: 10_000, model: 'eleven_v3' } }),
    );
    expect(moved[0]).toBe('ElevenLabs would use the model eleven_v3');
    expect(moved).toHaveLength(2);
    // A STOP is never held: under the free voice, the shipped default limit or model is a stop (somebody took the whole replyVoice block
    // out of a file that had ElevenLabs with a cap of 5,000 or another model), while any other higher cap or model still waits.
    const small = voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: VOICE, dailyChars: 5_000 } });
    expect(voiceLoosens(small, undefined)).toEqual([]);
    const other = voiceWith({ provider: 'elevenlabs', elevenlabs: { voiceId: VOICE, model: 'eleven_v3' } });
    expect(voiceLoosens(other, undefined)).toEqual([]);
    expect(
      voiceLoosens(small, voiceWith({ provider: 'kokoro', elevenlabs: { voiceId: VOICE, dailyChars: 30_000 } })),
    ).toEqual(['the most ElevenLabs may speak in a day rises to 30,000 characters']);
    // Lowering the cap, or going back to Kokoro with nothing higher, never loosens.
    expect(
      voiceLoosens(inEffect, voiceWith({ provider: 'kokoro', elevenlabs: { voiceId: VOICE, dailyChars: 5_000 } })),
    ).toEqual([]);
  });
});

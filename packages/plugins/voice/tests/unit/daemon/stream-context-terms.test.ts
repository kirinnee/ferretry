import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import { spansFromProbabilities, VAD_CHUNK } from '../../../daemon/lib/engine/spans.ts';
import { extractTerms } from '../../../daemon/lib/stream/context-terms.ts';
import { VoiceStream, type StreamParts } from '../../../daemon/lib/stream/session.ts';
import { decodeDownlinkUnit, encodeSpeakFrame, type VoiceSpan } from '../../../contract/index.ts';
import { fakeCodecs, uplink } from '../../support/daemon/stream-codec.ts';
import { turnsOver } from '../../support/daemon/turns.ts';
import { nextTurn } from '../../support/turns.ts';

const LOUD = 6_000;
const fakeSpans = (samples: Float32Array): readonly VoiceSpan[] => {
  const probabilities: number[] = [];
  for (let at = 0; at + VAD_CHUNK <= samples.length; at += VAD_CHUNK) {
    let peak = 0;
    for (let index = at; index < at + VAD_CHUNK; index += 1) peak = Math.max(peak, Math.abs(samples[index] ?? 0));
    probabilities.push(peak * 32768 >= LOUD ? 0.9 : 0.05);
  }
  return spansFromProbabilities(probabilities, samples.length);
};
const settle = async (): Promise<void> => {
  for (let round = 0; round < 8; round += 1) await nextTurn();
};

const HEARD = 'please open parakeet session dot ts and ask the cocoa row voice about it';
const CONVERSATION = extractTerms(['Look at parakeet-session.ts and tell me how Kokoro speaks the reply.']);

async function turn(terms: StreamParts['terms'], heard = HEARD, playback = false) {
  const clock = fixedClock();
  const frames: Uint8Array[] = [];
  const sent: string[] = [];
  const logged: string[] = [];
  const asked: string[] = [];
  const downstream: SocketDownstream = {
    send(frame) {
      frames.push(frame as Uint8Array);
      return (frame as Uint8Array).byteLength;
    },
    close: () => undefined,
    bufferedBytes: () => 0,
  };
  let counter = 0;
  const stream = new VoiceStream({
    codecs: fakeCodecs(),
    engine: {
      detectSpeech: async samples => fakeSpans(samples),
      openTurn: turnsOver(async () => ({ text: heard, decodeMs: 10, realTimeFactor: 0.1 })),
    },
    reply: {
      view: async () => ({ state: 'ready' }) as never,
      warm: async () => undefined,
      hold: () => () => undefined,
      speak: async text => ({ samples: new Float32Array(text.length * 1_600).fill(0.5), speakMs: 10 }),
    },
    clock,
    downstream,
    streamId: 'abc123',
    nonce: () => `${(counter++).toString(16).padStart(16, '0')}`.replace(/^0{16}$/u, '0000000000000001'),
    send: async (_ferretId, message) => {
      sent.push(message.replace(/^(?:\([^)]*\) )+/u, '')); // the voice markers the chat adds are not the words
      return { ok: true };
    },
    mayChat: () => true,
    resolveFerret: async reference => reference,
    recordSent: () => undefined,
    claimFerret: () => () => undefined,
    onEnd: () => undefined,
    log: { info: (message, fields) => void logged.push(`${message} ${JSON.stringify(fields ?? {})}`) },
    ...(terms === undefined
      ? {}
      : {
          terms: (ferretId: string) => {
            asked.push(ferretId);
            return terms(ferretId);
          },
        }),
  });
  await stream.open();
  stream.fromClient(
    JSON.stringify({
      t: 'start',
      v: 2,
      codec: 'opus',
      class: 'clean',
      purpose: 'chat',
      ferretId: 'fer-1',
      session: 'vm-test-session',
      ...(playback ? { reply: 'machine' } : {}),
    }),
  );
  let echo: string | undefined;
  const talk = async (ms: number, loud: boolean): Promise<void> => {
    for (let at = 0; at < ms; at += 40) {
      await clock.advance(40);
      const latest = frames.at(-1);
      if (latest !== undefined) echo = decodeDownlinkUnit('clean', latest).snapshot.nonce;
      stream.fromClient(uplink('clean', { loud, echo }));
      if (at % 200 === 160) await settle();
    }
    await settle();
  };
  if (playback) {
    await talk(600, false);
    stream.fromClient(
      encodeSpeakFrame({
        t: 'speak',
        id: 0,
        text: 'A long reply keeps playing while the person asks the machine to stop speaking.',
      }),
    );
    await talk(1_000, false);
  }
  await talk(1_500, true);
  await talk(2_500, false);
  const snapshots = frames.map(frame => decodeDownlinkUnit('clean', frame).snapshot);
  stream.fromClient(JSON.stringify({ t: 'end' }));
  return { sent, logged, asked, snapshots };
}

describe('a voice turn is repaired from the conversation snapshot', () => {
  test('Cancel remains a bare cut during playback despite the nearby name Kansell', async () => {
    const terms = extractTerms(['I checked with Kansell this morning.']);
    const run = await turn(() => terms, 'Cancel.', true);
    expect(run.snapshots.some(snapshot => snapshot.last?.code === 'stop_word')).toBe(true);
    expect(run.snapshots.filter(snapshot => snapshot.words?.final).at(-1)?.words?.text).toBe('Cancel.');
    expect(run.sent.some(text => text.includes('Kansell'))).toBe(false);
  });

  test.each(['open', 'class'])('the sender and final display use the same single repair pass (%s)', async cue => {
    const terms = extractTerms(['I checked Kokoro and KokoroClient.']);
    const run = await turn(() => terms, `${cue} kokono client`);
    expect(run.sent).toEqual([`${cue} Kokoro client`]);
    expect(run.snapshots.filter(snapshot => snapshot.words?.final).at(-1)?.words?.text).toBe(run.sent[0]);
  });

  test('with a snapshot the misheard file and name are put right before the message is sent', async () => {
    const run = await turn(() => CONVERSATION);
    expect(run.sent).toEqual(['please open parakeet-session.ts and ask the Kokoro voice about it']);
    expect(run.asked.every(id => id === 'fer-1')).toBe(true);
  });

  test('without one (no port, or none ready yet) the turn is exactly what was heard', async () => {
    expect((await turn(undefined)).sent).toEqual([HEARD]);
    expect((await turn(() => undefined)).sent).toEqual([HEARD]);
  });

  test('the per-turn log carries numbers only: how many terms, how many repairs, how long; never a word', async () => {
    const run = await turn(() => CONVERSATION);
    const line = run.logged.find(entry => entry.startsWith('voice.stream.context '));
    expect(line).toBeDefined();
    const fields = JSON.parse((line ?? '').slice('voice.stream.context '.length)) as Record<string, unknown>;
    expect(fields).toMatchObject({ stream: 'abc123', terms: CONVERSATION.terms.length, repairs: 2 });
    expect(typeof fields.ms).toBe('number');
    expect(Object.keys(fields).sort()).toEqual(['ms', 'repairs', 'stream', 'terms', 'turn']);
    const everything = run.logged.join('\n').toLowerCase();
    for (const word of ['parakeet', 'kokoro', 'cocoa']) expect(everything).not.toContain(word);
  });

  test('a turn with nothing to repair, or no snapshot, logs no context line (no noise)', async () => {
    expect((await turn(undefined)).logged.some(entry => entry.startsWith('voice.stream.context'))).toBe(false);
  });
});

import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import { spansFromProbabilities, VAD_CHUNK } from '../../../daemon/lib/engine/spans.ts';
import { extractTerms } from '../../../daemon/lib/stream/context-terms.ts';
import { VoiceStream, type StreamParts } from '../../../daemon/lib/stream/session.ts';
import { decodeDownlinkUnit, type VoiceSpan } from '../../../contract/index.ts';
import { fakeCodecs, uplink } from '../../support/daemon/stream-codec.ts';
import { turnsOver } from '../../support/daemon/turns.ts';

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
  for (let round = 0; round < 8; round += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const HEARD = 'please open parakeet session dot ts and ask the cocoa row voice about it';
const CONVERSATION = extractTerms(['Look at parakeet-session.ts and tell me how Kokoro speaks the reply.']);

async function turn(terms: StreamParts['terms']) {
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
      openTurn: turnsOver(async () => ({ text: HEARD, decodeMs: 10, realTimeFactor: 0.1 })),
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
  await talk(1_500, true);
  await talk(2_500, false);
  return { sent, logged, asked };
}

describe('a voice turn is repaired from the conversation snapshot', () => {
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

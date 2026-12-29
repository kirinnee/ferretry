import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { type ReplySpeakerApi, encodePlayedFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { logCallCounts } from '../../../daemon/lib/stream/end-log.ts';
import { ReplyOut } from '../../../daemon/lib/stream/reply-out.ts';
import { nextTurn } from '../../support/turns.ts';

/** A sentence the row knows, so it can look for any of it, and for the names, in what the end of the call logs. */
const SENTENCE = 'Mildred Quimby asked for the Zanzibar invoice number 48213 from conversation chat-77';
const PRIVATE = ['Mildred', 'Quimby', 'Zanzibar', 'invoice', '48213', 'conversation', 'chat-77', 'ferret-9'];

type Fields = Record<string, string | number | boolean> | undefined;

describe('the line of counts holds nothing of the call', () => {
  test('a call with a known sentence: the counts line is numbers and fixed words, and none of the sentence, a name or an id is in it', async () => {
    const clock = fixedClock();
    const lines: { message: string; fields: Fields }[] = [];
    const log = { info: (message: string, fields?: Fields) => void lines.push({ message, fields }) };
    const reply: ReplySpeakerApi = {
      view: async () => ({ state: 'ready' }) as Awaited<ReturnType<ReplySpeakerApi['view']>>,
      warm: async () => undefined,
      speak: async text => ({
        samples: new Float32Array(text.length * 160).fill(0.5),
        speakMs: 40,
        engine: 'native',
        pace: 2,
      }),
    };
    const out = new ReplyOut({
      reply,
      clock,
      streamId: 'stream-1',
      log,
      ended: () => false,
      slowClass: () => false,
      noteSoon: () => undefined,
      pauseMs: () => 1_000,
      encode: async samples => Array.from({ length: Math.ceil(samples.length / 640) }, () => Uint8Array.of(1)),
      backlogBytes: () => 0,
      backlogLimitBytes: () => 18_240,
      areaBytes: () => 800,
      soundReady: () => undefined,
    });
    out.begin();
    for (let round = 0; round < 12; round += 1) await nextTurn();
    out.onFrame(encodeSpeakFrame({ t: 'speak', id: 0, text: SENTENCE }));
    for (let round = 0; round < 12; round += 1) await nextTurn();
    out.onFrame(encodePlayedFrame({ gaps: 1, longestGapMs: 90, gapMs: 90, pauses: 0, pauseMs: 0, unseen: 0 }));

    logCallCounts({ streamId: 'stream-1', log }, out.counts(), { way: 'relay', cpus: 4 });
    const counts = lines.filter(line => line.message === 'voice.stream.counts');
    expect(counts).toHaveLength(1);
    expect(counts[0]?.fields).toMatchObject({
      engine: 'native',
      pace: 2,
      gaps: 1,
      longestGapMs: 90,
      way: 'relay',
      cpus: 4,
    });
    for (const value of Object.values(counts[0]?.fields ?? {})) expect(['string', 'number']).toContain(typeof value);
    // Not one word of the call anywhere a log line of the stream carries it.
    const everything = JSON.stringify(lines);
    for (const word of PRIVATE) expect(everything).not.toContain(word);
    // The only string values of the line are fixed words.
    const words = Object.entries(counts[0]?.fields ?? {}).filter(([, value]) => typeof value === 'string');
    expect(words.map(([key]) => key).sort()).toEqual(['engine', 'stream', 'way']);
  });
});

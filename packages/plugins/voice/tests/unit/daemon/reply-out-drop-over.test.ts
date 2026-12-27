import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { encodeSpeakFrame, type ReplySpeakerApi } from '../../../contract/index.ts';
import { ReplyOut } from '../../../daemon/lib/stream/reply-out.ts';
import { nextTurn } from '../../support/turns.ts';

/**
 * `ReplyOut.dropOver` on its own, over a reply that really went down as sound: the engine heard `text` (what the speaker lock kept)
 * and `whole` (everything it heard). The lock may take words away; it must never let the reply's own words through.
 */

const LINE = 'The talk is at Cedar Hall, which hosts the chess club every Thursday evening.';
const settle = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await nextTurn();
};

/** A ReplyOut that spoke `LINE` and sent all its sound down; resolves with the stream clock at the end of it. */
const spoke = async () => {
  const clock = fixedClock();
  const logs: string[] = [];
  const reply: ReplySpeakerApi = {
    view: async () => ({ state: 'ready' }) as Awaited<ReturnType<ReplySpeakerApi['view']>>,
    warm: async () => undefined,
    speak: async text => ({ samples: new Float32Array(text.length * 160).fill(0.5), speakMs: 1 }),
  };
  const out = new ReplyOut({
    reply,
    clock,
    streamId: 'out123',
    log: { info: message => void logs.push(message) },
    slowClass: () => false,
    ended: () => false,
    noteSoon: () => undefined,
    pauseMs: () => 1_000,
    encode: async samples => Array.from({ length: Math.ceil(samples.length / 640) }, () => Uint8Array.of(1)),
    backlogBytes: () => 0,
    backlogLimitBytes: () => 1_000_000,
    areaBytes: () => 10_000,
  });
  out.begin();
  await settle();
  out.onFrame(encodeSpeakFrame({ t: 'speak', id: 0, text: LINE }));
  await settle();
  const began = clock.nowMs();
  for (let tick = 0; tick < 60 && out.nextSound() !== undefined; tick += 1) {
    await clock.advance(200);
    await settle();
  }
  return { out, logs, onset: began + 500 };
};

const turn = (text: string, onset: number | undefined) => ({ text, purpose: 'chat', over: false, onset, turn: 1 });

describe('ReplyOut.dropOver: the whole heard text', () => {
  test('words the lock trimmed to one are the echo the whole text is', async () => {
    const { out, onset } = await spoke();
    expect(out.dropOver(turn('Hall', onset), 'Hall which hosts')).toBe('echo');
  });

  test('without the whole text the one word left is no echo (the check needs two words)', async () => {
    const { out, onset } = await spoke();
    expect(out.dropOver(turn('Hall', onset))).toBeUndefined();
  });

  test('a whole text that is not the reply is not an echo either', async () => {
    const { out, onset } = await spoke();
    expect(out.dropOver(turn('Hall', onset), 'Hall parking is free')).toBeUndefined();
  });

  test('a turn that began long after the reply is never an echo, whole or not', async () => {
    const { out, onset } = await spoke();
    expect(out.dropOver(turn('Hall', onset + 600_000), 'Hall which hosts')).toBeUndefined();
  });
});

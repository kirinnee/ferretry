import { describe, expect, test } from 'bun:test';
import {
  CLASS_UNIT_SIZES,
  DownlinkPacketsSchema,
  KEPT_WORDS_MAX_BYTES,
  KeptFragmentSchema,
  KeptWordsSchema,
  LineCaptionSchema,
  LinkClassSchema,
  StreamCodecSchema,
  StreamSnapshotSchema,
  StreamSnapshotV2Schema,
  StreamStartSchema,
  StreamStartV2Schema,
  TICK_MS,
  UNIT_MS,
  downlinkUnitBytesOf,
  uplinkUnitBytesOf,
} from '../../../contract/index.ts';

/** v2 is DECLARED beside v1 and the wire accepts only v1: these pin both halves. */
describe('stream v2 declarations', () => {
  test('the class table is PLAN §3.3: sizes per class, and the rates they make', () => {
    expect(CLASS_UNIT_SIZES.clean).toEqual({
      upOpusBytes: 160,
      upSlotBytes: 64,
      downOpusBytes: 800,
      downSlotBytes: 1_024,
    });
    expect(CLASS_UNIT_SIZES.a).toEqual({ upOpusBytes: 80, upSlotBytes: 32, downOpusBytes: 400, downSlotBytes: 512 });
    expect(uplinkUnitBytesOf('clean')).toBe(224);
    expect(downlinkUnitBytesOf('clean')).toBe(1_824);
    expect(uplinkUnitBytesOf('a')).toBe(112);
    expect(downlinkUnitBytesOf('a')).toBe(912);
    const kbPerSecond = (linkClass: 'clean' | 'a'): number =>
      uplinkUnitBytesOf(linkClass) / (UNIT_MS / 1000) / 1000 + downlinkUnitBytesOf(linkClass) / (TICK_MS / 1000) / 1000;
    expect(kbPerSecond('clean')).toBeCloseTo(14.72, 2);
    expect(kbPerSecond('a')).toBeCloseTo(7.36, 2);
  });

  test('codec and class are closed sets', () => {
    expect(StreamCodecSchema.parse('opus')).toBe('opus');
    expect(StreamCodecSchema.safeParse('pcm').success).toBe(false);
    expect(LinkClassSchema.options).toEqual(['clean', 'a']);
    expect(LinkClassSchema.safeParse('b').success).toBe(false);
  });

  test('a v2 start parses for chat, test and dictate, and a v1 start is not a v2 start', () => {
    const base = { t: 'start', v: 2, codec: 'opus', class: 'clean' } as const;
    expect(
      StreamStartV2Schema.parse({ ...base, purpose: 'chat', ferretId: 'f1', session: 'abcdefgh12', reply: 'machine' })
        .purpose,
    ).toBe('chat');
    expect(StreamStartV2Schema.parse({ ...base, class: 'a', purpose: 'test', style: 'quick' }).purpose).toBe('test');
    expect(StreamStartV2Schema.parse({ ...base, purpose: 'dictate' }).purpose).toBe('dictate');
    expect(StreamStartV2Schema.safeParse({ t: 'start', v: 1, purpose: 'test' }).success).toBe(false);
    expect(StreamStartV2Schema.safeParse({ ...base, purpose: 'dictate', style: 'quick' }).success).toBe(false);
    expect(StreamStartV2Schema.safeParse({ ...base, codec: 'pcm', purpose: 'dictate' }).success).toBe(false);
  });

  test('the wire still accepts only the v1 start: a v2 start of any purpose is not one v1 defines', () => {
    expect(StreamStartSchema.safeParse({ t: 'start', v: 1, purpose: 'test' }).success).toBe(true);
    expect(StreamStartSchema.safeParse({ t: 'start', v: 1, purpose: 'dictate' }).success).toBe(true);
    expect(
      StreamStartSchema.safeParse({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'dictate' }).success,
    ).toBe(false);
  });

  test('a v2 snapshot parses with packets, a line caption and kept words; a v1 snapshot does not parse as v2', () => {
    const base = { state: 'listening', nonce: '0123456789abcdef', turn: 3 } as const;
    const v2 = StreamSnapshotV2Schema.parse({
      ...base,
      v: 2,
      packets: { count: 2, lengths: [160, 160] },
      line: { id: 4, offset: 0, total: 11, text: 'hello there' },
      kept: { streamId: 's1', turn: 2, offset: 0, total: 15, text: 'check the build' },
    });
    expect(v2.packets?.lengths).toEqual([160, 160]);
    expect(v2.line?.text).toBe('hello there');
    expect(v2.kept?.turn).toBe(2);
    expect(StreamSnapshotV2Schema.safeParse({ ...base, v: 1 }).success).toBe(false);
    expect(StreamSnapshotSchema.safeParse({ ...base, v: 2 }).success).toBe(false);
  });

  test('packets, caption and kept words refuse what does not fit', () => {
    expect(DownlinkPacketsSchema.safeParse({ count: 1, lengths: [801] }).success).toBe(false);
    expect(DownlinkPacketsSchema.safeParse({ count: 9, lengths: [] }).success).toBe(false);
    expect(LineCaptionSchema.safeParse({ id: 0, offset: 0, total: 1, text: 'x'.repeat(257) }).success).toBe(false);
    expect(KeptWordsSchema.safeParse({ turn: 0, words: '', streamId: 's' }).success).toBe(false);
    expect(
      KeptWordsSchema.safeParse({ turn: 0, words: 'x'.repeat(KEPT_WORDS_MAX_BYTES + 1), streamId: 's' }).success,
    ).toBe(false);
    // The cap is BYTES (review L1): 1,366 CJK letters are 4,098 bytes though only 1,366 UTF-16 units.
    expect(KeptWordsSchema.safeParse({ turn: 0, words: '漢'.repeat(1_366), streamId: 's' }).success).toBe(false);
    expect(KeptWordsSchema.safeParse({ turn: 0, words: '漢'.repeat(1_365), streamId: 's' }).success).toBe(true);
    expect(
      KeptFragmentSchema.safeParse({ streamId: 's1', turn: 0, offset: 0, total: KEPT_WORDS_MAX_BYTES + 1, text: 'x' })
        .success,
    ).toBe(false);
  });
});

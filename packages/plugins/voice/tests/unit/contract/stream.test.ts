import { describe, expect, test } from 'bun:test';
import {
  CLASS_UNIT_SIZES,
  CONTROLS,
  DownlinkPacketsSchema,
  FRAMES_PER_TICK,
  KEPT_WORDS_MAX_BYTES,
  KeptFragmentSchema,
  KeptWordsSchema,
  LINE_CAPTION_WORDS_MAX,
  LineCaptionSchema,
  LinkClassSchema,
  StreamCodecSchema,
  StreamProtocolError,
  StreamSnapshotSchema,
  StreamStartSchema,
  TICK_MS,
  UNIT_MS,
  UnitAssembler,
  WordsAssembler,
  backlogLimitBytesOf,
  decodeDownlinkUnit,
  decodeUplinkUnit,
  downlinkUnitBytesOf,
  encodeDownlinkUnit,
  encodeUplinkUnit,
  uplinkUnitBytesOf,
  type LinkClass,
  type StreamControl,
  type StreamSnapshot,
} from '../../../contract/index.ts';

const CLASSES: readonly LinkClass[] = ['clean', 'a'];
const NONCE = '0123456789abcdef';
const base: StreamSnapshot = { v: 2, state: 'listening', nonce: NONCE, turn: 0 };
const packet = (length: number, fill = 7): Uint8Array => new Uint8Array(length).fill(fill);
const JSON_UNIT = (linkClass: LinkClass, object: unknown): Uint8Array => {
  const json = new TextEncoder().encode(JSON.stringify(object));
  const out = new Uint8Array(downlinkUnitBytesOf(linkClass));
  new DataView(out.buffer).setUint16(CLASS_UNIT_SIZES[linkClass].downOpusBytes, json.length);
  out.set(json, CLASS_UNIT_SIZES[linkClass].downOpusBytes + 2);
  return out;
};

describe('the class table (PLAN §3.3)', () => {
  test('sizes per class, and the unit rates they make', () => {
    expect(CLASS_UNIT_SIZES.clean).toEqual({
      bitrate: 32_000,
      upOpusBytes: 160,
      upSlotBytes: 64,
      downOpusBytes: 800,
      downSlotBytes: 1_024,
    });
    expect(CLASS_UNIT_SIZES.a).toEqual({
      bitrate: 16_000,
      upOpusBytes: 80,
      upSlotBytes: 32,
      downOpusBytes: 400,
      downSlotBytes: 512,
    });
    expect([uplinkUnitBytesOf('clean'), downlinkUnitBytesOf('clean')]).toEqual([224, 1_824]);
    expect([uplinkUnitBytesOf('a'), downlinkUnitBytesOf('a')]).toEqual([112, 912]);
    const kbPerSecond = (linkClass: LinkClass): number =>
      uplinkUnitBytesOf(linkClass) / (UNIT_MS / 1000) / 1000 + downlinkUnitBytesOf(linkClass) / (TICK_MS / 1000) / 1000;
    expect(kbPerSecond('clean')).toBeCloseTo(14.72, 2);
    expect(kbPerSecond('a')).toBeCloseTo(7.36, 2);
    // Acceptance bytes per hour (unit bytes, before the carrier's sealing): clean <= 60 MB, A <= 32 MB.
    expect((kbPerSecond('clean') * 3_600) / 1000).toBeLessThanOrEqual(60);
    expect((kbPerSecond('a') * 3_600) / 1000).toBeLessThanOrEqual(32);
  });

  test('the audio of one downlink unit is exactly five constant-bitrate packets of the class, and the bitrate makes that packet size', () => {
    for (const linkClass of CLASSES) {
      const sizes = CLASS_UNIT_SIZES[linkClass];
      expect(sizes.upOpusBytes).toBe((sizes.bitrate * UNIT_MS) / 1000 / 8);
      expect(sizes.downOpusBytes).toBe(sizes.upOpusBytes * (TICK_MS / UNIT_MS));
    }
  });

  test('codec and class are closed sets', () => {
    expect(StreamCodecSchema.parse('opus')).toBe('opus');
    expect(StreamCodecSchema.safeParse('raw').success).toBe(false);
    expect(LinkClassSchema.options).toEqual(['clean', 'a']);
    expect(LinkClassSchema.safeParse('b').success).toBe(false);
  });

  test('two seconds of backlog is ten units of the class', () => {
    expect(backlogLimitBytesOf('clean')).toBe(10 * 1_824);
    expect(backlogLimitBytesOf('a')).toBe(10 * 912);
  });
});

describe('the uplink unit', () => {
  test('is one size per class whatever it carries, and round-trips', () => {
    for (const linkClass of CLASSES) {
      const sizes = CLASS_UNIT_SIZES[linkClass];
      for (const control of Object.keys(CONTROLS) as StreamControl[]) {
        for (const length of [1, sizes.upOpusBytes - 3, sizes.upOpusBytes]) {
          const bytes = encodeUplinkUnit(linkClass, { packet: packet(length), control, echo: NONCE });
          expect(bytes.byteLength).toBe(uplinkUnitBytesOf(linkClass));
          expect(decodeUplinkUnit(linkClass, bytes)).toEqual({ packet: packet(length), control, echo: NONCE });
        }
      }
      expect(
        decodeUplinkUnit(
          linkClass,
          encodeUplinkUnit(linkClass, { packet: packet(5), control: 'none', echo: undefined }),
        ).echo,
      ).toBeUndefined();
      // The unit that says `end` carries no sound.
      expect(
        decodeUplinkUnit(
          linkClass,
          encodeUplinkUnit(linkClass, { packet: new Uint8Array(0), control: 'end', echo: undefined }),
        ),
      ).toMatchObject({ control: 'end', packet: new Uint8Array(0) });
    }
  });

  test('the pre-roll mark round-trips, is left out of a unit without it, and is 0 or 1', () => {
    for (const linkClass of CLASSES) {
      const at = CLASS_UNIT_SIZES[linkClass].upOpusBytes + 12;
      const marked = encodeUplinkUnit(linkClass, { packet: packet(5), control: 'none', echo: NONCE, preRoll: true });
      expect(marked[at]).toBe(1);
      expect(decodeUplinkUnit(linkClass, marked).preRoll).toBe(true);
      const plain = encodeUplinkUnit(linkClass, { packet: packet(5), control: 'none', echo: NONCE });
      expect('preRoll' in decodeUplinkUnit(linkClass, plain)).toBe(false);
      plain[at] = 2;
      expect(() => decodeUplinkUnit(linkClass, plain)).toThrow(StreamProtocolError);
    }
  });

  test('a packet larger than its unit, the wrong size, an unknown control or a dirty padding is a protocol error', () => {
    for (const linkClass of CLASSES) {
      const sizes = CLASS_UNIT_SIZES[linkClass];
      expect(() =>
        encodeUplinkUnit(linkClass, { packet: packet(sizes.upOpusBytes + 1), control: 'none', echo: undefined }),
      ).toThrow(StreamProtocolError);
      expect(() => encodeUplinkUnit(linkClass, { packet: packet(5), control: 'none', echo: 'nope' })).toThrow(
        StreamProtocolError,
      );
      const good = encodeUplinkUnit(linkClass, { packet: packet(20), control: 'none', echo: undefined });
      expect(() => decodeUplinkUnit(linkClass, good.slice(1))).toThrow(StreamProtocolError);
      const unknown = good.slice();
      unknown[sizes.upOpusBytes] = 200;
      expect(() => decodeUplinkUnit(linkClass, unknown)).toThrow(StreamProtocolError);
      const longer = good.slice();
      new DataView(longer.buffer).setUint16(sizes.upOpusBytes + 9, sizes.upOpusBytes + 1);
      expect(() => decodeUplinkUnit(linkClass, longer)).toThrow(StreamProtocolError);
      const dirtySlot = good.slice();
      dirtySlot[good.length - 1] = 1;
      expect(() => decodeUplinkUnit(linkClass, dirtySlot)).toThrow(StreamProtocolError);
      const dirtyArea = good.slice();
      dirtyArea[sizes.upOpusBytes - 1] = 1;
      expect(() => decodeUplinkUnit(linkClass, dirtyArea)).toThrow(StreamProtocolError);
    }
  });
});

describe('the downlink unit', () => {
  test('is one size per class, parseable alone, and its size never depends on its content', () => {
    for (const linkClass of CLASSES) {
      const area = CLASS_UNIT_SIZES[linkClass].upOpusBytes;
      const quiet = encodeDownlinkUnit(linkClass, base);
      const busy = encodeDownlinkUnit(
        linkClass,
        {
          ...base,
          state: 'hearing',
          turn: 3,
          reply: 'ready',
          words: { turn: 3, rev: 2, offset: 0, total: 5, text: 'hello', final: false },
          last: { turn: 2, outcome: 'sent', sendId: 'abc:2' },
          audio: { id: 4, samples: 3_200, last: false },
        },
        [packet(area, 1), packet(area, 2), packet(area, 3), packet(area, 4), packet(area, 5)],
      );
      expect(quiet.byteLength).toBe(downlinkUnitBytesOf(linkClass));
      expect(busy.byteLength).toBe(downlinkUnitBytesOf(linkClass));
      const decoded = decodeDownlinkUnit(linkClass, busy);
      expect(decoded.snapshot).toMatchObject({ state: 'hearing', words: { text: 'hello' }, packets: { count: 5 } });
      expect(decoded.packets.map(each => each[0])).toEqual([1, 2, 3, 4, 5]);
      expect(decodeDownlinkUnit(linkClass, quiet).packets).toEqual([]);
    }
  });

  test('a short last packet and a failed line with no audio round-trip', () => {
    const last = encodeDownlinkUnit('clean', { ...base, audio: { id: 1, samples: 700, last: true } }, [
      packet(160),
      packet(160),
    ]);
    expect(decodeDownlinkUnit('clean', last).snapshot.audio).toEqual({ id: 1, samples: 700, last: true });
    const failed = encodeDownlinkUnit('a', {
      ...base,
      audio: { id: 2, samples: 0, last: true, failed: 'reply_voice_failed' },
    });
    expect(decodeDownlinkUnit('a', failed).packets).toEqual([]);
  });

  test('a packet larger than its slot, too many packets, or audio and packets that disagree are protocol errors', () => {
    for (const linkClass of CLASSES) {
      const sizes = CLASS_UNIT_SIZES[linkClass];
      expect(() =>
        encodeDownlinkUnit(linkClass, { ...base, audio: { id: 0, samples: 640, last: false } }, [
          packet(sizes.downOpusBytes + 1),
        ]),
      ).toThrow(StreamProtocolError);
      expect(() =>
        encodeDownlinkUnit(linkClass, { ...base, audio: { id: 0, samples: 640, last: false } }, [
          packet(sizes.upOpusBytes),
          packet(sizes.downOpusBytes),
        ]),
      ).toThrow(StreamProtocolError);
      expect(() =>
        encodeDownlinkUnit(
          linkClass,
          { ...base, audio: { id: 0, samples: 640 * 9, last: false } },
          Array.from({ length: FRAMES_PER_TICK + 1 }, () => packet(1)),
        ),
      ).toThrow(StreamProtocolError);
      expect(() => encodeDownlinkUnit(linkClass, { ...base, audio: { id: 0, samples: 10, last: false } })).toThrow(
        StreamProtocolError,
      );
      expect(() => encodeDownlinkUnit(linkClass, base, [packet(5)])).toThrow(StreamProtocolError);
    }
  });

  test('a unit the wrong size, with a length past its slot, no JSON, an unknown field or dirty padding is malformed', () => {
    for (const linkClass of CLASSES) {
      const sizes = CLASS_UNIT_SIZES[linkClass];
      const good = encodeDownlinkUnit(linkClass, base);
      expect(() => decodeDownlinkUnit(linkClass, good.slice(1))).toThrow(StreamProtocolError);
      const long = good.slice();
      new DataView(long.buffer).setUint16(sizes.downOpusBytes, sizes.downSlotBytes - 1);
      expect(() => decodeDownlinkUnit(linkClass, long)).toThrow(StreamProtocolError);
      expect(() => decodeDownlinkUnit(linkClass, new Uint8Array(downlinkUnitBytesOf(linkClass)))).toThrow(
        StreamProtocolError,
      );
      expect(() => decodeDownlinkUnit(linkClass, JSON_UNIT(linkClass, { ...base, secret: 1 }))).toThrow(
        StreamProtocolError,
      );
      const notJson = new Uint8Array(downlinkUnitBytesOf(linkClass));
      new DataView(notJson.buffer).setUint16(sizes.downOpusBytes, 5);
      notJson.set(new TextEncoder().encode('{nope'), sizes.downOpusBytes + 2);
      expect(() => decodeDownlinkUnit(linkClass, notJson)).toThrow(StreamProtocolError);
      const dirty = good.slice();
      dirty[good.length - 1] = 1;
      expect(() => decodeDownlinkUnit(linkClass, dirty)).toThrow(StreamProtocolError);
      const dirtyArea = good.slice();
      dirtyArea[0] = 1;
      expect(() => decodeDownlinkUnit(linkClass, dirtyArea)).toThrow(StreamProtocolError);
      // A count that disagrees with its lengths is not one this machine made.
      expect(() =>
        decodeDownlinkUnit(
          linkClass,
          JSON_UNIT(linkClass, {
            ...base,
            audio: { id: 0, samples: 640, last: false },
            packets: { count: 2, lengths: [10] },
          }),
        ),
      ).toThrow(StreamProtocolError);
    }
  });

  test('a snapshot too big for its slot is refused: the class A slot is the tight one', () => {
    for (const linkClass of CLASSES)
      expect(() =>
        encodeDownlinkUnit(linkClass, {
          ...base,
          state: 'hearing',
          turn: 1,
          words: { turn: 1, rev: 0, offset: 0, total: 2_000, text: 'x'.repeat(2_000), final: false },
        }),
      ).toThrow(StreamProtocolError);
  });

  test('a realistic busy snapshot with audio fits the class A slot (D: a long last outcome, a big count, the audio of a line)', () => {
    const busy: StreamSnapshot = {
      ...base,
      state: 'working',
      turn: 9_999,
      reply: 'loading',
      scanned: 4_000_000,
      last: { turn: 9_998, outcome: 'cancelled', sendId: 'abcdef012345:9998', code: 'engine_overloaded' },
      audio: { id: 2_147_483_647, samples: 3_200, last: false, failed: 'reply_voice_failed' },
    };
    const packets = [packet(80), packet(80), packet(80), packet(80), packet(80)];
    expect(() => encodeDownlinkUnit('a', busy, packets)).not.toThrow();
  });

  test('a snapshot carries the count of uplink units the machine has looked at, and a negative one is refused', () => {
    const withCount = decodeDownlinkUnit('clean', encodeDownlinkUnit('clean', { ...base, turn: 2, scanned: 137 }));
    expect(withCount.snapshot.scanned).toBe(137);
    expect(() => decodeDownlinkUnit('clean', JSON_UNIT('clean', { ...base, turn: 2, scanned: -1 }))).toThrow(
      StreamProtocolError,
    );
  });

  test('a v1 snapshot is not a snapshot', () => {
    expect(StreamSnapshotSchema.safeParse({ ...base, v: 1 }).success).toBe(false);
  });
});

describe('the pieces of a snapshot', () => {
  test('packets, caption and kept words refuse what does not fit', () => {
    expect(DownlinkPacketsSchema.safeParse({ count: 1, lengths: [801] }).success).toBe(false);
    expect(DownlinkPacketsSchema.safeParse({ count: 9, lengths: [] }).success).toBe(false);
  });

  test('RED→GREEN (before: the cap was 8): a unit holds at most the five 40 ms frames of its 200 ms, and six packets are refused', () => {
    const five = { count: 5, lengths: [1, 1, 1, 1, 1] };
    expect(DownlinkPacketsSchema.safeParse(five).success).toBe(true);
    expect(DownlinkPacketsSchema.safeParse({ count: 6, lengths: [1, 1, 1, 1, 1, 1] }).success).toBe(false);
  });

  test('a caption carries word starts, and a list that is too long or not whole milliseconds reads as absent instead of failing the unit', () => {
    const base = { id: 0, offset: 0, total: 9, text: 'one two three' };
    expect(LineCaptionSchema.parse({ ...base, wordsMs: [0, 300, 600] }).wordsMs).toEqual([0, 300, 600]);
    expect(LineCaptionSchema.parse(base).wordsMs).toBeUndefined();
    const over = Array.from({ length: LINE_CAPTION_WORDS_MAX + 1 }, (_, at) => at * 100);
    expect(LineCaptionSchema.parse({ ...base, wordsMs: over }).wordsMs).toBeUndefined();
    expect(LineCaptionSchema.parse({ ...base, wordsMs: [0.5, -1] }).wordsMs).toBeUndefined();
    const unit = encodeDownlinkUnit('clean', {
      v: 2,
      state: 'listening',
      nonce: '0'.repeat(16),
      turn: 0,
      line: { ...base, wordsMs: [0, 300, 600] },
    });
    expect(decodeDownlinkUnit('clean', unit).snapshot.line?.wordsMs).toEqual([0, 300, 600]);
  });

  test('caption and kept words refuse what does not fit', () => {
    expect(LineCaptionSchema.safeParse({ id: 0, offset: 0, total: 1, text: 'x'.repeat(257) }).success).toBe(false);
    expect(KeptWordsSchema.safeParse({ turn: 0, words: '', streamId: 's' }).success).toBe(false);
    expect(
      KeptWordsSchema.safeParse({ turn: 0, words: 'x'.repeat(KEPT_WORDS_MAX_BYTES + 1), streamId: 's' }).success,
    ).toBe(false);
  });
  // The cap is BYTES: 1,366 CJK letters are 4,098 bytes though only 1,366 UTF-16 units.
  expect(KeptWordsSchema.safeParse({ turn: 0, words: '漢'.repeat(1_366), streamId: 's' }).success).toBe(false);
  expect(KeptWordsSchema.safeParse({ turn: 0, words: '漢'.repeat(1_365), streamId: 's' }).success).toBe(true);
  expect(
    KeptFragmentSchema.safeParse({ streamId: 's1', turn: 0, offset: 0, total: KEPT_WORDS_MAX_BYTES + 1, text: 'x' })
      .success,
  ).toBe(false);

  test('the assembler cuts fixed units out of any chunking and holds a partial one', () => {
    const assembler = new UnitAssembler(4);
    expect(assembler.push(Uint8Array.of(1, 2, 3))).toEqual([]);
    expect(assembler.pending).toBe(3);
    expect(assembler.push(Uint8Array.of(4, 5, 6, 7, 8, 9))).toEqual([
      Uint8Array.of(1, 2, 3, 4),
      Uint8Array.of(5, 6, 7, 8),
    ]);
    expect(assembler.pending).toBe(1);
  });

  test('words must arrive in order, from offset 0, with a steady total', () => {
    const words = new WordsAssembler();
    const piece = (offset: number, text: string, total = 6, rev = 0) => ({
      turn: 1,
      rev,
      offset,
      total,
      text,
      final: false,
    });
    expect(words.accept(piece(0, 'abc'))).toBeUndefined();
    expect(() => words.accept(piece(0, 'abc'))).toThrow(StreamProtocolError);
    expect(words.accept(piece(3, 'def'))).toMatchObject({ text: 'abcdef' });
    expect(words.accept(piece(0, 'xy', 2, 1))).toMatchObject({ text: 'xy' });
    expect(() => new WordsAssembler().accept(piece(2, 'c'))).toThrow(StreamProtocolError);
    expect(() => words.accept(piece(2, 'zz', 9, 1))).toThrow(StreamProtocolError);
  });
});

describe('the start record', () => {
  const header = { t: 'start', v: 2, codec: 'opus', class: 'clean' } as const;

  test('is v2 only, names the codec and the class, and is one of three shapes', () => {
    expect(StreamStartSchema.parse({ ...header, purpose: 'test', reply: 'machine' })).toMatchObject({
      reply: 'machine',
    });
    expect(
      StreamStartSchema.parse({
        ...header,
        class: 'a',
        purpose: 'chat',
        ferretId: 'f1',
        session: 'vm-test-session',
        style: 'quick',
        reply: 'machine',
      }).purpose,
    ).toBe('chat');
    expect(StreamStartSchema.parse({ ...header, purpose: 'dictate' }).purpose).toBe('dictate');
    expect(StreamStartSchema.safeParse({ ...header, purpose: 'chat', ferretId: 'f1' }).success).toBe(true);
  });

  test('v1, a missing codec or class, another codec, class B, a reply other than the machine, or extra fields are refused', () => {
    expect(StreamStartSchema.safeParse({ t: 'start', v: 1, purpose: 'test' }).success).toBe(false);
    expect(StreamStartSchema.safeParse({ t: 'start', v: 2, purpose: 'test' }).success).toBe(false);
    expect(StreamStartSchema.safeParse({ ...header, codec: 'raw', purpose: 'test' }).success).toBe(false);
    expect(StreamStartSchema.safeParse({ ...header, class: 'b', purpose: 'test' }).success).toBe(false);
    expect(StreamStartSchema.safeParse({ ...header, purpose: 'test', reply: 'phone' }).success).toBe(false);
    expect(StreamStartSchema.safeParse({ ...header, purpose: 'test', ferretId: 'f1' }).success).toBe(false);
    expect(StreamStartSchema.safeParse({ ...header, purpose: 'dictate', style: 'quick' }).success).toBe(false);
    expect(StreamStartSchema.safeParse({ ...header, purpose: 'chat', session: 'vm-test-session' }).success).toBe(false);
    for (const session of ['short', 'has space in it', 'x'.repeat(65)])
      expect(StreamStartSchema.safeParse({ ...header, purpose: 'chat', ferretId: 'f1', session }).success).toBe(false);
  });
});

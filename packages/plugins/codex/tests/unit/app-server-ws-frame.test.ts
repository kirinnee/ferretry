import { describe, expect, test } from 'bun:test';
import {
  acceptKeyFor,
  encodeClose,
  encodeFrame,
  encodePing,
  encodePong,
  encodeText,
  readUpgradeResponse,
  upgradeRequest,
  WS_MAX_HEAD_BYTES,
  WS_OPCODE,
  WsReader,
  type WsMessage,
} from '../../daemon/lib/app-server/ws-frame.ts';

const KEY = new Uint8Array([0x37, 0xfa, 0x21, 0x3d]);
const enc = new TextEncoder();
const hex = (bytes: Uint8Array) => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');

/** A server frame: never masked. */
function serverFrame(opcode: number, payload: Uint8Array, fin = true): Uint8Array {
  const length = payload.length;
  const head =
    length < 126
      ? [0, length]
      : length <= 0xffff
        ? [0, 126, length >> 8, length & 0xff]
        : [0, 127, 0, 0, 0, 0, (length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff];
  head[0] = (fin ? 0x80 : 0) | opcode;
  return new Uint8Array([...head, ...payload]);
}
const text = (s: string, fin = true) => serverFrame(WS_OPCODE.text, enc.encode(s), fin);
const join = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap(part => [...part]));
const feed = (reader: WsReader, bytes: Uint8Array): WsMessage[] => reader.push(bytes);

describe('client frames are masked', () => {
  test('the RFC 6455 §5.7 example: a masked "Hello"', () => {
    const frame = encodeText('Hello', new Uint8Array([0x37, 0xfa, 0x21, 0x3d]));
    expect(hex(frame)).toBe('818537fa213d7f9f4d5158');
  });

  test('short, 16-bit and 64-bit lengths each use their own header, and unmask back to the payload', () => {
    for (const [size, header] of [
      [5, 2],
      [125, 2],
      [126, 4],
      [65_535, 4],
      [65_536, 10],
    ] as const) {
      const payload = new Uint8Array(size).map((_, i) => i % 251);
      const frame = encodeFrame(WS_OPCODE.binary, payload, KEY);
      expect(frame.length).toBe(header + 4 + size);
      expect(frame[0]).toBe(0x82);
      expect((frame[1] as number) & 0x80).toBe(0x80);
      const body = frame.subarray(header + 4).map((b, i) => b ^ (KEY[i % 4] as number));
      expect(body).toEqual(payload);
    }
  });

  test('a fragment says it is not the last', () => {
    expect(encodeFrame(WS_OPCODE.text, enc.encode('a'), KEY, false)[0]).toBe(0x01);
  });

  test('ping, pong and close are control frames; a close carries its code and reason', () => {
    expect(encodePing(enc.encode('p'), KEY)[0]).toBe(0x89);
    expect(encodePong(enc.encode('p'), KEY)[0]).toBe(0x8a);
    const close = encodeClose(1000, 'bye', KEY);
    expect(close[0]).toBe(0x88);
    const body = close.subarray(6).map((b, i) => b ^ (KEY[i % 4] as number));
    expect([...body]).toEqual([0x03, 0xe8, ...enc.encode('bye')]);
  });

  test('a close reason too long for a control frame is cut, never refused', () => {
    expect(encodeClose(1001, 'x'.repeat(500), KEY).length).toBe(2 + 4 + 125);
  });

  test('a key that is not 4 bytes, a long control frame and a split control frame are refused', () => {
    expect(() => encodeFrame(WS_OPCODE.text, new Uint8Array(1), new Uint8Array(3))).toThrow(RangeError);
    expect(() => encodePing(new Uint8Array(126), KEY)).toThrow(RangeError);
    expect(() => encodeFrame(WS_OPCODE.ping, new Uint8Array(1), KEY, false)).toThrow(RangeError);
  });
});

describe('the upgrade handshake', () => {
  test('the accept key of the RFC 6455 §1.3 example', () => {
    expect(acceptKeyFor('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });

  test('the request is an HTTP/1.1 upgrade with the key and version 13, ended by a blank line', () => {
    const request = upgradeRequest({ host: 'localhost', path: '/rpc', key: 'abc==' });
    expect(request.split('\r\n')).toEqual([
      'GET /rpc HTTP/1.1',
      'Host: localhost',
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Key: abc==',
      'Sec-WebSocket-Version: 13',
      '',
      '',
    ]);
  });

  const key = 'dGhlIHNhbXBsZSBub25jZQ==';
  const answer = (status: string, headers: Record<string, string>) =>
    enc.encode([`HTTP/1.1 ${status}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n'));
  const good = { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Accept': 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=' };

  test('a complete answer is accepted, and the bytes after it are the first frame bytes', () => {
    const first = text('hi');
    const result = readUpgradeResponse(join(answer('101 Switching Protocols', good), first), key);
    expect(result.type).toBe('accepted');
    expect(result.type === 'accepted' && [...result.rest]).toEqual([...first]);
  });

  test('header names are case-insensitive', () => {
    const result = readUpgradeResponse(
      answer('101 Switching Protocols', { upgrade: 'WebSocket', 'sec-websocket-accept': good['Sec-WebSocket-Accept'] }),
      key,
    );
    expect(result.type).toBe('accepted');
  });

  test('an answer cut short asks for more, at any point', () => {
    const whole = answer('101 Switching Protocols', good);
    for (const cut of [0, 10, whole.length - 1])
      expect(readUpgradeResponse(whole.subarray(0, cut), key)).toEqual({ type: 'need-more' });
  });

  test('anything but a right 101 is refused with the reason', () => {
    const reason = (bytes: Uint8Array) => {
      const result = readUpgradeResponse(bytes, key);
      return result.type === 'refused' ? result.reason : result.type;
    };
    expect(reason(answer('403 Forbidden', {}))).toBe('the server answered 403, not 101');
    expect(reason(enc.encode('garbage\r\n\r\n'))).toBe('the server answered something that is not HTTP, not 101');
    expect(
      reason(
        answer('101 Switching Protocols', {
          Connection: 'Upgrade',
          'Sec-WebSocket-Accept': good['Sec-WebSocket-Accept'],
        }),
      ),
    ).toBe('the answer is not a WebSocket upgrade');
    expect(reason(answer('101 Switching Protocols', { ...good, 'Sec-WebSocket-Accept': 'nope' }))).toBe(
      'the accept key is wrong',
    );
  });

  test('a head that never ends, or is too long even when it does, is refused', () => {
    expect(readUpgradeResponse(new Uint8Array(WS_MAX_HEAD_BYTES + 1), key).type).toBe('refused');
    const long = enc.encode(`HTTP/1.1 101 x\r\nX: ${'a'.repeat(WS_MAX_HEAD_BYTES)}\r\n\r\n`);
    expect(readUpgradeResponse(long, key).type).toBe('refused');
  });

  test('a header line with no colon is skipped, not fatal', () => {
    const lines = [
      'HTTP/1.1 101 Switching Protocols',
      'oddline',
      'Upgrade: websocket',
      `Sec-WebSocket-Accept: ${good['Sec-WebSocket-Accept']}`,
      '',
      '',
    ];
    expect(readUpgradeResponse(enc.encode(lines.join('\r\n')), key).type).toBe('accepted');
  });
});

describe('the reader', () => {
  test('a text frame, a binary frame and a pong, in one chunk', () => {
    const reader = new WsReader();
    const out = feed(
      reader,
      join(
        text('{"a":1}'),
        serverFrame(WS_OPCODE.binary, new Uint8Array([1, 2])),
        serverFrame(WS_OPCODE.pong, enc.encode('x')),
      ),
    );
    expect(out).toEqual([
      { type: 'text', text: '{"a":1}' },
      { type: 'binary', bytes: new Uint8Array([1, 2]) },
      { type: 'pong', payload: enc.encode('x') },
    ]);
  });

  test('a frame that arrives one byte at a time is whole at its last byte, and not before', () => {
    const reader = new WsReader();
    const frame = text('slow');
    const out: WsMessage[] = [];
    frame.forEach((byte, i) => {
      const got = feed(reader, new Uint8Array([byte]));
      if (i < frame.length - 1) expect(got).toEqual([]);
      out.push(...got);
    });
    expect(out).toEqual([{ type: 'text', text: 'slow' }]);
  });

  test('16-bit and 64-bit lengths are read (64-bit split across chunks)', () => {
    const reader = new WsReader();
    const mid = 'm'.repeat(300);
    expect(feed(reader, text(mid))).toEqual([{ type: 'text', text: mid }]);
    const big = 'b'.repeat(70_000);
    const frame = text(big);
    expect(feed(reader, frame.subarray(0, 5))).toEqual([]);
    expect(feed(reader, frame.subarray(5, 9))).toEqual([]);
    expect(feed(reader, frame.subarray(9))).toEqual([{ type: 'text', text: big }]);
  });

  test('a fragmented text message is joined, with a ping answered in between, and a character split across fragments survives', () => {
    const reader = new WsReader();
    const bytes = enc.encode('é€'); // 2 + 3 bytes
    const out = feed(
      reader,
      join(
        serverFrame(WS_OPCODE.text, bytes.subarray(0, 1), false),
        serverFrame(WS_OPCODE.ping, enc.encode('?')),
        serverFrame(WS_OPCODE.continuation, bytes.subarray(1, 3), false),
        serverFrame(WS_OPCODE.continuation, bytes.subarray(3)),
      ),
    );
    expect(out).toEqual([
      { type: 'ping', payload: enc.encode('?') },
      { type: 'text', text: 'é€' },
    ]);
  });

  test('a fragmented binary message is joined', () => {
    const reader = new WsReader();
    const out = feed(
      reader,
      join(
        serverFrame(WS_OPCODE.binary, new Uint8Array([1]), false),
        serverFrame(WS_OPCODE.continuation, new Uint8Array([2])),
      ),
    );
    expect(out).toEqual([{ type: 'binary', bytes: new Uint8Array([1, 2]) }]);
  });

  test('a close with a code and reason, a close with nothing, and the reader is over after either', () => {
    const withCode = new WsReader();
    expect(
      feed(withCode, serverFrame(WS_OPCODE.close, new Uint8Array([0x03, 0xe9, ...enc.encode('going away')]))),
    ).toEqual([{ type: 'close', code: 1001, reason: 'going away' }]);
    expect(withCode.over).toBe(true);
    expect(feed(withCode, text('late'))).toEqual([]);
    const bare = new WsReader();
    expect(feed(bare, serverFrame(WS_OPCODE.close, new Uint8Array(0)))).toEqual([{ type: 'close', reason: '' }]);
  });

  test('frames after a close in the same chunk are not delivered', () => {
    const reader = new WsReader();
    expect(feed(reader, join(serverFrame(WS_OPCODE.close, new Uint8Array(0)), text('after')))).toEqual([
      { type: 'close', reason: '' },
    ]);
  });

  describe('protocol violations end the reader with the close code to send', () => {
    const violation = (bytes: Uint8Array, max?: number) => {
      const reader = new WsReader(max);
      const out = feed(reader, bytes);
      expect(reader.over).toBe(true);
      expect(feed(reader, text('ignored'))).toEqual([]);
      const last = out.at(-1);
      return last?.type === 'protocol-error' ? [last.code, last.reason] : last;
    };

    test('a masked server frame', () => {
      expect(violation(new Uint8Array([0x81, 0x81, 0, 0, 0, 0, 0x41]))).toEqual([
        1002,
        'a server frame must not be masked',
      ]);
    });
    test('a reserved bit', () => {
      expect(violation(new Uint8Array([0xc1, 0x00]))).toEqual([1002, 'a reserved bit is set']);
    });
    test('a continuation with nothing to continue', () => {
      expect(violation(serverFrame(WS_OPCODE.continuation, new Uint8Array(1)))).toEqual([
        1002,
        'a continuation with nothing to continue',
      ]);
    });
    test('a new message inside a fragmented one', () => {
      expect(violation(join(serverFrame(WS_OPCODE.text, new Uint8Array(1), false), text('x')))).toEqual([
        1002,
        'a new message began inside a fragmented one',
      ]);
    });
    test('an unknown data opcode and an unknown control opcode', () => {
      expect(violation(serverFrame(0x3, new Uint8Array(0)))).toEqual([1002, 'an unknown data opcode']);
      expect(violation(serverFrame(0xb, new Uint8Array(0)))).toEqual([1002, 'an unknown control opcode']);
    });
    test('a split or oversized control frame', () => {
      expect(violation(serverFrame(WS_OPCODE.ping, new Uint8Array(1), false))).toEqual([
        1002,
        'a control frame is split or too long',
      ]);
      expect(violation(new Uint8Array([0x89, 126, 0, 126, ...new Uint8Array(126)]))).toEqual([
        1002,
        'a control frame is split or too long',
      ]);
    });
    test('a close with half a code, or a reason that is not UTF-8', () => {
      expect(violation(serverFrame(WS_OPCODE.close, new Uint8Array([3])))).toEqual([
        1002,
        'a close frame with a half code',
      ]);
      expect(violation(serverFrame(WS_OPCODE.close, new Uint8Array([3, 232, 0xff])))).toEqual([
        1007,
        'the close reason is not UTF-8',
      ]);
    });
    test('a text message that is not UTF-8', () => {
      expect(violation(serverFrame(WS_OPCODE.text, new Uint8Array([0xc3, 0x28])))).toEqual([
        1007,
        'a text message is not UTF-8',
      ]);
    });
    test('a 64-bit length with its top bit set', () => {
      expect(violation(new Uint8Array([0x82, 127, 0x80, 0, 0, 0, 0, 0, 0, 0]))).toEqual([
        1002,
        'the length has its top bit set',
      ]);
    });
    test('a message over the cap: declared in one frame, or grown by fragments', () => {
      expect(violation(new Uint8Array([0x82, 127, 0, 0, 0, 0, 0, 0, 0x04, 0x00]), 1000)).toEqual([
        1009,
        'the message is too large',
      ]);
      expect(
        violation(
          join(
            serverFrame(WS_OPCODE.binary, new Uint8Array(600), false),
            serverFrame(WS_OPCODE.continuation, new Uint8Array(600)),
          ),
          1000,
        ),
      ).toEqual([1009, 'the message is too large']);
    });
  });
});

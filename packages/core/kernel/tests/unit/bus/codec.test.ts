import { describe, expect, test } from 'bun:test';
import { decodeFrame, encodeFrame } from '../../../bus/index.ts';
import { parseHostFrame } from '../../../bus/lib/parse.ts';

const text = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);

describe('the wire form of a frame', () => {
  test('JSON round trips, and bytes travel as one reserved key and come back as bytes', () => {
    const frame = { t: 'evt', topic: 'x', body: { a: [1, null, 'b'], raw: new Uint8Array([0, 255, 7]) } };
    const back = decodeFrame(encodeFrame(frame) ?? new Uint8Array()) as typeof frame;
    expect(back.body.a).toEqual([1, null, 'b']);
    expect(back.body.raw).toEqual(new Uint8Array([0, 255, 7]));
    expect(text(encodeFrame({ raw: new Uint8Array([1]) }))).toBe('{"raw":{"$b64":"AQ=="}}');
  });

  test('a JSON body that uses the reserved key is not sent', () => {
    expect(encodeFrame({ body: { $b64: 'AQ==' } })).toBeUndefined();
    expect(encodeFrame({ body: [{ deep: { $b64: 1 } }] })).toBeUndefined();
  });

  test('a frame that cannot be written as JSON is not sent', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(encodeFrame(cycle)).toBeUndefined();
    expect(encodeFrame({ n: 1n })).toBeUndefined();
  });

  test('bytes that are not JSON, or not text, decode to nothing', () => {
    expect(decodeFrame(new TextEncoder().encode('{nope'))).toBeUndefined();
    expect(decodeFrame(new Uint8Array([0xff, 0xfe, 0x22]))).toBeUndefined();
  });

  test('only an object with the reserved key ALONE and a string is read as bytes', () => {
    const read = (json: string): unknown => decodeFrame(new TextEncoder().encode(json));
    expect(read('{"$b64":"AQ==","x":1}')).toEqual({ $b64: 'AQ==', x: 1 });
    expect(read('{"$b64":5}')).toEqual({ $b64: 5 });
    expect(read('[{"a":1},"s",null,3]')).toEqual([{ a: 1 }, 's', null, 3]);
  });
});

describe('the principal a host request carries, on the wire', () => {
  const request = (principal: unknown) => ({
    t: 'req',
    id: 'r1',
    caller: 'plugin',
    method: 'm',
    deadlineMs: 1000,
    body: null,
    principal,
  });

  test.each([
    [{ kind: 'owner' }],
    [{ kind: 'device', deviceId: 'phone' }],
    [{ kind: 'agent', ferretId: 'F1' }],
    [{ kind: 'host', hostId: 'host-1' }],
  ])('%j parses', principal => {
    expect(parseHostFrame(request(principal))).toBeDefined();
  });

  test.each([
    [{ kind: 'host' }],
    [{ kind: 'owner', hostId: 'host-1' }],
    [{ kind: 'device' }],
    [{ kind: 'host', hostId: 'host-1', key: 'x' }],
    [{ kind: 'root' }],
  ])('%j does not: a principal names exactly its own id', principal => {
    expect(parseHostFrame(request(principal))).toBeUndefined();
  });
});

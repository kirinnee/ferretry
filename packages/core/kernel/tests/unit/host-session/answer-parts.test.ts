import { describe, expect, test } from 'bun:test';
import { bytesResponse, type ApiResponse } from '../../../contract/http.ts';
import { DeliveryMeter, PART_FLOOR_BYTES } from '../../../host/session/delivery-meter.ts';
import {
  answerCursor,
  MAX_PLAINTEXT_BYTES,
  responseRecords,
  SESSION_CLOSE_CODES,
  toBase64Url,
  utf8Bytes,
} from '../../../host/session/index.ts';
import { fixture, serving, type TestClient } from './harness.ts';

/**
 * A part must cross the link between two heartbeats of the browser, or a slow link can never deliver an answer.
 * The session sizes each part of an answer from what its own link has delivered: 4 KiB until it has a
 * measurement, then as much as crosses in about a second, never over one record.
 */

const BIG = { t: 'req', id: 1, method: 'GET', path: '/v1/big' };
const recordBytes = (record: Record<string, unknown>): number => utf8Bytes(JSON.stringify(record)).byteLength;
const answerParts = (client: TestClient): Record<string, unknown>[] =>
  client.records.filter(record => record['t'] === 'res' || record['t'] === 'res-more');
const bodyOf = (client: TestClient): string =>
  answerParts(client)
    .map(part => String(part['body']))
    .join('');

const bigJson = (size: number): { status: number; headers: Map<string, string>; body: string } => ({
  status: 200,
  headers: new Map([['content-type', 'application/json']]),
  body: JSON.stringify({ text: 'abcdefghij'.repeat(size / 10) }),
});

describe('the part size of an answer', () => {
  test('with nothing measured a 20 KB answer is five or more records of at most 4 KiB, whole when joined', async () => {
    const fx = await fixture();
    const answer = bigJson(20_000);
    fx.dispatch = async () => answer;
    const { client } = await serving(fx);
    await client.send(BIG);
    await client.pump();
    const parts = answerParts(client);
    expect(parts.length).toBeGreaterThanOrEqual(5);
    for (const part of parts) expect(recordBytes(part)).toBeLessThanOrEqual(PART_FLOOR_BYTES);
    expect(parts[0]?.['t']).toBe('res');
    expect(parts.slice(0, -1).every(part => part['more'] === true)).toBe(true);
    expect(parts.at(-1)?.['more']).toBeUndefined();
    expect(bodyOf(client)).toBe(answer.body);
  });

  test('credit that returns quickly grows the later parts to the largest record, and the answer still joins', async () => {
    const fx = await fixture();
    const answer = bigJson(400_000);
    fx.dispatch = async () => answer;
    const { client } = await serving(fx);
    await client.send(BIG);
    await client.pump();
    const first = answerParts(client).length;
    expect(Math.max(...answerParts(client).map(recordBytes))).toBeLessThanOrEqual(PART_FLOOR_BYTES);
    // The peer took the frames at once: the clock has not moved.
    client.returnsCredit = true;
    client.credit(16);
    await client.pump();
    const later = answerParts(client).slice(first);
    expect(Math.max(...later.map(recordBytes))).toBeGreaterThan(PART_FLOOR_BYTES * 4);
    expect(Math.max(...later.map(recordBytes))).toBeLessThanOrEqual(MAX_PLAINTEXT_BYTES);
    expect(bodyOf(client)).toBe(answer.body);
  });

  test('credit that returns slowly keeps every part at 4 KiB, and the answer still joins', async () => {
    const fx = await fixture();
    const answer = bigJson(120_000);
    fx.dispatch = async () => answer;
    const { client } = await serving(fx);
    await client.send(BIG);
    await client.pump();
    // 16 frames of about 4 KiB took half a minute: about 2 KB a second.
    fx.clock.skew(30_000);
    for (let round = 0; round < 12 && bodyOf(client).length < answer.body.length; round += 1) {
      client.credit(16);
      await client.pump();
      fx.clock.skew(30_000);
    }
    expect(bodyOf(client)).toBe(answer.body);
    for (const part of answerParts(client)) expect(recordBytes(part)).toBeLessThanOrEqual(PART_FLOOR_BYTES);
  });

  test('an answer that changed after its first parts left ends the session, as it always did', async () => {
    const fx = await fixture();
    const shared = bigJson(200_000);
    fx.dispatch = async () => ({ ...shared, late: () => shared });
    const { client } = await serving(fx);
    await client.send(BIG);
    await client.pump();
    expect(client.end).toBeUndefined();
    // Same length, so only the bytes of a part that has not been cut yet differ from what was spelled.
    shared.body = `${shared.body.slice(0, -40)}${'Z'.repeat(20)}${shared.body.slice(-20)}`;
    client.returnsCredit = true;
    client.credit(16);
    await client.pump();
    expect(client.end?.code).toBe(SESSION_CLOSE_CODES.protocolError);
  });
});

describe('cutting an answer at a size chosen per part', () => {
  const joined = (records: readonly { readonly plaintext: Uint8Array }[]): string =>
    records.map(record => (JSON.parse(new TextDecoder().decode(record.plaintext)) as { body: string }).body).join('');

  test('every part of a plain, a gzip and a binary answer is within 4 KiB and the parts are the original body', () => {
    const bytes = Uint8Array.from({ length: 30_000 }, (_unused, at) => (at * 7) % 256);
    const plain: ApiResponse = { status: 200, headers: new Map(), body: 'é"\\'.repeat(9_000) };
    const gzip: ApiResponse = { status: 200, headers: new Map(), body: '', gzip: bytes };
    const binary = bytesResponse(bytes, 'video/mp4');
    for (const [answer, wire] of [
      [plain, plain.body],
      [gzip, toBase64Url(bytes)],
      [binary, toBase64Url(bytes)],
    ] as const) {
      const records = responseRecords(1, answer, PART_FLOOR_BYTES);
      expect(records.length).toBeGreaterThanOrEqual(5);
      for (const record of records) expect(recordBytes(record as Record<string, unknown>)).toBeLessThanOrEqual(4_096);
      const cursor = answerCursor(1, answer);
      const cut = [];
      while (!cursor.done) cut.push(cursor.next(PART_FLOOR_BYTES));
      expect(cut).toHaveLength(records.length);
      expect(joined(cut)).toBe(wire);
    }
  });

  test('a part is cut at the size asked for when it is asked for, and the part that follows is cut to the next', () => {
    const cursor = answerCursor(1, { status: 200, headers: new Map(), body: 'x'.repeat(50_000) });
    expect(cursor.fitsOneRecord).toBe(true);
    const sizes = [4_096, 16_384, 4_096, MAX_PLAINTEXT_BYTES].map(limit => cursor.next(limit).plaintext.byteLength);
    expect(sizes[0]).toBeLessThanOrEqual(4_096);
    expect(sizes[1]).toBeGreaterThan(8_192);
    expect(sizes[1]).toBeLessThanOrEqual(16_384);
    expect(sizes[2]).toBeLessThanOrEqual(4_096);
    expect(cursor.done).toBe(true);
  });

  test('a permit still compares the part it was cut for: the boundaries chosen at cut time are kept', () => {
    const shared = { status: 200, headers: new Map<string, string>(), body: 'a'.repeat(30_000) };
    const cursor = answerCursor(1, { ...shared, late: () => shared });
    const one = cursor.next(4_096);
    const two = cursor.next(16_384);
    const three = cursor.next(4_096);
    const rest = [];
    while (!cursor.done) rest.push(cursor.next(MAX_PLAINTEXT_BYTES));
    for (const record of [one, two, three, ...rest]) expect(record.permit?.()).toBe(true);
    // A changed byte inside the second part changes that part only.
    shared.body = `${'a'.repeat(5_000)}b${'a'.repeat(24_999)}`;
    expect(one.permit?.()).toBe(true);
    expect(two.permit?.()).toBe(false);
    expect(three.permit?.()).toBe(true);
    shared.body = 'a'.repeat(30_000);
    expect(two.permit?.()).toBe(true);
    // A longer answer changes where it ends, so the last part's `more` no longer says what it said.
    shared.body += 'a';
    expect(rest.at(-1)?.permit?.()).toBe(false);
    expect(one.permit?.()).toBe(true);
  });
});

describe('the delivery meter', () => {
  test('no measurement is the floor; a fast round is the largest record; a slow one is the floor again', () => {
    const meter = new DeliveryMeter();
    expect(meter.partBytes()).toBe(PART_FLOOR_BYTES);
    for (let frame = 0; frame < 16; frame += 1) meter.sent(1_000, 4_000);
    meter.credited(1_150, 16);
    expect(meter.partBytes()).toBe(MAX_PLAINTEXT_BYTES);
    for (let frame = 0; frame < 16; frame += 1) meter.sent(2_000, 4_000);
    meter.credited(32_000, 16);
    expect(meter.partBytes()).toBe(PART_FLOOR_BYTES);
  });

  test('a rate in between asks for what crosses in a second, and credit for frames never sent changes nothing', () => {
    const meter = new DeliveryMeter();
    meter.credited(5_000, 16);
    expect(meter.partBytes()).toBe(PART_FLOOR_BYTES);
    for (let frame = 0; frame < 10; frame += 1) meter.sent(0, 10_000);
    meter.credited(2_000, 10);
    expect(meter.partBytes()).toBe(50_000);
  });
});

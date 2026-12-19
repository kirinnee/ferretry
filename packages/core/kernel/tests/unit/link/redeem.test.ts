import { describe, expect, test } from 'bun:test';
import {
  devicePairMessage,
  RELAY_SESSION_CONCLUDED_CLOSE_CODE,
  SESSION_PROTOCOL_ID,
  toBase64Url,
} from '../../../host/session/index.ts';
import { redeemHostCode, type RedeemClient } from '../../../host/link/lib/redeem.ts';
import { newHostKeyPair } from './redeem-support.ts';
import { until } from './rig.ts';

const text = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

/** A handshaken client that records what it sends and lets a test answer as the daemon. */
function fakeClient(transcript: Uint8Array | undefined = Uint8Array.from([1, 2, 3])) {
  const sent: unknown[] = [];
  const closed: number[] = [];
  let record: ((plaintext: Uint8Array) => void) | undefined;
  let end: (() => void) | undefined;
  const client = {
    transcript,
    send: (bytes: Uint8Array) => {
      sent.push(JSON.parse(new TextDecoder().decode(bytes)));
      return true;
    },
    onRecord: (listener: (plaintext: Uint8Array) => void) => {
      record = listener;
      return () => (record = undefined);
    },
    onEnd: (listener: () => void) => {
      end = listener;
      return () => undefined;
    },
    close: (code: number) => void closed.push(code),
  } as unknown as RedeemClient;
  return { client, sent, closed, answer: (value: Uint8Array) => record?.(value), end: () => end?.() };
}

describe('redeeming a host code', () => {
  test('sends the ordinary pair record with the PUBLIC key and a proof over the transcript, and learns the host id', async () => {
    // Arrange
    const key = await newHostKeyPair();
    const fake = fakeClient();

    // Act
    const pending = redeemHostCode(fake.client, key, { code: 'ABCD-EFGH', name: 'build box' });
    await until(() => fake.sent.length > 0, 'the pair record');
    fake.answer(text({ t: 'paired', protocol: SESSION_PROTOCOL_ID, response: { deviceId: 'host-7' } }));
    const actual = await pending;

    // Assert
    expect(actual).toEqual({ ok: true, hostId: 'host-7' });
    const record = fake.sent[0] as Record<string, string>;
    expect(record).toMatchObject({
      t: 'pair',
      protocol: SESSION_PROTOCOL_ID,
      code: 'ABCD-EFGH',
      deviceName: 'build box',
      deviceKey: key.spki,
    });
    expect(record.proof).toBe(toBase64Url(await key.sign(devicePairMessage(Uint8Array.from([1, 2, 3]), key.spki))));
    expect(JSON.stringify(fake.sent)).not.toContain('pkcs8');
    expect(fake.closed).toEqual([RELAY_SESSION_CONCLUDED_CLOSE_CODE]);
  });

  test('every refusal is one sentence', async () => {
    // Arrange
    const key = await newHostKeyPair();
    const fake = fakeClient();

    // Act
    const pending = redeemHostCode(fake.client, key, { code: 'x', name: 'n' });
    await until(() => fake.sent.length > 0, 'the pair record');
    fake.answer(text({ t: 'pair-refused', protocol: SESSION_PROTOCOL_ID, reason: 'pairing_refused' }));
    const actual = await pending;

    // Assert
    expect(actual.ok).toBe(false);
    expect(!actual.ok && actual.reason).toContain('did not accept the code');
  });

  test.each([
    ['bytes that are not text', Uint8Array.from([0xff, 0xfe])],
    ['text that is not JSON', new TextEncoder().encode('nope')],
    ['a record of another shape', text({ t: 'res' })],
  ])('an answer that is %s is unreadable, never a pairing', async (_label, answer) => {
    // Arrange
    const key = await newHostKeyPair();
    const fake = fakeClient();

    // Act
    const pending = redeemHostCode(fake.client, key, { code: 'x', name: 'n' });
    await until(() => fake.sent.length > 0, 'the pair record');
    fake.answer(answer);
    const actual = await pending;

    // Assert
    expect(!actual.ok && actual.reason).toContain('unreadable');
  });

  test('a session that ends first, and one with no handshake, say so', async () => {
    // Arrange
    const key = await newHostKeyPair();
    const ending = fakeClient();
    const none = fakeClient(undefined as never);
    (none.client as { transcript: undefined }).transcript = undefined;

    // Act
    const ended = redeemHostCode(ending.client, key, { code: 'x', name: 'n' });
    await until(() => ending.sent.length > 0, 'the pair record');
    ending.end();
    const noHandshake = await redeemHostCode(none.client, key, { code: 'x', name: 'n' });

    // Assert
    expect(await ended).toEqual({ ok: false, reason: 'the session ended before the daemon answered' });
    expect(noHandshake).toEqual({ ok: false, reason: 'the session has no handshake to sign' });
    expect(none.sent).toEqual([]);
  });
});

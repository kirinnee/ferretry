import { describe, expect, test } from 'bun:test';
import { type HostKeySigner, type LinkClient, openHostLink } from '../../../host/link/lib/open-link.ts';
import type { CarrierEnd } from '../../../host/session/client/lib/client.ts';
import { SESSION_CLOSE_CODES, SESSION_PROTOCOL_ID, toBase64Url } from '../../../host/session/index.ts';

const enc = (value: unknown): Uint8Array =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

/** A handshaken client the test speaks for: it records what the link sends and says whatever the "daemon" should. */
class StubClient implements LinkClient {
  transcript: Uint8Array | undefined = new Uint8Array(32).fill(1);
  readonly sent: unknown[] = [];
  readonly closes: { code: number; reason: string }[] = [];
  queued = 0;
  private readonly records = new Set<(plaintext: Uint8Array) => void>();
  private readonly ends = new Set<(end: CarrierEnd) => void>();
  private readonly drains = new Set<() => void>();
  send(plaintext: Uint8Array): boolean {
    this.sent.push(JSON.parse(new TextDecoder().decode(plaintext)));
    return true;
  }
  buffered(): number {
    return this.queued;
  }
  onRecord(listener: (plaintext: Uint8Array) => void): () => void {
    this.records.add(listener);
    return () => this.records.delete(listener);
  }
  onEnd(listener: (end: CarrierEnd) => void): () => void {
    this.ends.add(listener);
    return () => this.ends.delete(listener);
  }
  onDrained(listener: () => void): () => void {
    this.drains.add(listener);
    return () => this.drains.delete(listener);
  }
  close(code: number, reason: string): void {
    this.closes.push({ code, reason });
  }
  say(plaintext: Uint8Array): void {
    for (const listener of [...this.records]) listener(plaintext);
  }
  end(): void {
    for (const listener of [...this.ends]) listener({ code: 1006, reason: 'gone' });
  }
  drain(): void {
    for (const listener of [...this.drains]) listener();
  }
}

const signer = (sign: HostKeySigner['sign'] = async () => new Uint8Array(64).fill(2)): HostKeySigner => ({
  linkId: 'host-a',
  sign,
});
const OPENED = { t: 'link-opened', protocol: SESSION_PROTOCOL_ID, accessExpiresAt: '2026-11-06T09:15:00.000Z' };
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

describe('openHostLink', () => {
  test('a client with no handshake has nothing to sign', async () => {
    // Arrange
    const client = new StubClient();
    client.transcript = undefined;

    // Act
    const outcome = await openHostLink(client, signer(), 'app');

    // Assert
    expect(outcome).toEqual({ ok: false, reason: 'the session has no handshake to sign' });
  });

  test('presents the credential once and answers a link only after the daemon accepts it', async () => {
    // Arrange
    const client = new StubClient();

    // Act
    const pending = openHostLink(client, signer(), 'app');
    await settle();
    client.say(enc(OPENED));
    const outcome = await pending;

    // Assert
    expect(outcome.ok).toBe(true);
    expect(client.sent).toEqual([
      {
        t: 'link',
        protocol: SESSION_PROTOCOL_ID,
        linkId: 'host-a',
        appSession: 'app',
        proof: toBase64Url(new Uint8Array(64).fill(2)),
      },
    ]);
  });

  test('a session that ends before it is accepted did not open', async () => {
    // Arrange
    const client = new StubClient();

    // Act
    const pending = openHostLink(client, signer(), 'app');
    await settle();
    client.end();

    // Assert
    expect(await pending).toEqual({ ok: false, reason: 'the daemon did not accept the link' });
  });

  test.each([
    ['bytes that are not text', new Uint8Array([0xff, 0xfe])],
    ['text that is not JSON', 'not json'],
    ['a record this side does not know', { t: 'surprise' }],
  ])('%s end the session', async (_name, plaintext) => {
    // Arrange
    const client = new StubClient();
    void openHostLink(client, signer(), 'app');
    await settle();

    // Act
    client.say(plaintext instanceof Uint8Array ? plaintext : enc(plaintext));

    // Assert
    expect(client.closes).toEqual([{ code: SESSION_CLOSE_CODES.protocolError, reason: 'unreadable link record' }]);
  });

  test('a sealed end from the daemon ends the session with its own code', async () => {
    // Arrange
    const client = new StubClient();
    void openHostLink(client, signer(), 'app');
    await settle();

    // Act
    client.say(enc({ t: 'session-end', protocol: SESSION_PROTOCOL_ID, code: 4440, reason: 'the session concluded' }));

    // Assert
    expect(client.closes).toEqual([{ code: 4440, reason: 'the session concluded' }]);
  });

  test('a renewal is answered with the same key, and one that cannot be signed ends the session', async () => {
    // Arrange
    const client = new StubClient();
    let calls = 0;
    const flaky = signer(async () => {
      calls += 1;
      if (calls > 2) throw new Error('no key');
      return new Uint8Array(64).fill(3);
    });
    void openHostLink(client, flaky, 'app');
    await settle();
    const renew = {
      t: 'renew',
      protocol: SESSION_PROTOCOL_ID,
      nonce: 'n'.repeat(43),
      expiresAt: '2026-11-06T09:15:00.000Z',
    };

    // Act
    client.say(enc(renew));
    await settle();
    client.say(enc(renew));
    await settle();

    // Assert
    expect(client.sent.at(-1)).toEqual({
      t: 'renewed',
      protocol: SESSION_PROTOCOL_ID,
      proof: toBase64Url(new Uint8Array(64).fill(3)),
    });
    expect(client.closes).toEqual([
      { code: SESSION_CLOSE_CODES.authRejected, reason: 'the host key could not sign the renewal' },
    ]);
  });

  test('a link carries bytes, refuses unreadable ones, and wakes its writer when the queue drains', async () => {
    // Arrange
    const client = new StubClient();
    const pending = openHostLink(client, signer(), 'app');
    await settle();
    client.say(enc(OPENED));
    const outcome = await pending;
    if (!outcome.ok) throw new Error('the link did not open');
    const heard: number[][] = [];
    outcome.link.onData(bytes => heard.push([...bytes]));
    const woken: string[] = [];
    outcome.link.onWritable(() => woken.push('writable'));

    // Act
    client.say(enc({ t: 'data', bytes: toBase64Url(Uint8Array.from([1, 2])) }));
    client.say(enc({ t: 'data', bytes: '!!!' }));
    client.queued = 1_000_000;
    const full = outcome.link.write(Uint8Array.from([1]));
    client.drain();
    const stillFull = woken.length;
    client.queued = 0;
    client.drain();
    client.drain();

    // Assert
    expect(heard).toEqual([[1, 2]]);
    expect(client.closes).toEqual([{ code: SESSION_CLOSE_CODES.protocolError, reason: 'unreadable link bytes' }]);
    expect(full).toBe(0);
    expect(stillFull).toBe(0);
    expect(woken).toEqual(['writable']);
  });

  test('closing the link ends the session, and the link then takes nothing and reports its end to any listener', async () => {
    // Arrange
    const client = new StubClient();
    const pending = openHostLink(client, signer(), 'app');
    await settle();
    client.say(enc(OPENED));
    const outcome = await pending;
    if (!outcome.ok) throw new Error('the link did not open');
    const closed: string[] = [];
    outcome.link.onClose(() => closed.push('first'));

    // Act
    outcome.link.close();
    client.end();
    outcome.link.onClose(() => closed.push('late'));
    await settle();

    // Assert
    expect(client.closes).toEqual([{ code: SESSION_CLOSE_CODES.protocolError, reason: 'the host closed the link' }]);
    expect(closed).toEqual(['first', 'late']);
    expect(outcome.link.write(Uint8Array.from([1]))).toBe(0);
  });
});

describe('a link the daemon ends as revoked', () => {
  test.each([
    ['revoked', SESSION_CLOSE_CODES.linkRevoked, 1],
    ['refused', SESSION_CLOSE_CODES.authRejected, 0],
  ])('tells the host only when its sealed end says %s', async (_how, code, told) => {
    // Arrange
    const client = new StubClient();
    let revoked = 0;
    void openHostLink(client, signer(), 'app', () => (revoked += 1));
    await settle();

    // Act
    client.say(enc({ t: 'session-end', protocol: SESSION_PROTOCOL_ID, code, reason: 'unknown device credential' }));

    // Assert
    expect(client.closes).toEqual([{ code, reason: 'unknown device credential' }]);
    expect(revoked).toBe(told);
  });

  test('a carrier that only closes with the code is not the daemon saying it', async () => {
    const client = new StubClient();
    let revoked = 0;
    const pending = openHostLink(client, signer(), 'app', () => (revoked += 1));
    await settle();
    client.end();
    await pending;
    expect(revoked).toBe(0);
  });
});

describe('a listener that was taken back', () => {
  test('hears no more bytes, wake-ups or closes', async () => {
    // Arrange
    const client = new StubClient();
    const pending = openHostLink(client, signer(), 'app');
    await settle();
    client.say(enc(OPENED));
    const opened = await pending;
    if (!opened.ok) throw new Error('not opened');
    const heard: string[] = [];

    // Act
    opened.link.onData(() => heard.push('data'))();
    opened.link.onWritable(() => heard.push('writable'))();
    opened.link.onClose(() => heard.push('closed'))();
    client.say(enc({ t: 'data', bytes: 'aGk' }));
    client.end();
    opened.link.onClose(() => heard.push('late'))();
    await settle();

    // Assert
    expect(heard).toEqual(['late']);
  });
});

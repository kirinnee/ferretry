import { describe, expect, test } from 'bun:test';
import { WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { FeedSchema } from '../../contract/index.ts';
import { judgeFeed, parseEnvelope, verifyEnvelope } from '../../daemon/lib/verify.ts';
import { DAY, NOW, rawFeed, signed, testKey } from './support.ts';

const crypto = new WebCryptoCloneCrypto();

describe('verifying a feed', () => {
  test('a feed signed by a compiled key verifies, and the rules take it', async () => {
    const key = await testKey();
    const verified = await verifyEnvelope(crypto, ['', key.spki], await signed(key));
    expect(verified.ok && verified.value.models.openai).toEqual(['gpt-6.2-sol', 'gpt-6.1-sol']);
    if (verified.ok) expect(judgeFeed(verified.value, undefined, NOW)).toEqual({ kind: 'take' });
  });

  test('either of the two key slots may sign (a rotation ships the next key first)', async () => {
    const [current, next] = [await testKey(), await testKey()];
    expect((await verifyEnvelope(crypto, [current.spki, next.spki], await signed(next))).ok).toBe(true);
  });

  test('with no key compiled in, nothing verifies and the sentence says so', async () => {
    const key = await testKey();
    expect(await verifyEnvelope(crypto, ['', ''], await signed(key))).toEqual({
      ok: false,
      error: 'no feed key compiled in',
    });
    expect(await verifyEnvelope(crypto, ['not base64url!', ''], await signed(key))).toMatchObject({ ok: false });
  });

  test('a feed signed by a key this build does not hold is refused as unknown', async () => {
    const [trusted, stranger] = [await testKey(), await testKey()];
    expect(await verifyEnvelope(crypto, [trusted.spki], await signed(stranger))).toEqual({
      ok: false,
      error: 'it is signed by a key this build does not trust',
    });
  });

  test('a feed changed after it was signed no longer verifies', async () => {
    const key = await testKey();
    const envelope = await signed(key);
    const tampered = { ...envelope, feed: { ...envelope.feed, models: { anthropic: ['claude-evil'] } } };
    expect(await verifyEnvelope(crypto, [key.spki], tampered)).toEqual({
      ok: false,
      error: 'its signature does not verify',
    });
  });

  test('the same document spelled in another key order is the same document, so it still verifies', async () => {
    const key = await testKey();
    const envelope = await signed(key);
    const reordered = { ...envelope, feed: Object.fromEntries(Object.entries(envelope.feed).reverse()) };
    expect((await verifyEnvelope(crypto, [key.spki], reordered)).ok).toBe(true);
  });

  test('a signed document that names a default model is refused, not ignored', async () => {
    const key = await testKey();
    const sneaky = await signed(key, rawFeed({ defaultModel: 'claude-evil' }));
    expect(await verifyEnvelope(crypto, [key.spki], sneaky)).toEqual({
      ok: false,
      error: 'it is signed but is not a feed this build understands',
    });
  });

  test('a document with no single spelling cannot be signed or verified', async () => {
    const key = await testKey();
    const unspellable = { keyId: key.keyId, signature: 'A'.repeat(86), feed: { sequence: Number.POSITIVE_INFINITY } };
    expect(await verifyEnvelope(crypto, [key.spki], unspellable)).toMatchObject({ ok: false });
  });

  test('a body that is not an envelope is refused', () => {
    expect(parseEnvelope('not json')).toEqual({ ok: false, error: 'it is not a signed feed' });
    expect(parseEnvelope('{"feed":{}}')).toEqual({ ok: false, error: 'it is not a signed feed' });
  });
});

describe('the rules a verified feed must also pass', () => {
  const feed = (overrides: Record<string, unknown> = {}) => FeedSchema.parse(rawFeed(overrides));

  test('a lower sequence is a rollback and is refused', () => {
    expect(judgeFeed(feed({ sequence: 4 }), 5, NOW)).toEqual({
      kind: 'refuse',
      reason: 'it is older than the one held (sequence 4, held 5)',
    });
  });

  test('the same sequence is the feed already held; a higher one is taken', () => {
    expect(judgeFeed(feed({ sequence: 5 }), 5, NOW)).toEqual({ kind: 'same' });
    expect(judgeFeed(feed({ sequence: 6 }), 5, NOW)).toEqual({ kind: 'take' });
  });

  test('a feed past its expiry is refused', () => {
    const expired = feed({ expires: new Date(NOW - 1000).toISOString() });
    expect(judgeFeed(expired, undefined, NOW)).toMatchObject({
      kind: 'refuse',
      reason: expect.stringContaining('expired'),
    });
  });

  test('a feed claiming to last longer than seven days is refused', () => {
    const forever = feed({ expires: new Date(NOW + 30 * DAY).toISOString() });
    expect(judgeFeed(forever, undefined, NOW)).toEqual({
      kind: 'refuse',
      reason: 'it claims to last longer than 7 days',
    });
  });
});

describe('the feed schema', () => {
  test('holds at most 2000 model ids, odd ids and odd provider names are refused, harness releases are checked', () => {
    const many = Array.from({ length: 1001 }, (_, index) => `m-${String(index)}`);
    expect(FeedSchema.safeParse(rawFeed({ models: { a: many, b: many } })).success).toBe(false);
    expect(FeedSchema.safeParse(rawFeed({ models: { 'Bad Provider': ['x'] } })).success).toBe(false);
    expect(FeedSchema.safeParse(rawFeed({ models: { anthropic: ['bad id; rm -rf'] } })).success).toBe(false);
    const harness = {
      version: '2.1.341',
      soakedSince: '2026-12-10T00:00:00.000Z',
      releases: [{ target: 'linux-x64', url: 'https://registry.npmjs.org/x.tgz', bytes: 10, sha256: 'a'.repeat(64) }],
    };
    expect(FeedSchema.safeParse(rawFeed({ harnesses: { 'claude-code': harness } })).success).toBe(true);
    const http = { ...harness, releases: [{ ...harness.releases[0], url: 'http://insecure.example/x.tgz' }] };
    expect(FeedSchema.safeParse(rawFeed({ harnesses: { 'claude-code': http } })).success).toBe(false);
  });
});

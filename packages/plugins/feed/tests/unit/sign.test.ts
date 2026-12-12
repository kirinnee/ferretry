import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { FeedSchema, SignedFeedSchema } from '../../contract/index.ts';
import { judgeFeed, verifyEnvelope } from '../../daemon/lib/verify.ts';
import { buildFeed, checkContent, readPublished, RENEW_WITHIN_MS, signFeed } from '../../scripts/sign.ts';
import { DAY, NOW } from './support.ts';

/** A key made for the test only: no real key is ever generated, read or written by a test. */
function testKey() {
  const pair = generateKeyPairSync('ed25519');
  const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
  return {
    pem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    spki: Buffer.from(spki).toString('base64url'),
    keyId: createHash('sha256').update(spki).digest('base64url'),
  };
}

const good = () => ({
  models: { anthropic: ['claude-fable-5-2', 'claude-opus-5-5'], openai: ['gpt-6.2-sol'] },
  harnesses: {},
});
const published = (over: Record<string, unknown> = {}) => {
  const feed = {
    sequence: 7,
    issuedAt: new Date(NOW - DAY).toISOString(),
    expires: new Date(NOW + 6 * DAY).toISOString(),
    ...good(),
    ...over,
  };
  const read = readPublished(JSON.stringify({ keyId: 'x', signature: 'y', feed }));
  if (!read.ok) throw new Error(read.error);
  return read.value;
};
const refused = (result: { ok: boolean; error?: string }, words: string) => {
  expect(result.ok).toBe(false);
  expect(result.error).toContain(words);
};

describe('the signer re-checks every rule', () => {
  test('a good feed passes and gets sequence+1 and an expiry of now + 7 days', () => {
    const built = buildFeed(good(), published(), NOW);
    expect(built.ok && built.value.feed.sequence).toBe(8);
    expect(built.ok && built.value.feed.expires).toBe(new Date(NOW + 7 * DAY).toISOString());
  });

  test.each([
    ['not a document', 'x', 'not a document'],
    ['a field a feed does not have', { ...good(), defaultModel: 'x' }, 'a field a feed does not'],
    ['harness releases', { ...good(), harnesses: { claude: {} } }, 'model lists only'],
    ['no model lists', { harnesses: {} }, 'no model lists'],
    ['a bad provider key', { models: { 'Bad Key': ['a'] } }, 'not a provider key'],
    ['an empty list', { models: { anthropic: [] } }, 'no list of model ids'],
    ['a bad model id', { models: { anthropic: ['has space'] } }, 'grammar refuses'],
    ['a model id over 128 characters', { models: { anthropic: ['a'.repeat(129)] } }, 'grammar refuses'],
    ['a non-string id', { models: { anthropic: [1] } }, 'grammar refuses'],
    ['a duplicate id', { models: { anthropic: ['a', 'a'] } }, 'twice'],
    ['no ids at all', { models: {} }, 'no model ids'],
  ])('refuses %s', (_name, unsigned, words) => {
    refused(checkContent(unsigned), words as string);
  });

  test('refuses more than 2,000 ids across providers', () => {
    const ids = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}-${String(i)}`);
    expect(checkContent({ models: { a: ids(1000, 'a'), b: ids(1000, 'b') } }).ok).toBe(true);
    refused(checkContent({ models: { a: ids(1000, 'a'), b: ids(1001, 'b') } }), 'at most 2000');
  });

  test('the sequence rises above the live one, and a live feed with no usable sequence refuses', () => {
    expect(readPublished('nope').ok).toBe(false);
    refused(
      readPublished(JSON.stringify({ feed: { sequence: 0, expires: new Date(NOW).toISOString() } })),
      'no usable sequence',
    );
    refused(
      readPublished(JSON.stringify({ feed: { sequence: 2 ** 40, expires: new Date(NOW).toISOString() } })),
      'no usable sequence',
    );
    refused(readPublished(JSON.stringify({ feed: { sequence: 3, expires: 'soon' } })), 'no usable expiry');
    const first = buildFeed(good(), undefined, NOW);
    expect(first.ok && first.value.feed.sequence).toBe(Math.floor(NOW / 1000));
  });

  test('deploys only when the lists changed, or the live feed is near its end', () => {
    expect(buildFeed(good(), published(), NOW)).toMatchObject({ ok: true, value: { deploy: false } });
    const more = { models: { ...good().models, openai: ['gpt-6.2-sol', 'gpt-6.1-sol'] }, harnesses: {} };
    expect(buildFeed(more, published(), NOW)).toMatchObject({
      ok: true,
      value: { deploy: true, why: 'the lists changed' },
    });
    const old = published({ expires: new Date(NOW + RENEW_WITHIN_MS - 1000).toISOString() });
    expect(buildFeed(good(), old, NOW)).toMatchObject({ ok: true, value: { deploy: true } });
    expect(buildFeed(good(), undefined, NOW)).toMatchObject({
      ok: true,
      value: { deploy: true, why: 'first publish' },
    });
  });
});

describe('signing', () => {
  test('what it signs the slice-1 verifier accepts, and the schema reads', async () => {
    const key = testKey();
    const built = buildFeed(good(), published(), NOW);
    if (!built.ok) throw new Error(built.error);
    const signed = signFeed(built.value.feed, key.pem, [key.spki, '']);
    if (!signed.ok) throw new Error(signed.error);
    expect(signed.value.keyId).toBe(key.keyId);
    // Through JSON, as a daemon reads it from the origin.
    const envelope = SignedFeedSchema.parse(JSON.parse(JSON.stringify(signed.value)));
    const verified = await verifyEnvelope(new WebCryptoCloneCrypto(), [key.spki], envelope);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(FeedSchema.safeParse(envelope.feed).success).toBe(true);
    expect(judgeFeed(verified.value, 7, NOW + 60_000)).toEqual({ kind: 'take' });
    expect(verified.value.models.openai).toEqual(['gpt-6.2-sol']);
  });

  test('a tampered envelope no longer verifies', async () => {
    const key = testKey();
    const built = buildFeed(good(), undefined, NOW);
    if (!built.ok) throw new Error(built.error);
    const signed = signFeed(built.value.feed, key.pem, []);
    if (!signed.ok) throw new Error(signed.error);
    const changed = { ...signed.value, feed: { ...signed.value.feed, models: { anthropic: ['evil-model'] } } };
    const verified = await verifyEnvelope(new WebCryptoCloneCrypto(), [key.spki], SignedFeedSchema.parse(changed));
    expect(verified).toMatchObject({ ok: false });
  });

  test('refuses a key that is not a PKCS#8 Ed25519 key, and a key the build does not trust', () => {
    const built = buildFeed(good(), undefined, NOW);
    if (!built.ok) throw new Error(built.error);
    refused(signFeed(built.value.feed, ''), 'no PKCS#8 signing key');
    refused(signFeed(built.value.feed, 'not a key'), 'no PKCS#8 signing key');
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs8',
      format: 'pem',
    }) as string;
    refused(signFeed(built.value.feed, rsa), 'not an Ed25519 key');
    const [mine, theirs] = [testKey(), testKey()];
    refused(signFeed(built.value.feed, mine.pem, [theirs.spki, '']), 'neither FEED_KEYS.current nor FEED_KEYS.next');
    expect(signFeed(built.value.feed, mine.pem, [theirs.spki, mine.spki]).ok).toBe(true);
    // Neither slot matches: refused in either order, with the remedy named.
    const [third] = [testKey()];
    refused(
      signFeed(built.value.feed, mine.pem, [theirs.spki, third.spki]),
      'neither FEED_KEYS.current nor FEED_KEYS.next',
    );
    refused(signFeed(built.value.feed, mine.pem, ['', theirs.spki]), 'neither FEED_KEYS.current nor FEED_KEYS.next');
    // The key in the `current` slot signs too.
    expect(signFeed(built.value.feed, mine.pem, [mine.spki, theirs.spki]).ok).toBe(true);
  });
});

describe('the command line, run by plain node (the sign job installs nothing)', () => {
  const feedDir = join(import.meta.dir, '../..');
  const stdSource = join(feedDir, '../../std/src/canonical-json.ts');

  /**
   * A private copy of the signer and its rules, at the same relative layout, whose `FEED_KEYS.current` is `current`: the
   * shipped CLI trusts only what is compiled into `contract/rules.ts`, so a test that signs with its own key must compile
   * that key into its OWN copy. The production script gets no switch, flag or variable; and the result does not depend on
   * what the real `rules.ts` holds (empty before the key pull request, the real key after it).
   */
  function cliCopy(root: string, current: string): string {
    const copyFeed = join(root, 'packages/plugins/feed');
    mkdirSync(join(copyFeed, 'scripts'), { recursive: true });
    mkdirSync(join(copyFeed, 'contract'), { recursive: true });
    mkdirSync(join(root, 'packages/std/src'), { recursive: true });
    copyFileSync(stdSource, join(root, 'packages/std/src/canonical-json.ts'));
    copyFileSync(join(feedDir, 'scripts/sign.ts'), join(copyFeed, 'scripts/sign.ts'));
    const rules = readFileSync(join(feedDir, 'contract/rules.ts'), 'utf8');
    const set = rules.replace(/^(\s*current:\s*)'[^']*',$/mu, `$1'${current}',`);
    if (set === rules && !rules.includes(`current: '${current}'`))
      throw new Error('rules.ts has no current slot to set');
    writeFileSync(join(copyFeed, 'contract/rules.ts'), set);
    return join(copyFeed, 'scripts/sign.ts');
  }

  const run = (script: string, args: string[], stdin: string) =>
    Bun.spawnSync(['node', '--experimental-strip-types', '--no-warnings', script, ...args], {
      stdin: new TextEncoder().encode(stdin),
    });

  test('writes feed.json and _headers and says deploy=true; with nothing changed it writes nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feed-sign-'));
    try {
      const key = testKey();
      const script = cliCopy(join(dir, 'copy'), key.spki);
      writeFileSync(join(dir, 'unsigned.json'), JSON.stringify(good()));
      const first = run(
        script,
        ['--unsigned', join(dir, 'unsigned.json'), '--out-dir', join(dir, 'a'), '--now', new Date(NOW).toISOString()],
        key.pem,
      );
      expect(first.stdout.toString()).toBe('deploy=true\n');
      expect(first.exitCode).toBe(0);
      const text = readFileSync(join(dir, 'a/feed.json'), 'utf8');
      expect(SignedFeedSchema.safeParse(JSON.parse(text)).success).toBe(true);
      expect(readFileSync(join(dir, 'a/_headers'), 'utf8')).toContain('Cache-Control');
      const again = run(
        script,
        [
          '--unsigned',
          join(dir, 'unsigned.json'),
          '--published',
          join(dir, 'a/feed.json'),
          '--out-dir',
          join(dir, 'b'),
          '--now',
          new Date(NOW + 3600_000).toISOString(),
        ],
        key.pem,
      );
      expect(again.stdout.toString()).toBe('deploy=false\n');
      expect(existsSync(join(dir, 'b/feed.json'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('refuses, exit 1 with the reason and nothing written, a stored key that is not the compiled one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feed-sign-'));
    try {
      const [stored, compiled] = [testKey(), testKey()];
      const script = cliCopy(join(dir, 'copy'), compiled.spki);
      writeFileSync(join(dir, 'unsigned.json'), JSON.stringify(good()));
      const result = run(script, ['--unsigned', join(dir, 'unsigned.json'), '--out-dir', join(dir, 'a')], stored.pem);
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe('');
      expect(result.stderr.toString()).toContain('neither FEED_KEYS.current nor FEED_KEYS.next');
      expect(result.stdout.toString() + result.stderr.toString()).not.toContain('PRIVATE');
      expect(existsSync(join(dir, 'a'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a bad feed exits 1 with a sentence, before the key is read, and never prints the key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feed-sign-'));
    try {
      const key = testKey();
      writeFileSync(join(dir, 'unsigned.json'), JSON.stringify({ models: { anthropic: ['bad id'] } }));
      const result = run(
        join(feedDir, 'scripts/sign.ts'),
        ['--unsigned', join(dir, 'unsigned.json'), '--out-dir', join(dir, 'a')],
        key.pem,
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain('grammar refuses');
      expect(result.stdout.toString() + result.stderr.toString()).not.toContain('PRIVATE');
      expect(existsSync(join(dir, 'a'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

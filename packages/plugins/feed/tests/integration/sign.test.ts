// The signer's command line, run by plain node (the sign job installs nothing). Real Node's own type stripping is what is
// under proof, so the cases live in the integration tier (they were tests/unit/sign.test.ts): a unit test starts no process.
// The signer's rules and the signature it makes, in process, stay in tests/unit/sign.test.ts.
import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignedFeedSchema } from '../../contract/index.ts';
import { NOW } from '../unit/support.ts';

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

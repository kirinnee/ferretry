import { describe, expect, it } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { EphemeralValues } from '../../../../../core/vault/daemon/lib/inputs/ephemeral-values.ts';
import { KeyedMatcher } from '../../../../../core/vault/daemon/lib/secrets/keyed-matcher.ts';
import { VaultRedaction } from '../../../../../core/vault/daemon/lib/secrets/read-scope.ts';
import { LiveReplyDrafts } from '../../../daemon/adapters/live-reply-drafts.ts';

/**
 * THE SECRET NEVER LEAVES IN A DRAFT, through the Vault's REAL redaction (no fake that only asserts what it was told): the
 * policy masks the whole draft and only then cuts the trailing characters that could start a value. The draft is sampled at
 * every length a 150 ms tick could land on; no 12-character run of a value may ever be in what is sent.
 */
const KEY = `sk-ant-api03-${'Zq8vR2mXk9LpT4wYb7NcHd3FjS6gAe1UoIx'.repeat(2)}`;
const TYPED = 'typed-secret-value-0123456789';
const F1 = 'f1' as FerretId;
const RUN = 12;

const subject = () => {
  const values = new EphemeralValues({ now: () => 1_000_000 });
  values.hold('s', TYPED, 'typed');
  const redaction = new VaultRedaction(
    { matcher: async () => await KeyedMatcher.build(new Map([['ANTHROPIC', KEY]])) },
    scrub => values.compose(scrub),
  );
  let now = 1_000_000;
  const drafts = new LiveReplyDrafts(redaction, () => now);
  /** What one tick sends for a draft: the daemon samples every 150 ms, so every tick reads afresh. */
  const sent = async (text: string): Promise<string | undefined> => {
    now += 150;
    return (await drafts.draft(F1, new AbortController().signal, async () => ({ id: 'r', text })))?.text;
  };
  return { sent };
};

const leaks = (text: string | undefined, value: string): string | undefined => {
  if (text === undefined) return undefined;
  for (let at = 0; at + RUN <= value.length; at += 1) {
    const run = value.slice(at, at + RUN);
    if (text.includes(run)) return run;
  }
  return undefined;
};

describe('LiveReplyDrafts through the real Vault redaction', () => {
  it('should not send the vault value of a draft that ends exactly on the whole value', async () => {
    // Arrange
    const { sent } = subject();

    // Act
    const text = await sent(`the key is ${KEY}`);

    // Assert — masked before it was cut: none of the key, and not the key minus its last 11 characters.
    expect(leaks(text, KEY)).toBeUndefined();
    expect(text).not.toContain(KEY.slice(0, 40));
  });

  it('should not send a typed value of a draft that ends exactly on the whole value', async () => {
    const { sent } = subject();
    const text = await sent(`I typed ${TYPED}`);
    expect(leaks(text, TYPED)).toBeUndefined();
  });

  it('should never send 12 characters of a vault value while the draft grows one character at a time', async () => {
    // Arrange
    const { sent } = subject();
    const draft = `the key is ${KEY} and then some more words`;

    // Act / Assert — every tick, from the first character on.
    for (let end = 1; end <= draft.length; end += 1) {
      const text = await sent(draft.slice(0, end));
      expect(leaks(text, KEY)).toBeUndefined();
    }
  });

  it('should never send 12 characters of a typed value while the draft grows one character at a time', async () => {
    // Arrange
    const { sent } = subject();
    const draft = `you typed ${TYPED}, thanks`;

    // Act / Assert
    for (let end = 1; end <= draft.length; end += 1) {
      const text = await sent(draft.slice(0, end));
      expect(leaks(text, TYPED)).toBeUndefined();
    }
  });

  it('should still send the words around a value once it is masked and the tail is clear', async () => {
    const { sent } = subject();
    const text = await sent(`the key is ${KEY} and then some more words after it`);
    expect(text).toContain('the key is [redacted:ANTHROPIC] and then some more');
  });
});

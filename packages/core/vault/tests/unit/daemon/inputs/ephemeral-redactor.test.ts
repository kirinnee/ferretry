import { describe, it } from 'bun:test';
import should from 'should';
import { EphemeralAwareRedactor } from '../../../../daemon/lib/inputs/ephemeral-redactor.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import { NO_REDACTION, SecretRedactor, type TextRedactor } from '../../../../daemon/lib/secrets/redaction.ts';

const values = new EphemeralValues({ now: () => 1 });
values.hold('s1', 'JUST-TYPED', 'A1');

const vault = new SecretRedactor({ values: async () => new Map([['VAULT', 'VAULT']]) });

describe('EphemeralAwareRedactor', () => {
  it('should apply the just-typed values and the vault to original text', async () => {
    const redactor = new EphemeralAwareRedactor(vault, values);

    should(await redactor.redact('JUST-TYPED and VAULT')).equal('[redacted:input A1] and [redacted:VAULT]');
  });

  it('should mask every string and key inside data, and leave other values alone', async () => {
    const redactor = new EphemeralAwareRedactor(NO_REDACTION, values);
    const out = await redactor.redactData({
      'JUST-TYPED': ['x JUST-TYPED', 3, null, true],
      nested: { v: 'JUST-TYPED' },
    });

    should(out).eql({
      '[redacted:input A1]': ['x [redacted:input A1]', 3, null, true],
      nested: { v: '[redacted:input A1]' },
    });
  });

  it('should mask inside a batch under one vault open, for text and for data', async () => {
    const redactor = new EphemeralAwareRedactor(vault, values);
    const [text, data] = await redactor.batch(scrub => [
      scrub.text('a JUST-TYPED b VAULT'),
      scrub.data({ k: 'JUST-TYPED' }),
    ]);

    should(text).equal('a [redacted:input A1] b [redacted:VAULT]');
    should(data).eql({ k: '[redacted:input A1]' });
  });

  it('I102 should mask a vault secret that overlaps a just-typed value as one run, whichever store is read first', async () => {
    const overlapping = new EphemeralValues({ now: () => 1 });
    overlapping.hold('s1', 'defgh', 'A1');
    const redactor = new EphemeralAwareRedactor(
      new SecretRedactor({ values: async () => new Map([['VAULT', 'abcdef']]) }),
      overlapping,
    );

    should(await redactor.redact('x abcdefgh y')).equal('x [redacted] y');
    should(await redactor.redactData({ abcdefgh: ['abcdefgh'] })).eql({ '[redacted]': ['[redacted]'] });
  });

  it('should cover the union of both stores by position', async () => {
    const redactor = new EphemeralAwareRedactor(vault, values);

    should(await redactor.batch(scrub => scrub.cover('VAULT JUST-TYPED'))).eql([
      { start: 0, end: 5 },
      { start: 6, end: 16 },
    ]);
  });

  it('should cover the union of both stores by position through the async cover too', async () => {
    const redactor = new EphemeralAwareRedactor(vault, values);

    should(await redactor.batch(scrub => scrub.coverAsync('VAULT JUST-TYPED'))).eql([
      { start: 0, end: 5 },
      { start: 6, end: 16 },
    ]);
  });

  it('I102 masks original cut prefixes that contain a whole typed value', async () => {
    const typed = new EphemeralValues({ now: () => 1 });
    typed.hold('s1', 'fixture-secret', '^A0');
    const redactor = new EphemeralAwareRedactor(
      new SecretRedactor({ values: async () => new Map([['TOKEN', 'prefix-fixture-secret-suffix']]) }),
      typed,
    );
    should(await redactor.batch(scrub => scrub.text('prefix-fixture-secret', true))).equal('[redacted]');
  });

  it('I102 retains typed and sealed labels for cut prefixes and does not mask replacement text', async () => {
    const typed = new EphemeralValues({ now: () => 1 });
    typed.hold('s1', 'fixture-secret', '^A0');
    typed.hold('s1', 'redacted', '^A1');
    typed.holdUntil('s1', 'copy-fixture-value', '[sealed:copy]', 10_000);
    const redactor = new EphemeralAwareRedactor(NO_REDACTION, typed);
    should(await redactor.batch(scrub => scrub.text('fixture-sec', true))).equal('[redacted:input ^A0]');
    should(await redactor.batch(scrub => scrub.text('copy-fixt', true))).equal('[sealed:copy]');
    should(await redactor.redact('fixture-secret')).equal('[redacted:input ^A0]');
  });

  it('should fail exactly as the vault does when it cannot be opened', async () => {
    const broken: TextRedactor = {
      redact: async () => Promise.reject(new Error('vault locked')),
      redactData: async () => Promise.reject(new Error('vault locked')),
      batch: async () => Promise.reject(new Error('vault locked')),
      scoped: async () => Promise.reject(new Error('vault locked')),
    };
    const redactor = new EphemeralAwareRedactor(broken, values);

    await should(redactor.redact('x')).be.rejectedWith('vault locked');
  });
});

describe('the digest of what a read masks', () => {
  const digest = async (held: EphemeralValues): Promise<string> =>
    await new EphemeralAwareRedactor(vault, held).batch(scrub => scrub.fingerprint());

  it('should move when a value is typed and again when it expires, so a verdict made before either is stale', async () => {
    // Arrange
    let now = 1;
    const held = new EphemeralValues({ now: () => now });
    const before = await digest(held);

    // Act
    held.hold('s1', 'JUST-TYPED-VALUE', 'A1', 5);
    const typed = await digest(held);
    now = 10_000;
    const expired = await digest(held);

    // Assert
    should(typed).not.equal(before);
    should(expired).equal(before);
  });
});

describe('a typed number the page re-spaces', () => {
  const card = '4111111111111111';
  const redactorHolding = (typed: string): EphemeralAwareRedactor => {
    const held = new EphemeralValues({ now: () => 1 });
    held.hold('s1', typed, 'A9');
    return new EphemeralAwareRedactor(NO_REDACTION, held);
  };
  const shownAs = ['4111 1111 1111 1111', '4111-1111-1111-1111', '4111.1111.1111.1111', '4111 1111 1111 1111'];

  it('should mask a held card number shown spaced, dashed or with no-break spaces, in text, data and cover', async () => {
    const redactor = redactorHolding(card);
    for (const shown of [...shownAs, '4111­1111​1111‌1111', '4111  1111 1111‑1111', '4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1']) {
      should(await redactor.redact(`card ${shown} ok`)).equal('card [redacted:input A9] ok');
      should(await redactor.redactData({ [shown]: [shown] })).eql({
        '[redacted:input A9]': ['[redacted:input A9]'],
      });
      should(await redactor.batch(scrub => scrub.cover(`card ${shown} ok`))).eql([{ start: 5, end: 5 + shown.length }]);
    }
    should(await redactor.batch(scrub => scrub.cover('card 4111 1111 1111 1111 ok'))).eql([{ start: 5, end: 24 }]);
  });

  it('should mask the number joined when the held value was typed with spaces or dashes', async () => {
    for (const typed of ['4111 1111 1111 1111', '4111-1111-1111-1111'])
      should(await redactorHolding(typed).redact(`card ${card} and 4111 1111 1111 1111`)).equal(
        'card [redacted:input A9] and [redacted:input A9]',
      );
  });

  it('should not mask a different number, letters between digits, or a short or mixed value', async () => {
    const redactor = redactorHolding(card);
    for (const other of ['4111 1111 1111 1112', '4111 1111 11a1 1111', '4111,1111,1111,1111'])
      should(await redactor.redact(other)).equal(other);
    should(await redactorHolding('1234567').redact('1234 567')).equal('1234 567');
    should(await redactorHolding('ab41111111').redact('ab4111 1111 / ab41111111')).equal(
      'ab4111 1111 / [redacted:input A9]',
    );
  });
});

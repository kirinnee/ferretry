import { describe, it } from 'bun:test';
import should from 'should';
import { bestCodeBoxes, codeBoxScore, isCodeBox } from '../../../contract/index.ts';

/** What counts as a one-time-code box, by what it is FOR (W0-7b, a follow-up to the re-find by purpose). */
const input = (more: Record<string, string>) => ({ tag: 'input', type: 'text', ...more });

describe('isCodeBox', () => {
  it('should be true for a box whose purpose is a one-time code', () => {
    should(isCodeBox(input({ autocomplete: 'one-time-code', name: 'x9' }))).equal(true);
  });

  it.each([
    ['name', 'otp'],
    ['id', 'verification_code'],
    ['label', 'Enter the code'],
    ['name', 'mfa'],
    ['name', 'securityCode'],
  ])('should be true for a %s that says %s', (key, word) => {
    should(isCodeBox(input({ [key]: word }))).equal(true);
  });

  it.each(['email', 'username', 'csrf_token', 'token', 'postal_code', 'zip-code', 'zipcode', 'promo_code', 'postcode'])(
    'should be false for %s, though it is named and so equals itself',
    name => {
      should(isCodeBox(input({ name }))).equal(false);
    },
  );

  it('should be false for a password field and for anything that is not an input', () => {
    should(isCodeBox({ tag: 'input', type: 'password', autocomplete: 'one-time-code', name: 'otp' })).equal(false);
    should(isCodeBox({ tag: 'textarea', name: 'otp' })).equal(false);
  });
});

describe('codeBoxScore and bestCodeBoxes', () => {
  const shown = input({ name: 'otp', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: '6' });

  it('should not take a separated postal, zip or promo code, or a CSRF token, for a code box', () => {
    for (const name of ['postal_code', 'zip-code', 'promo_code', 'csrf_token']) {
      should(codeBoxScore(shown, input({ name, inputmode: 'numeric', maxlength: '5' }))).equal(undefined);
    }
  });

  it('should still take a verification code written with a separator', () => {
    should(codeBoxScore(shown, input({ name: 'verification_code' }))?.[1]).equal(1);
    should(codeBoxScore(shown, input({ name: 'sms-code' }))?.[1]).equal(1);
  });

  it('should pick the one-time-code box over a postal-code box', () => {
    const otp = { field: input({ name: 'x9', autocomplete: 'one-time-code' }) };
    const postal = { field: input({ name: 'postal_code', inputmode: 'numeric', maxlength: '5' }) };
    should(bestCodeBoxes(shown, [postal, otp])).eql([otp]);
  });
});

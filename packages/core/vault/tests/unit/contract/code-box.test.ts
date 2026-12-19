import { describe, it } from 'bun:test';
import should from 'should';
import { bestCodeBoxes, codeBoxScore, isCodeBox, type PageFieldAttributes } from '../../../contract/code-box.ts';

const input = (rest: Omit<PageFieldAttributes, 'tag' | 'type'> = {}): PageFieldAttributes => ({
  tag: 'input',
  type: 'text',
  ...rest,
});

describe('isCodeBox: whether a field says it is for a code', () => {
  it('should say yes for a box whose purpose, label, name or id is a code', () => {
    should(isCodeBox(input({ autocomplete: 'one-time-code' }))).be.true();
    should(isCodeBox(input({ label: 'Verification code' }))).be.true();
    should(isCodeBox(input({ name: 'otp' }))).be.true();
    should(isCodeBox(input({ id: 'mfa-token' }))).be.true();
  });

  it('should say no for an ordinary labelled input, however it is named: sharing its own label is not being a code', () => {
    should(isCodeBox(input({ label: 'Your username', name: 'who', id: 'who' }))).be.false();
    should(isCodeBox(input({ label: 'Email', name: 'email', id: 'email', autocomplete: 'email' }))).be.false();
    should(isCodeBox(input({ label: 'Postcode', name: 'zip', id: 'zip' }))).be.false();
  });

  it('should say no for a password field or anything that is not an input', () => {
    should(isCodeBox({ ...input({ autocomplete: 'one-time-code' }), type: 'password' })).be.false();
    should(isCodeBox({ ...input({ label: 'Verification code' }), tag: 'textarea' })).be.false();
  });

  it('should agree with the scoring: a code box scores against a redrawn copy, an ordinary field is never picked', () => {
    const shown = input({ autocomplete: 'one-time-code', label: 'Verification code', maxlength: '6' });
    should(
      codeBoxScore(shown, input({ autocomplete: 'one-time-code', label: 'Verification code' })),
    ).not.be.undefined();
    const username = input({ label: 'Your username', name: 'who' });
    should(bestCodeBoxes(shown, [{ field: username }])).eql([]);
  });
});

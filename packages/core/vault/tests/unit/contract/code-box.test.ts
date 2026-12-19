import { describe, it } from 'bun:test';
import should from 'should';
import { bestCodeBoxes, codeBoxScore, isCodeBox, type PageFieldAttributes } from '../../../contract/code-box.ts';

const input = (rest: Omit<PageFieldAttributes, 'tag'> = {}): PageFieldAttributes => ({
  tag: 'input',
  type: 'text', // overridden by `rest.type`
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

  describe('a CANDIDATE must itself say it is for a code', () => {
    const shown = input({ autocomplete: 'one-time-code', id: ':r3:', name: 'value', label: 'Verification code' });

    it("should never take an ordinary field that only shares the shown box's id, name or label", () => {
      should(codeBoxScore(shown, input({ type: 'tel', id: ':r3:', label: 'Phone number' }))).equal(undefined);
      should(codeBoxScore(shown, input({ type: 'text', name: 'value', label: 'Email' }))).equal(undefined);
      should(codeBoxScore(shown, input({ type: 'text', label: 'Verification code' }))).not.equal(undefined);
    });

    it('should leave such a field out of the best boxes, so a lone one is not "found"', () => {
      const phone = { field: input({ type: 'tel', id: ':r3:', label: 'Phone number' }) };
      const email = { field: input({ name: 'value', label: 'Email' }) };
      should(bestCodeBoxes(shown, [phone, email])).eql([]);
    });

    it('should still use a shared name as extra weight between two boxes that both say code', () => {
      const same = { field: input({ name: 'value', label: 'Enter code' }) };
      const other = { field: input({ name: 'x', label: 'Enter code' }) };
      should(bestCodeBoxes(shown, [other, same])).eql([same]);
    });

    it('should never take a password box in any case of its type, as shown or as a candidate', () => {
      for (const type of ['password', 'PASSWORD', 'Password']) {
        should(isCodeBox(input({ type, autocomplete: 'one-time-code', name: 'otp' }))).equal(false);
        should(codeBoxScore(shown, input({ type, autocomplete: 'one-time-code', name: 'otp' }))).equal(undefined);
      }
    });
  });
});

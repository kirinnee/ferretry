/**
 * W4-1b: THE CHANGE-PASSWORD READER. Fixture pages are the attributes a page showed (never a value). A change form is read by the stated
 * PURPOSE of its boxes only; anything it cannot read as exactly that is `unknown`, and the machine then types nothing.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { BrowserStepInput } from '../../../contract/step.ts';
import { readChange } from '../../../daemon/challenges/change-reader.ts';
import { recogniseLogin } from '../../../daemon/challenges/recognise.ts';

const box = (selector: string, rest: Partial<BrowserStepInput> = {}): BrowserStepInput => ({
  selector,
  type: 'password',
  ...rest,
});
const CURRENT = box('#old', { autocomplete: 'current-password' });
const NEXT = box('#new', { autocomplete: 'new-password' });
const AGAIN = box('#again', { autocomplete: 'new-password' });
const read = (inputs: BrowserStepInput[], verify = false) => readChange({ inputs, verify });

describe('a change form', () => {
  it('should read current, new and confirm by their stated purpose', () => {
    should(read([CURRENT, NEXT, AGAIN])).eql({ kind: 'form', current: '#old', next: '#new', confirm: '#again' });
  });

  it('should read a form that does not ask for the current password', () => {
    should(read([NEXT, AGAIN])).eql({ kind: 'form', next: '#new', confirm: '#again' });
    should(read([NEXT])).eql({ kind: 'form', next: '#new' });
  });

  it("should carry the site's own limits on the new box", () => {
    const form = read([CURRENT, { ...NEXT, minlength: '12', maxlength: '20' }]);
    should(form).eql({ kind: 'form', current: '#old', next: '#new', limits: { minLength: 12, maxLength: 20 } });
  });

  it("should carry a refusal when the new box's rules could not be read", () => {
    should(read([NEXT, box('#x', { autocomplete: 'new-password', rulesUnreadable: true })])).have.property(
      'kind',
      'form',
    );
    const refused = read([{ ...NEXT, rulesUnreadable: true }]);
    should(refused.kind === 'form' && refused.limits).eql({ unreadable: true });
  });

  it('should ignore a username the page repeats, a tick box and a hidden value', () => {
    const inputs = [
      box('#user', { type: 'text', autocomplete: 'username' }),
      box('#mail', { type: 'email', autocomplete: 'email' }),
      box('#remember', { type: 'checkbox' }),
      box('#csrf', { type: 'hidden' }),
      CURRENT,
      NEXT,
    ];
    should(read(inputs)).eql({ kind: 'form', current: '#old', next: '#new' });
  });
});

describe('a page that is not a change form', () => {
  it('should stop at a box with no stated purpose, however it is labelled', () => {
    should(read([box('#mystery', { label: 'New password' }), NEXT])).eql({ kind: 'unknown', why: 'unclear-box' });
    should(read([box('#t', { type: 'text', label: 'Password' }), NEXT])).eql({ kind: 'unknown', why: 'unclear-box' });
  });

  it('should stop at a second current box or a third new one', () => {
    should(read([CURRENT, box('#old2', { autocomplete: 'current-password' }), NEXT])).eql({
      kind: 'unknown',
      why: 'unclear-box',
    });
    should(read([NEXT, AGAIN, box('#third', { autocomplete: 'new-password' })])).eql({
      kind: 'unknown',
      why: 'unclear-box',
    });
  });

  it('should find no form on a sign-in page or a blank one', () => {
    should(read([CURRENT])).eql({ kind: 'unknown', why: 'no-form' });
    should(read([])).eql({ kind: 'unknown', why: 'no-form' });
  });

  it("should stop at a page that asks for a person's step, even with a form on it", () => {
    should(read([CURRENT, NEXT], true)).eql({ kind: 'unknown', why: 'verify' });
  });
});

describe('what the page answered (recogniseLogin)', () => {
  const answer = (inputs: unknown[]) =>
    recogniseLogin({
      url: 'https://example.com/settings/password',
      host: 'example.com',
      inputs,
      fields: [],
      buttons: [],
      text: '',
    });

  it('should carry the change form on the facts when the page is one', () => {
    const facts = answer([CURRENT, NEXT, AGAIN]);
    should(facts?.change).eql({ kind: 'form', current: '#old', next: '#new', confirm: '#again' });
  });

  it("should carry nothing on any other page, so an ordinary page's facts are what they were", () => {
    should(answer([box('#p', { autocomplete: 'current-password' })])?.change).be.undefined();
    should(answer([])?.change).be.undefined();
    should(
      recogniseLogin({ url: 'https://example.com/x', host: 'example.com', unreadable: true })?.change,
    ).be.undefined();
  });
});

it('carries only bounded account-name evidence indices from the browser read', () => {
  should(
    recogniseLogin({ url: 'https://example.com/home', host: 'example.com', accounts: [0, -1, 'name', 1.5], text: '' })
      ?.accounts,
  ).eql([0]);
});

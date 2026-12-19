/**
 * W1-16: THE STEP READER. Fixture pages are the attributes a page showed (never a value): a split username page and password
 * page, a combined form, a code box, an account picker, a consent screen, a step it cannot read, and the same step redrawn.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { BrowserStepEvidence, BrowserStepInput } from '../../../contract/step.ts';
import { loginEvidenceSource, recogniseLogin } from '../../../daemon/challenges/recognise.ts';
import { normalisedAsk, readStep } from '../../../daemon/challenges/step-reader.ts';

const box = (selector: string, rest: Partial<BrowserStepInput> = {}): BrowserStepInput => ({
  selector,
  type: 'text',
  ...rest,
});
const page = (overrides: Partial<BrowserStepEvidence> = {}): BrowserStepEvidence => ({
  inputs: [],
  buttons: [],
  chooser: false,
  verify: false,
  ...overrides,
});

const EMAIL = box('#a', { type: 'email', autocomplete: 'username', label: 'Email' });
const PASSWORD = box('#b', { type: 'password', autocomplete: 'current-password', label: 'Password' });
const CODE = box('#c', {
  autocomplete: 'one-time-code',
  label: 'Enter the code',
  inputmode: 'numeric',
  maxlength: '6',
});

describe('readStep: one box at a time', () => {
  it('should read a username page and a password page apart', () => {
    should(readStep(page({ inputs: [EMAIL] }))).deepEqual({
      kind: 'username',
      fields: [{ selector: '#a', role: 'username' }],
    });
    should(readStep(page({ inputs: [PASSWORD] }))).deepEqual({
      kind: 'password',
      fields: [{ selector: '#b', role: 'password' }],
    });
  });

  it('should read a username and a password on one page as one combined step', () => {
    should(readStep(page({ inputs: [EMAIL, PASSWORD] })).kind).equal('login');
  });

  it('should know a box by its words when the page gives it no purpose', () => {
    // Arrange
    const userByLabel = box('#u', { label: 'Email or phone number' });
    const codeByLabel = box('#v', { label: 'Verification code', name: 'otp' });
    // Act + Assert
    should(readStep(page({ inputs: [userByLabel] })).kind).equal('username');
    should(readStep(page({ inputs: [codeByLabel] })).kind).equal('code');
  });

  it('should read a code box by its purpose before its words', () => {
    // A box that says "email" in its label but is the one-time-code purpose is a code box.
    should(
      readStep(page({ inputs: [box('#c', { autocomplete: 'one-time-code', label: 'Email us the code' })] })).kind,
    ).equal('code');
    should(readStep(page({ inputs: [CODE] })).kind).equal('code');
  });

  it('should ignore a remember-me tick and a hidden box', () => {
    should(
      readStep(
        page({ inputs: [EMAIL, box('#r', { type: 'checkbox', label: 'Remember me' }), box('#h', { type: 'hidden' })] }),
      ).kind,
    ).equal('username');
  });

  it('should accept a code split over single-digit boxes, and nothing else split', () => {
    // Arrange
    const digit = (id: string) => box(id, { autocomplete: 'one-time-code', maxlength: '1' });
    // Act + Assert
    should(readStep(page({ inputs: [digit('#1'), digit('#2'), digit('#3')] })).kind).equal('code');
    const wide = (id: string) => box(id, { autocomplete: 'one-time-code', maxlength: '6' });
    should(readStep(page({ inputs: [wide('#1'), wide('#2')] }))).deepEqual({ kind: 'unknown', why: 'unclear-box' });
  });
});

describe('readStep: pickers and consent', () => {
  const entry = (selector: string, mentions?: readonly number[]) => ({
    selector,
    auth: true,
    ...(mentions === undefined ? {} : { mentions }),
  });

  it('should choose the entry for the cleared account, when exactly one entry is it', () => {
    should(readStep(page({ chooser: true, buttons: [entry('#x', [0]), entry('#y'), entry('#z')] }))).deepEqual({
      kind: 'picker',
      choose: '#x',
    });
  });

  it('should choose nothing when the cleared account is not offered, or two entries are it', () => {
    should(readStep(page({ chooser: true, buttons: [entry('#y'), entry('#z')] }))).deepEqual({ kind: 'picker' });
    should(readStep(page({ chooser: true, buttons: [entry('#x', [0]), entry('#y', [0])] }))).deepEqual({
      kind: 'picker',
    });
  });

  it('should read a consent screen by what it asks, normalised and once each', () => {
    should(readStep(page({ consent: ['Read your  EMAIL', 'read your email', 'See your profile'] }))).deepEqual({
      kind: 'consent',
      asks: ['read your email', 'see your profile'],
    });
    should(normalisedAsk('  A  B ')).equal('a b');
  });

  it('should not read a consent screen whose asks it could not list, or one that also asks for a password', () => {
    should(readStep(page({ consent: [] }))).deepEqual({ kind: 'unknown', why: 'consent-unread' });
    should(readStep(page({ consent: ['read your email'], inputs: [PASSWORD] }))).deepEqual({
      kind: 'unknown',
      why: 'mixed',
    });
  });
});

describe('readStep: unknown stops, never a guess', () => {
  it('should stop at a page that asks for a person', () => {
    should(readStep(page({ inputs: [EMAIL], verify: true }))).deepEqual({ kind: 'unknown', why: 'verify' });
  });

  it('should stop at a sign-up page', () => {
    should(
      readStep(page({ inputs: [EMAIL, box('#n', { type: 'password', autocomplete: 'new-password' })] })),
    ).deepEqual({
      kind: 'unknown',
      why: 'signup',
    });
    should(readStep(page({ inputs: [PASSWORD, box('#p2', { type: 'password' })] }))).deepEqual({
      kind: 'unknown',
      why: 'signup',
    });
  });

  it('should stop at a box it cannot tell, or one that reads as two things', () => {
    should(readStep(page({ inputs: [box('#q', { label: 'Favourite colour' })] }))).deepEqual({
      kind: 'unknown',
      why: 'unclear-box',
    });
    should(readStep(page({ inputs: [box('#q', { label: 'Email code' })] }))).deepEqual({
      kind: 'unknown',
      why: 'unclear-box',
    });
  });

  it('should stop at a page with a code box next to a password box, and at a page with nothing to read', () => {
    should(readStep(page({ inputs: [PASSWORD, CODE] }))).deepEqual({ kind: 'unknown', why: 'mixed' });
    should(readStep(page())).deepEqual({ kind: 'unknown', why: 'no-step' });
    should(readStep(page({ chooser: true, buttons: [{ selector: '#z' }] }))).deepEqual({
      kind: 'unknown',
      why: 'no-step',
    });
  });
});

describe('readStep: a redraw mid-step', () => {
  it('should read the same step when the page redraws the box with other attributes', () => {
    // Arrange: the same code box, redrawn with a new id, name and selector (the purpose is the same).
    const before = readStep(page({ inputs: [CODE] }));
    const after = readStep(
      page({ inputs: [box('#redrawn-7', { autocomplete: 'one-time-code', name: 'x9', maxlength: '6' })] }),
    );
    // Assert: the same kind, the box found again at its new place
    should(after.kind).equal(before.kind);
    should(after).deepEqual({ kind: 'code', fields: [{ selector: '#redrawn-7', role: 'code' }] });
  });

  it('should read the page it is on now, not the step before it', () => {
    should(readStep(page({ inputs: [EMAIL] })).kind).equal('username');
    should(readStep(page({ inputs: [PASSWORD] })).kind).equal('password');
  });
});

describe('what the page answered (recogniseLogin)', () => {
  const read = (more: Record<string, unknown>) =>
    recogniseLogin({
      host: 'idp.example',
      url: 'https://idp.example/signin',
      fields: [],
      buttons: [],
      text: '',
      ...more,
    });

  it('should attach the step read from the boxes the page showed', () => {
    should(read({ inputs: [{ selector: '#a', type: 'email', autocomplete: 'username' }] })?.step).deepEqual({
      kind: 'username',
      fields: [{ selector: '#a', role: 'username' }],
    });
  });

  it('should read a page that answered no boxes as no step, and drop what is not a box', () => {
    should(read({})?.step).deepEqual({ kind: 'unknown', why: 'no-step' });
    should(read({ inputs: [{ type: 'email' }, 'nonsense', null] })?.step).deepEqual({
      kind: 'unknown',
      why: 'no-step',
    });
  });

  it('should take the consent lines the page listed, bounded to strings', () => {
    should(read({ consent: ['Read your email', 4, null] })?.step).deepEqual({
      kind: 'consent',
      asks: ['read your email'],
    });
  });

  it('should have the page read the boxes and consent lines it is asked for, never a value', () => {
    const source = loginEvidenceSource([]);
    should(source).containEql('inputs');
    should(source).containEql('consent');
    should(source).not.containEql('input.value');
  });
});

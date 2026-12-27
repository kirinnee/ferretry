/**
 * W1-16: THE STEP READER. Fixture pages are the attributes a page showed (never a value): a split username page and password
 * page, a combined form, a code box, an account picker, a consent screen, a step it cannot read, and the same step redrawn.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { BrowserStepEvidence, BrowserStepInput } from '../../../contract/step.ts';
import {
  loginEvidenceSource,
  PASSWORD_RULES_MAX,
  recogniseLogin,
  unreadableFacts,
} from '../../../daemon/challenges/recognise.ts';
import { normalisedAsk, readStep } from '../../../daemon/challenges/step-reader.ts';

/** What Accounts' `consentExceeds` does: the lines a screen shows that were not recorded. */
const consentExceeds = (recorded: readonly string[], asks: readonly string[]): string[] =>
  asks.filter(line => !recorded.includes(line));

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

  it('should keep the password box’s tightest bounds and named allowed classes, including a five-digit minimum', () => {
    const limits = (input: Partial<BrowserStepInput>) => {
      const step = readStep(page({ inputs: [EMAIL, { ...PASSWORD, ...input }] }));
      return step.kind === 'login' ? step.limits : undefined;
    };
    should(
      limits({
        minlength: '8',
        maxlength: '16',
        rules: { minLength: 10, maxLength: 12, classes: ['upper', 'lower', 'digit'] },
      }),
    ).eql({ minLength: 10, maxLength: 12, classes: ['upper', 'lower', 'digit'] });
    should(limits({ minlength: '10000' })).eql({ minLength: 10000 });
    should(limits({ maxlength: '0' })).eql({ maxLength: 0 });
    should(limits({ minlength: 'bad', rules: { classes: [] } })).eql({ classes: [] });
    // A rule the page could not read refuses outright: no other bound survives beside it, so nothing falls back.
    should(limits({ minlength: '8', maxlength: '16', rulesUnreadable: true })).eql({ unreadable: true });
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

  it('should read a code box drawn as a password box as unclear, never as the password box', () => {
    // Arrange: masked code boxes some banks and payment sites draw as type=password.
    const masked = [
      box('#p1', { type: 'password', autocomplete: 'one-time-code', name: 'otp' }),
      box('#p2', { type: 'password', label: 'Security code', name: 'security_code_x' }),
      box('#p3', { type: 'password', name: 'verification_code' }),
      box('#p4', { type: 'password', autocomplete: 'current-password', id: 'otp' }),
    ];
    // Act + Assert
    for (const each of masked)
      should(readStep(page({ inputs: [each] }))).deepEqual({ kind: 'unknown', why: 'unclear-box' });
    should(readStep(page({ inputs: [EMAIL, masked[0] as BrowserStepInput] }))).deepEqual({
      kind: 'unknown',
      why: 'unclear-box',
    });
    // A plain password box is still the password box.
    should(readStep(page({ inputs: [box('#pw', { type: 'password', name: 'password' })] })).kind).equal('password');
  });

  it('should read a masked PIN, token or numeric box as unclear, and leave look-alike words as the password', () => {
    // Arrange: the round-2 table.
    const other = [
      box('#n1', { type: 'password', label: 'PIN' }),
      box('#n2', { type: 'password', label: 'Enter your PIN' }),
      box('#n3', { type: 'password', name: 'pin' }),
      box('#n4', { type: 'password', name: 'pin_code' }),
      box('#n5', { type: 'password', label: 'Security token' }),
      box('#n6', { type: 'password', name: 'token' }),
      box('#n7', { type: 'password', id: 'sec-token' }),
      box('#n8', { type: 'password', label: 'Enter it', inputmode: 'numeric', maxlength: '6' }),
      box('#n9', { type: 'password', label: 'Amount', inputmode: 'decimal' }),
      box('#n10', { type: 'password', autocomplete: 'current-password', name: 'tan' }),
    ];
    const password = [
      box('#w1', { type: 'password', label: 'Password' }),
      box('#w2', { type: 'password', name: 'spinner' }),
      box('#w3', { type: 'password', label: 'Pinterest password' }),
    ];
    // Act + Assert
    for (const each of other)
      should(readStep(page({ inputs: [each] }))).deepEqual({ kind: 'unknown', why: 'unclear-box' });
    for (const each of password) should(readStep(page({ inputs: [each] })).kind).equal('password');
  });

  it('should skip a search box, by type, role or word, and never read it as the username', () => {
    // Arrange
    const searches = [
      box('#s1', { type: 'search', label: 'Search accounts' }),
      box('#s2', { role: 'searchbox', label: 'Find' }),
      box('#s3', { label: 'Search accounts' }),
      box('#s4', { name: 'q', label: 'Search' }),
    ];
    // Act + Assert
    for (const each of searches) {
      should(readStep(page({ inputs: [each, PASSWORD] })).kind).equal('password');
      should(readStep(page({ inputs: [each] }))).deepEqual({ kind: 'unknown', why: 'no-step' });
    }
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

describe('readStep: a consent list that was cut short is never compared (W1-16 round 1)', () => {
  const lines = (count: number): string[] => Array.from({ length: count }, (_, at) => `read scope number ${at}`);
  const read = (more: Record<string, unknown>) =>
    recogniseLogin({
      host: 'idp.example',
      url: 'https://idp.example/oauth/authorize',
      fields: [],
      buttons: [],
      text: '',
      ...more,
    })?.step;

  it('should stop at a screen of 21 lines, whose last one is new', () => {
    should(readStep(page({ consent: lines(21) }))).deepEqual({ kind: 'unknown', why: 'consent-unread' });
    should(read({ consent: lines(21) })).deepEqual({ kind: 'unknown', why: 'consent-unread' });
  });

  it('should stop when the page itself says it cut the list', () => {
    should(readStep(page({ consent: lines(3), consentCut: true }))).deepEqual({
      kind: 'unknown',
      why: 'consent-unread',
    });
    should(read({ consent: lines(3), consentCut: true })).deepEqual({ kind: 'unknown', why: 'consent-unread' });
  });

  it('should still read 20 lines, and stop at a line over 2000 characters', () => {
    should(readStep(page({ consent: lines(20) }))).have.property('kind', 'consent');
    should(read({ consent: ['read your email', 'x'.repeat(2001)] })).deepEqual({
      kind: 'unknown',
      why: 'consent-unread',
    });
  });

  it('should tell two paragraphs apart that differ only after character 120', () => {
    const head = 'the app will be able to: read your profile, read your email, read your contacts and ';
    const before = ''.concat(
      head,
      'read your calendar',
      ' '.repeat(2),
      'to keep your day in sync with everything you plan.',
    );
    const after = ''.concat(
      head,
      'delete your repositories',
      ' '.repeat(2),
      'to keep your day in sync with everything you plan.',
    );
    should(head.length).be.above(80);
    const [one, two] = [normalisedAsk(before), normalisedAsk(after)];
    should(one.length).be.belowOrEqual(120);
    should(two.length).be.belowOrEqual(120);
    should(one).not.equal(two);
    should(consentExceeds([one], [two])).deepEqual([two]);
  });

  it('should keep a long line the same on a re-show of the recorded screen', () => {
    const long = 'an application is asking to '.concat('read your files '.repeat(20));
    const recorded = readStep(page({ consent: [long, 'read your email'], allow: '#allow' }));
    const again = readStep(page({ consent: ['  ' + long.toUpperCase(), 'Read your  email'], allow: '#allow' }));
    should(recorded).have.property('kind', 'consent');
    should(again).deepEqual(recorded);
    const linesOf = (reading: ReturnType<typeof readStep>): string[] =>
      reading.kind === 'consent' ? [...reading.asks] : [];
    should(linesOf(recorded)).have.length(2);
    should(consentExceeds(linesOf(recorded), linesOf(again))).deepEqual([]);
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

  it('should not take a phone box for the username (W1-16 review)', () => {
    should(readStep(page({ inputs: [box('#t', { type: 'tel', label: 'Phone number' })] }))).deepEqual({
      kind: 'unknown',
      why: 'unclear-box',
    });
    should(readStep(page({ inputs: [box('#t', { autocomplete: 'tel', label: 'Phone' })] }))).deepEqual({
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
  it("should keep the saved-account reading as it was, and give a sign-in run the boxes' own reading when passkey words sit beside them", () => {
    const read = {
      url: 'https://example.com/login',
      host: 'example.com',
      inputs: [PASSWORD],
      text: 'Sign in with a passkey',
    };
    const facts = recogniseLogin(read);
    should(facts?.step).eql({ kind: 'unknown', why: 'verify' });
    should(facts?.boxesStep).eql({ kind: 'password', fields: [{ selector: PASSWORD.selector, role: 'password' }] });
    should(recogniseLogin({ ...read, text: 'Enter your password' })?.boxesStep).equal(undefined);
  });

  it('should carry the page’s bounded rules summary, and never the attribute text', () => {
    const facts = recogniseLogin({
      url: 'https://example.com/login',
      host: 'example.com',
      inputs: [
        {
          ...PASSWORD,
          passwordrules: 'minlength: 10000',
          rules: { minLength: 10000, maxLength: 12, classes: ['digit', 'bogus'], extra: 'x'.repeat(5000) },
        },
      ],
    });
    should(facts?.step).eql({
      kind: 'password',
      fields: [{ selector: PASSWORD.selector, role: 'password' }],
      limits: { minLength: 10000, maxLength: 12, classes: ['digit'] },
    });
  });

  it('should read a field whose rules the page could not read as a refusal', () => {
    const facts = recogniseLogin({
      url: 'https://example.com/login',
      host: 'example.com',
      inputs: [{ ...PASSWORD, minlength: '8', rulesUnreadable: true }],
    });
    should(facts?.step).eql({
      kind: 'password',
      fields: [{ selector: PASSWORD.selector, role: 'password' }],
      limits: { unreadable: true },
    });
  });

  it('should read a reply the page marked unreadable as a refusal at that address', () => {
    const facts = recogniseLogin({ url: 'https://example.com/login', host: 'example.com', unreadable: true });
    should(facts?.step).eql({ kind: 'password', fields: [], limits: { unreadable: true } });
    should(facts?.login).be.false();
    should(unreadableFacts('https://example.com/', 'Example.com').step).eql(facts?.step);
  });

  describe('what the page script normalises in the page', () => {
    // Runs the page's own source against one stand-in box: the summary is the only thing that leaves the page.
    const run = (attributes: Record<string, string>): Record<string, unknown> => {
      const box = {
        nodeType: 1,
        tagName: 'INPUT',
        name: '',
        id: '',
        placeholder: '',
        labels: [],
        form: null,
        parentElement: null,
        previousElementSibling: null,
        getBoundingClientRect: () => ({ width: 10, height: 10 }),
        getAttribute: (name: string) => attributes[name] ?? null,
      };
      const doc = {
        documentElement: {},
        body: { innerText: '' },
        querySelectorAll: (query: string) => (query === 'input' ? [box] : []),
        getElementById: () => null,
      };
      const page = new Function('document', 'location', 'getComputedStyle', `return (${loginEvidenceSource([])})()`);
      return page(doc, { host: 'example.com', href: 'https://example.com/login' }, () => ({
        visibility: 'visible',
        display: 'block',
      })) as Record<string, unknown>;
    };
    const first = (reply: Record<string, unknown>) => (reply.inputs as Record<string, unknown>[])[0] ?? {};

    it('should summarise a complete rule, clauses after any text bound included', () => {
      const reply = run({
        type: 'password',
        passwordrules: `${'required: digit; '.repeat(12)}minlength: 10000; maxlength: 12; allowed: digit`,
      });
      should(first(reply).rules).eql({ minLength: 10000, maxLength: 12, classes: ['digit'] });
      should(first(reply)).not.have.property('passwordrules');
      should(first(reply)).not.have.property('rulesUnreadable');
    });

    it('should keep the tightest bound and the named classes, and ignore what is not a rule', () => {
      should(
        first(
          run({
            type: 'password',
            passwordrules: 'minlength: 8; minlength: 10; maxlength: 20; maxlength: 12; allowed: ascii-printable',
          }),
        ).rules,
      ).eql({
        minLength: 10,
        maxLength: 12,
        classes: ['upper', 'lower', 'digit', 'special'],
      });
      should(first(run({ type: 'password', passwordrules: 'nonsense; allowed: [abc]' })).rules).eql({ classes: [] });
      should(first(run({ type: 'password', passwordrules: 'nonsense' }))).not.have.property('rules');
      should(first(run({ type: 'password' }))).not.have.property('rules');
    });

    it('should call a rule over the bound unreadable and never send its text', () => {
      const long = `minlength: 1; ${' '.repeat(PASSWORD_RULES_MAX)}maxlength: 12`;
      const reply = run({ type: 'password', passwordrules: long });
      should(first(reply).rulesUnreadable).be.true();
      should(first(reply)).not.have.property('rules');
      should(JSON.stringify(reply)).not.containEql('minlength: 1;');
      // One character under the bound is still read whole, and its late clause is honoured.
      const edge = `${' '.repeat(PASSWORD_RULES_MAX - 14)}maxlength: 12`;
      should(first(run({ type: 'password', passwordrules: edge })).rules).eql({ maxLength: 12 });
    });
  });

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

  it('should carry the one allow button the page named, and none when it named none', () => {
    should(read({ consent: ['Read your email'], allow: '#allow' })?.step).deepEqual({
      kind: 'consent',
      asks: ['read your email'],
      allow: '#allow',
    });
    should(readStep(page({ consent: ['Read your email'] }))).deepEqual({ kind: 'consent', asks: ['read your email'] });
  });

  it('should have the page read the scopes stated in paragraphs beside the list, and one allow button', () => {
    const source = loginEvidenceSource([]);
    should(source).containEql('main p, form p, [role=dialog] p');
    should(source).containEql('allowing.length === 1');
  });

  it('should have the page read the boxes and consent lines it is asked for, never a value', () => {
    const source = loginEvidenceSource([]);
    should(source).containEql('inputs');
    should(source).containEql('consent');
    should(source).not.containEql('input.value');
    // A consent screen is OAuth-shaped: an authorize address, or a form or dialog that owns the allow button.
    should(source).containEql('oauthUrl');
    should(source).containEql("closest('form, [role=dialog]')");
  });
});

describe('readStep: a code split over small boxes', () => {
  /** Six one-digit boxes as most sites draw them: only the first is marked as the code, the rest say "Digit n". */
  const digits = (count: number, each: (at: number) => Partial<BrowserStepInput> = () => ({})): BrowserStepInput[] =>
    Array.from({ length: count }, (_, at) =>
      box(`#d${String(at + 1)}`, {
        label: `Digit ${String(at + 1)}`,
        inputmode: 'numeric',
        maxlength: '1',
        ...(at === 0 ? { autocomplete: 'one-time-code' } : {}),
        ...each(at),
      }),
    );
  const all = (count: number) => ({
    kind: 'code',
    fields: Array.from({ length: count }, (_, at) => ({ selector: `#d${String(at + 1)}`, role: 'code' })),
  });

  it('should read six small boxes, only the first marked as a code, as ONE code step in their order', () => {
    should(readStep(page({ inputs: digits(6) }))).deepEqual(all(6));
  });

  it('should read the same boxes as type tel, or by a digit pattern, instead of a numeric keyboard', () => {
    should(readStep(page({ inputs: digits(6, () => ({ inputmode: '', type: 'tel' })) }))).deepEqual(all(6));
    should(readStep(page({ inputs: digits(6, () => ({ inputmode: '', digits: true })) }))).deepEqual(all(6));
  });

  it('should read boxes that mark no code themselves when the heading of the page says code', () => {
    const plain = digits(6, at => (at === 0 ? { autocomplete: '' } : {}));
    should(readStep(page({ inputs: plain })).kind).equal('unknown');
    should(readStep(page({ inputs: plain, codeHeading: true }))).deepEqual(all(6));
  });

  it('should let the first box take a paste, and nothing else take more than one character', () => {
    should(readStep(page({ inputs: digits(6, at => (at === 0 ? { maxlength: '6' } : {})) }))).deepEqual(all(6));
    should(readStep(page({ inputs: digits(6, at => (at === 3 ? { maxlength: '2' } : {})) })).kind).equal('unknown');
  });

  it('should stay unclear for six boxes without any word of a code, masked digits, a seventh ordinary box, or a wrong count', () => {
    const nothing = digits(6, at => (at === 0 ? { autocomplete: '' } : {}));
    should(readStep(page({ inputs: nothing }))).deepEqual({ kind: 'unknown', why: 'unclear-box' });
    should(readStep(page({ inputs: digits(6, () => ({ type: 'password' })) })).kind).equal('unknown');
    should(readStep(page({ inputs: [...digits(6), box('#extra', { label: 'Nickname' })] })).kind).equal('unknown');
    should(readStep(page({ inputs: digits(3) })).kind).equal('unknown');
    should(readStep(page({ inputs: digits(9) })).kind).equal('unknown');
  });

  it('should not take boxes that are not all numeric, and not a consent screen', () => {
    should(readStep(page({ inputs: digits(6, at => (at === 2 ? { inputmode: '' } : {})) })).kind).equal('unknown');
    should(readStep(page({ inputs: digits(6), consent: ['Read your files'] })).kind).not.equal('code');
  });

  it('should carry the digit pattern and the code heading from the page, and no word of either', () => {
    const facts = recogniseLogin({
      host: 'login.example.com',
      url: 'https://login.example.com/code',
      fields: [],
      buttons: [],
      codeHeading: true,
      inputs: Array.from({ length: 6 }, (_, at) => ({
        selector: `#d${String(at + 1)}`,
        type: 'text',
        label: `Digit ${String(at + 1)}`,
        maxlength: '1',
        digits: true,
      })),
      text: 'Enter the code',
    });
    should(facts?.step).deepEqual(all(6));
    should(JSON.stringify(facts)).not.containEql('Enter the code');
  });

  it('should write the page read so that it flags a digit pattern and a code heading, and sends no pattern text', () => {
    const source = loginEvidenceSource([]);
    should(source).containEql('digits:');
    should(source).containEql('codeHeading');
    should(source).not.containEql("pattern: input.getAttribute('pattern')");
  });
});

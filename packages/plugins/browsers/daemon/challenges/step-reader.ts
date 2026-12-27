import { createHash } from 'node:crypto';
import { isCodeBox, saysCode, type PageFieldAttributes } from '@ferretry/core-vault/contract';
import { passwordLimits } from './password-limits.ts';
import type {
  BrowserStepEvidence,
  BrowserStepField,
  BrowserStepInput,
  BrowserStepReading,
} from '../../contract/step.ts';

/**
 * THE STEP READER (W1-16): what is this sign-in page asking for? Pure: it reads attributes the page showed and answers one
 * {@link BrowserStepReading}; it presses nothing, types nothing and reads no value.
 *
 * A box is known by what it is FOR, strongest reason first: its purpose (`autocomplete`), then its role (the word its label,
 * `name` or `id` says; a password type), then, for a code box, the shared rule (`isCodeBox`: the same one the Vault
 * re-finds a redrawn code box with). A box that reads as two things, or as none, is `unclear-box`: the step is unknown and the
 * machine stops. Never guessed, never "the first one": a wrong guess types a password into the wrong place.
 */

/** How many consent lines one screen may show before the reader gives up reading it (fail closed, never a partial list). */
export const CONSENT_LINES_MAX = 20;
/** How long one raw consent line may be before the reader gives up reading it; a longer one is stored as prefix + digest. */
export const CONSENT_LINE_MAX = 2000;
/** A stored line is at most this long (the recipe schema's cap), so a longer one carries a digest of its FULL text. */
const MAX_ASK_LENGTH = 120;
const ASK_PREFIX_LENGTH = 100;
/** Types that are never a sign-in box: a "remember me" tick, a button, a hidden value. */
export const NOT_A_BOX = new Set([
  'hidden',
  'checkbox',
  'radio',
  'submit',
  'button',
  'image',
  'reset',
  'file',
  'search',
]);
/** A search box (type, role or the word) is never a sign-in box. */
const SEARCH_WORD = /(?:^|[^a-z])search/iu;
const USER_WORD = /user|e-?mail|log-?in|account|identifier|phone/iu;
const USER_PURPOSE = new Set(['username', 'email', 'webauthn']);

/** A masked box that names a PIN, token, OTP, passcode or TAN: not the account password (`spinner` and `pinterest` do not match). */
const OTHER_SECRET_WORD = /(?:^|[^a-z])(?:pin|token|otp|passcode|tan)(?:[^a-z]|$)/iu;
const NUMERIC_MODES = new Set(['numeric', 'decimal']);

/** A password-type box that is really a PIN, token or numeric-only code: by its words, or by a numeric keyboard. */
const maskedSecretOther = (input: BrowserStepInput): boolean =>
  NUMERIC_MODES.has((input.inputmode ?? '').toLowerCase()) ||
  [input.label, input.name, input.id].some(word => word !== undefined && OTHER_SECRET_WORD.test(word));

type Role = BrowserStepField['role'];
type Boxed = { readonly selector: string; readonly role: Role } | 'signup' | 'unclear';

const attributesOf = (input: BrowserStepInput): PageFieldAttributes => ({
  tag: 'input',
  ...(input.type === undefined ? {} : { type: input.type }),
  ...(input.autocomplete === undefined ? {} : { autocomplete: input.autocomplete }),
  ...(input.name === undefined ? {} : { name: input.name }),
  ...(input.id === undefined ? {} : { id: input.id }),
  ...(input.inputmode === undefined ? {} : { inputmode: input.inputmode }),
  ...(input.maxlength === undefined ? {} : { maxlength: input.maxlength }),
  ...(input.label === undefined ? {} : { label: input.label }),
  ...(input.formAction === undefined ? {} : { formAction: input.formAction }),
});

/** What one box is for: purpose first, then role words; `unclear` when it says two things or none. */
function boxed(input: BrowserStepInput): Boxed | undefined {
  const type = (input.type ?? 'text').toLowerCase();
  if (NOT_A_BOX.has(type)) return undefined;
  const purpose = (input.autocomplete ?? '').toLowerCase().split(/\s+/u);
  const at = (role: Role): Boxed => ({ selector: input.selector, role });
  if (purpose.includes('new-password')) return 'signup';
  if (purpose.includes('current-password') || type === 'password') {
    // A code, PIN or token box drawn as a password box (masked digits) is not the password box: it says two things, so it is
    // unclear. Fail closed: a site whose real secret is a PIN stops and hands over.
    return purpose.includes('one-time-code') || saysCode(attributesOf(input)) || maskedSecretOther(input)
      ? 'unclear'
      : at('password');
  }
  const words = [input.label, input.name, input.id].filter((word): word is string => word !== undefined);
  if (input.role?.toLowerCase() === 'searchbox' || words.some(word => SEARCH_WORD.test(word))) return undefined;
  // A phone number box is not a username (W1-16 review): the page asks for something else, so it is unclear, never typed into.
  if (type === 'tel' || purpose.some(each => each.startsWith('tel'))) return 'unclear';
  if (purpose.includes('one-time-code')) return at('code');
  if (purpose.some(each => USER_PURPOSE.has(each))) return at('username');
  const code = isCodeBox(attributesOf(input));
  const user = type === 'email' || words.some(word => USER_WORD.test(word));
  if (code === user) return 'unclear';
  return at(code ? 'code' : 'username');
}

/**
 * A consent line as it is compared: lower case, one-spaced. A line that fits is itself; a longer one is its first words and
 * a digest of its FULL normalised text, so two lines that differ only past the cut never compare equal.
 */
export const normalisedAsk = (line: string): string => {
  const full = line.toLowerCase().replaceAll(/\s+/gu, ' ').trim();
  if (full.length <= MAX_ASK_LENGTH) return full;
  const digest = createHash('sha256').update(full).digest('hex').slice(0, 16);
  return `${full.slice(0, ASK_PREFIX_LENGTH).trimEnd()}… #${digest}`;
};

/** The screen's lines as compared, or `undefined` when the list was cut short or held more than it can read: never a partial list. */
function asksOf(page: BrowserStepEvidence & { readonly consent: readonly string[] }): readonly string[] | undefined {
  if (page.consentCut === true || page.consent.some(line => line.length > CONSENT_LINE_MAX)) return undefined;
  const asks = [...new Set(page.consent.map(normalisedAsk).filter(line => line !== ''))];
  return asks.length > CONSENT_LINES_MAX ? undefined : asks;
}

/** A split code is 4 to 8 boxes (the contract's most for one code). */
const SPLIT_MIN = 4;
const SPLIT_MAX = 8;
const DIGIT_TYPES = new Set(['tel', 'number']);

/**
 * A CODE SPLIT OVER SMALL BOXES (one digit each, the first marked as the code and the rest only "Digit 2"): most sites draw a code
 * this way, and the box-by-box reading calls every unmarked one unclear. This reads the SAME page as ONE code step when ALL hold:
 * these boxes are the only boxes of the page, 4 to 8 of them; each takes one character (the first may take a paste, up to 8);
 * each is numeric (a numeric keyboard, type tel or number, or a digit pattern); none is masked (a masked box is a PIN or a
 * password); and one of them, or a heading or label over them, says code. Anything else is read as before.
 */
function splitCode(page: BrowserStepEvidence): BrowserStepReading | undefined {
  if (page.consent !== undefined) return undefined;
  const boxes = page.inputs.filter(each => !NOT_A_BOX.has((each.type ?? 'text').toLowerCase()));
  if (boxes.length < SPLIT_MIN || boxes.length > SPLIT_MAX) return undefined;
  const small = boxes.every((each, at) => {
    const length = Number(each.maxlength);
    return Number.isInteger(length) && (at === 0 ? length >= 1 && length <= SPLIT_MAX : length === 1);
  });
  if (!small) return undefined;
  const numeric = boxes.every(each => {
    const type = (each.type ?? 'text').toLowerCase();
    return NUMERIC_MODES.has((each.inputmode ?? '').toLowerCase()) || DIGIT_TYPES.has(type) || each.digits === true;
  });
  if (!numeric || boxes.some(each => (each.type ?? 'text').toLowerCase() === 'password')) return undefined;
  const says =
    page.codeHeading === true ||
    boxes.some(
      each =>
        (each.autocomplete ?? '').toLowerCase().split(/\s+/u).includes('one-time-code') || saysCode(attributesOf(each)),
    );
  if (!says) return undefined;
  return { kind: 'code', fields: boxes.map(each => ({ selector: each.selector, role: 'code' as const })) };
}

/** What step this page is at. Anything it cannot read as exactly one step is `unknown`, with a fixed reason. */
export function readStep(page: BrowserStepEvidence): BrowserStepReading {
  if (page.verify) return { kind: 'unknown', why: 'verify' };
  const split = splitCode(page);
  if (split !== undefined) return split;
  const found = page.inputs.map(boxed).filter((each): each is Boxed => each !== undefined);
  if (found.includes('signup')) return { kind: 'unknown', why: 'signup' };
  if (found.includes('unclear')) return { kind: 'unknown', why: 'unclear-box' };
  const fields = found.filter((each): each is Extract<Boxed, object> => typeof each === 'object');
  if (page.consent !== undefined) {
    if (fields.length > 0) return { kind: 'unknown', why: 'mixed' };
    const asks = asksOf({ ...page, consent: page.consent });
    return asks === undefined || asks.length === 0
      ? { kind: 'unknown', why: 'consent-unread' }
      : { kind: 'consent', asks, ...(page.allow === undefined ? {} : { allow: page.allow }) };
  }
  if (fields.length === 0) {
    const entries = page.buttons.filter(each => each.auth === true);
    if (!page.chooser || entries.length === 0) return { kind: 'unknown', why: 'no-step' };
    const mine = entries.filter(each => each.mentions?.includes(0) === true);
    return mine.length === 1
      ? { kind: 'picker', choose: (mine[0] as { selector: string }).selector }
      : { kind: 'picker' };
  }
  const roles = new Set(fields.map(each => each.role));
  const count = (role: Role): number => fields.filter(each => each.role === role).length;
  if (count('password') > 1) return { kind: 'unknown', why: 'signup' };
  if (count('username') > 1) return { kind: 'unknown', why: 'unclear-box' };
  // One digit per box is a code split over several; two code boxes of any other shape are not one step.
  const digits = page.inputs.filter(each =>
    fields.some(field => field.selector === each.selector && field.role === 'code'),
  );
  if (count('code') > 1 && !digits.every(each => each.maxlength === '1'))
    return { kind: 'unknown', why: 'unclear-box' };
  if (roles.has('code')) return roles.size === 1 ? { kind: 'code', fields } : { kind: 'unknown', why: 'mixed' };
  const password = page.inputs.find(input =>
    fields.some(field => field.role === 'password' && field.selector === input.selector),
  );
  const limits = password === undefined ? undefined : passwordLimits(password);
  const constraints = limits === undefined ? {} : { limits };
  if (roles.has('username') && roles.has('password')) return { kind: 'login', fields, ...constraints };
  return { kind: roles.has('username') ? 'username' : 'password', fields, ...constraints };
}

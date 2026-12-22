import { MIN_SECRET_VALUE_LENGTH } from '../secret-reference.ts';
import { unnamedSecretRanges } from './unnamed.ts';
import { namesCredential, pointsElsewhere, secretNamed, urlPasswordCuts } from './words.ts';
import { pemBodyRanges } from './pem.ts';
import { knownShapeRanges } from './write-rule.ts';
import { namesSealedField, sealedFieldSecret } from './hidden-value.ts';

/** A stretch of a text, in UTF-16 units, end exclusive. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/**
 * EVERY STRETCH OF A FILE BODY THAT IS SHOWN MASKED, independent of what the vault holds: the outbound file projection's
 * own net (the Files view, its diff and its media verdict).
 *
 * The union of six rules, each over-hiding on purpose — a credential shown raw is the failure, a value starred is not:
 * 1. {@link unnamedSecretRanges}: a base64/hex run of 32+ characters with high entropy.
 * 2. {@link knownShapeRanges}: a provider's key shape anywhere (`AKIA` + 16, `ghp_…`, `sk-…`, `glpat-…`).
 * 3. {@link assignedCredentialRanges}: the value written after a credential-named key (`password = …`,
 *    `DB_PASSWORD="…"`, `export SECRET_KEY=…`, `"apiKey": "…"`), whatever its length past the store's minimum.
 * 4. {@link urlPasswordCuts}: the password of a URL's user (`postgres://user:PASS@host`).
 * 5. {@link netrcPasswordRanges}: the word after `password` in a `.netrc`, which has no `=` or `:`.
 * 6. {@link pemBodyRanges}: everything between the BEGIN and END lines of a PEM private key, short last line and all.
 *
 * Rule 1 alone missed the shapes people actually keep in `.env` and INI files: an AWS key id is 20 characters and a
 * generated password is often 16–24, both under rule 1's 32.
 */
export function fileSecretRanges(text: string): readonly TextRange[] {
  const ranges: TextRange[] = [
    ...unnamedSecretRanges(text),
    ...knownShapeRanges(text),
    ...assignedCredentialRanges(text),
    ...urlPasswordCuts(text).map(([start, end]) => ({ start, end })),
    ...netrcPasswordRanges(text),
    ...pemBodyRanges(text),
  ];
  // A match leaves its whole input in `RegExp.input` until another regex replaces it, and this text is not masked yet.
  /(?:)/u.exec('');
  return ranges;
}

/** `password <token>`, `passwd`, `passphrase`, `account`: a keyword, blanks (never `=` or `:`), then one token. */
const NETRC_SECRET = /(?<![\w.-])(?:password|passwd|passphrase|account)[ \t]+(\S{8,4096})/giu;

/**
 * The token after a `.netrc` password keyword. A `.netrc` separates key and value with blanks only, and may put the whole
 * entry on one line, so {@link assignedCredentialRanges} never sees it. NOT gated on `machine`/`login` being in the text:
 * the diff nets one line at a time, and the `password` line of a multi-line `.netrc` holds neither word. Over-hiding prose
 * (`password rotation`) is the accepted side; a pointer (`${secret:NAME}`) or a path is no secret. Linear: each match is consumed.
 */
export function netrcPasswordRanges(text: string): readonly TextRange[] {
  const ranges: TextRange[] = [];
  const secret = new RegExp(NETRC_SECRET.source, NETRC_SECRET.flags);
  for (let match = secret.exec(text); match !== null; match = secret.exec(text)) {
    const value = match[1] ?? '';
    const end = match.index + match[0].length;
    if (pointsElsewhere(value) || PLACE.test(value) || /^(.)\1*$/u.test(value)) continue;
    ranges.push({ start: end - value.length, end });
  }
  /(?:)/u.exec('');
  return ranges;
}

/**
 * A key and the operator after it: `key =`, `key: `, `key := `, `key => `, `"key": `, `key: str = ` (a Python annotation).
 * Linear: the key is one class of at most 64, an optional quote, blanks, then a fixed operator; nothing after it can give
 * characters back. `==` is a comparison, never an assignment, and `://` is a URL's scheme, never a key.
 */
const ASSIGNMENT =
  /([A-Za-z_][A-Za-z0-9_.-]{0,63})["'`]?[ \t]*(?::[ \t]*[A-Za-z_][\w.]{0,63}(?:\[[\w., |]{0,64}\])?[ \t]*=(?!=)|:=|=>|=(?!=)|:(?![:/]))[ \t]*/gu;

/** The longest value read after a key: a longer one is still masked, up to here. */
const MAX_VALUE = 4096;

/** A path or a URL: where a secret is, not one. */
const PLACE = /^(?:[a-z][a-z0-9+.-]*:\/\/|[/~.])/iu;

/** Words a config or a program writes after a key that are no secret. */
const KEYWORDS = new Set(['true', 'false', 'null', 'none', 'nil', 'undefined', 'yes', 'no', 'on', 'off', 'required']);

/**
 * An unquoted right-hand side that is code, not a literal: a call or an index (`getToken()`, `env["X"]`), a member path
 * (`settings.api_key`), a template or variable (`{{ … }}`, `$X`, `%(x)s`, `<…>`), or an identifier made of 2+ words
 * (`generatePassword`, `tokenFromHeader`) with no digit in it. A random value has digits or no word humps.
 */
function isExpression(value: string): boolean {
  if (/[()[\]{}<>$%]/u.test(value)) return true;
  if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/u.test(value)) return true;
  return /^[a-z]+(?:[A-Z][a-z]+)+$|^[A-Z][a-z]+(?:[A-Z][a-z]+)+$/u.test(value);
}

/** Whether a value written after a credential-named key is a literal worth hiding. */
function literalSecret(value: string, quoted: boolean): boolean {
  if (value.length < MIN_SECRET_VALUE_LENGTH) return false;
  if (pointsElsewhere(value) || PLACE.test(value)) return false;
  if (/^[\d.,_-]+$/u.test(value) || (value.length <= 9 && KEYWORDS.has(value.toLowerCase()))) return false;
  // A mask or a placeholder that is one character repeated (`********`, `xxxxxxxx`).
  if (/^(.)\1*$/u.test(value)) return false;
  return quoted || !isExpression(value);
}

/** Whether a character ends an unquoted value: a blank, `,` or `;`. By code unit, never a regular expression. */
function endsValue(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x2c ||
    code === 0x3b ||
    code === 0xa0 ||
    code === 0xfeff ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  );
}

/** Whether a character that closes a bracket or a quote. */
function closer(code: number): boolean {
  return code === 0x29 || code === 0x5d || code === 0x7d || code === 0x22 || code === 0x27 || code === 0x60;
}

/**
 * Whether a key names a PASSWORD in the short forms `.env` files use (`DB_PASS`, `PASS`, `SMTP_PWD`, `dbPass`): its last
 * word is `PASS`, `PWD`, `PASSPHRASE` or `PASSCODE`, or it ends in `pass` / `pwd`. Kept here and not in the shared write
 * rule: a file a person WRITES may carry a `pass` word; one that is SHOWN must not show its value.
 */
function namesPassword(key: string): boolean {
  const lower = key.toLowerCase();
  if (lower.endsWith('pass') || lower.endsWith('pwd')) return true;
  const word = lower.split(/[_.-]/u).at(-1) ?? lower;
  return word === 'passphrase' || word === 'passcode';
}

/**
 * The value of every credential-named key in a text ({@link namesCredential}: `…key`, `…token`, `…secret`, `…password`,
 * `…credentials`; or {@link secretNamed}: a `TOKEN`, `AUTH`, `PAT` word; or {@link namesPassword}). A quoted value is read
 * to its closing quote on the same line; an unquoted one to the next blank, `,` or `;`. Only the value is in the range,
 * never the key.
 *
 * LINEAR. A masked value is never read again (the next match starts after it), and where an unquoted value stops is
 * remembered, so a line of `password=password=password=…` costs its length, not its length times the longest value.
 */
export function assignedCredentialRanges(text: string): readonly TextRange[] {
  const ranges: TextRange[] = [];
  const assignment = new RegExp(ASSIGNMENT.source, ASSIGNMENT.flags);
  // The nearest value break at or after `breakFrom`, found once and reused by every match that starts before it.
  let breakFrom = -1;
  let breakAt = -1;
  for (let match = assignment.exec(text); match !== null; match = assignment.exec(text)) {
    const key = match[1] ?? '';
    const tail = key.split('.').at(-1) ?? key;
    const credentialNamed = namesCredential(tail) || secretNamed(tail) || namesPassword(tail);
    // A key that is ONLY a sealed field's (`iv`, `ciphertext`) hides what the one predicate hides and nothing else, and not
    // an unquoted identifier of camel-case words: `iv: Uint8Array;` and `iv: initializationVector,` are code, not a value.
    // A QUOTED one is a literal (`iv: "initializationVector"`) and an identifier with a digit inside it
    // (`Base64StringSchema`) is not told from a value: both are hidden.
    const sealedOnly = !credentialNamed && namesSealedField(tail);
    if (!credentialNamed && !sealedOnly) continue;
    // `${secret:NAME}` is a pointer to the store, not a key named `secret` holding `NAME`.
    if (text.charAt(match.index - 1) === '{' && text.charAt(match.index - 2) === '$') continue;
    const at = match.index + match[0].length;
    const quote = text.charAt(at);
    let start = at;
    let end: number;
    if (quote === '"' || quote === "'" || quote === '`') {
      start = at + 1;
      end = start;
      while (end < text.length && end - start < MAX_VALUE && text[end] !== quote && text[end] !== '\n') end++;
    } else {
      if (!(breakFrom !== -1 && breakFrom <= at && at <= breakAt)) {
        breakAt = at;
        while (breakAt < text.length && !endsValue(text.charCodeAt(breakAt))) breakAt++;
        breakFrom = at;
      }
      end = Math.min(breakAt, at + MAX_VALUE);
      // A closing bracket or quote glued to the end belongs to the line, not the value.
      while (end > at && closer(text.charCodeAt(end - 1))) end--;
    }
    const value = text.slice(start, end);
    if (
      !(sealedOnly
        ? sealedFieldSecret(tail, value) && (start !== at || !isExpression(value))
        : literalSecret(value, start !== at))
    )
      continue;
    ranges.push({ start, end });
    // A sealed field's value is no key: a chained `iv = databasePassword = "…"` still reads its own assignment after it.
    assignment.lastIndex = sealedOnly ? at : Math.max(end, match.index + 1);
  }
  /(?:)/u.exec('');
  return ranges;
}

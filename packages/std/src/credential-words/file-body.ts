import { MIN_SECRET_VALUE_LENGTH } from '../secret-reference.ts';
import { unnamedSecretRanges } from './unnamed.ts';
import { namesCredential, pointsElsewhere, secretNamed, urlPasswordCuts } from './words.ts';
import { knownShapeRanges } from './write-rule.ts';

/** A stretch of a text, in UTF-16 units, end exclusive. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/**
 * EVERY STRETCH OF A FILE BODY THAT IS SHOWN MASKED, independent of what the vault holds: the outbound file projection's
 * own net (the Files view, its diff and its media verdict).
 *
 * The union of four rules, each over-hiding on purpose — a credential shown raw is the failure, a value starred is not:
 * 1. {@link unnamedSecretRanges}: a base64/hex run of 32+ characters with high entropy.
 * 2. {@link knownShapeRanges}: a provider's key shape anywhere (`AKIA` + 16, `ghp_…`, `sk-…`, `glpat-…`).
 * 3. {@link assignedCredentialRanges}: the value written after a credential-named key (`password = …`,
 *    `DB_PASSWORD="…"`, `export SECRET_KEY=…`, `"apiKey": "…"`), whatever its length past the store's minimum.
 * 4. {@link urlPasswordCuts}: the password of a URL's user (`postgres://user:PASS@host`).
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
  ];
  // A match leaves its whole input in `RegExp.input` until another regex replaces it, and this text is not masked yet.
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
  if (/^[\d.,_-]+$/u.test(value) || KEYWORDS.has(value.toLowerCase())) return false;
  // A mask or a placeholder that is one character repeated (`********`, `xxxxxxxx`).
  if (/^(.)\1*$/u.test(value)) return false;
  return quoted || !isExpression(value);
}

/**
 * The value of every credential-named key in a text ({@link namesCredential}: `…key`, `…token`, `…secret`, `…password`,
 * `…credentials`; or {@link secretNamed}: a `TOKEN`, `AUTH`, `PAT` word). A quoted value is read to its closing quote on
 * the same line; an unquoted one to the next blank, `,` or `;`. Only the value is in the range, never the key.
 */
export function assignedCredentialRanges(text: string): readonly TextRange[] {
  const ranges: TextRange[] = [];
  for (const match of text.matchAll(ASSIGNMENT)) {
    const key = match[1] ?? '';
    const tail = key.split('.').at(-1) ?? key;
    if (!namesCredential(tail) && !secretNamed(tail)) continue;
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
      end = at;
      while (end < text.length && end - at < MAX_VALUE && !/[\s,;]/u.test(text[end] as string)) end++;
      // A closing bracket or quote glued to the end belongs to the line, not the value.
      while (end > at && /[)\]}"'`]/u.test(text[end - 1] as string)) end--;
    }
    const value = text.slice(start, end);
    if (literalSecret(value, start !== at)) ranges.push({ start, end });
  }
  /(?:)/u.exec('');
  return ranges;
}

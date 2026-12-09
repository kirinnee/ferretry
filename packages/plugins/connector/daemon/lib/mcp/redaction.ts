/**
 * What a connector tool may let out: every text that came from a ferret or the daemon passes through here.
 *
 * TWO LAYERS, because each catches what the other cannot. The daemon's `TextRedactor` knows the VALUES of the
 * secrets stored on this machine and masks them wherever they appear; it cannot know a credential the owner
 * never stored (a token a ferret printed from its own login, a key in a pasted log). The pattern layer here
 * knows the SHAPES of common credentials and masks those; it cannot know a secret with no recognisable shape.
 * Neither is complete — docs/secrets.md says what the first does and does not catch — which is why the
 * connector also has no tool that reads a file, an environment or a command's output.
 *
 * A THIRD, FOR THE HOST'S OWN TOKENS, is not here: the kernel masks the host's admin and warden token literals in every delegated
 * answer before the plugin sees it (it alone holds them), so this door never needs them.
 *
 * FAIL CLOSED. If any layer throws — the vault cannot be opened, a regular expression meets something it
 * cannot take — the answer is {@link WITHHELD}, never the raw text and never a blank.
 */

/** What a masked span becomes. */
export const REDACTED = '[redacted]';

/** What a text becomes when redaction could not run. */
export const WITHHELD = '[output withheld]';

interface Rule {
  /** Literals every match contains: a text without one of them is not read at all (one `includes` is far cheaper than a lookbehind at every character). */
  readonly contains?: readonly string[];
  readonly pattern: RegExp;
  readonly replace: string | ((substring: string, ...groups: string[]) => string);
}

/**
 * One step of the shape pass: a text in, the same text with one kind of credential masked out. A pass is a generator so it can
 * be paused: it yields where the thread may be handed back, and RETURNS the masked text. A pass keeps its position in a local, and
 * sets a regular expression's `lastIndex` only for the one call that reads it, because two texts can be mid-pass at once.
 */
type Pass = (text: string) => Generator<void, string, void>;

/** Matches a pass works through before it yields (a time check, not a pause, so this is cheap). */
const MATCHES_PER_TURN = 512;

const replacing = (rule: Rule): Pass =>
  function* (text) {
    yield;
    if (rule.contains?.some(literal => !text.includes(literal)) === true) return text;
    return typeof rule.replace === 'string'
      ? text.replace(rule.pattern, rule.replace)
      : text.replace(rule.pattern, rule.replace);
  };

/**
 * THE SHAPE RULES RUN IN LINEAR TIME. A regular expression is only as safe as its worst input, and this text is whatever a
 * ferret printed. Three rules used to put a quantifier before a terminator that a long run of `[A-Za-z0-9_-]` never reached,
 * and every `\b` inside the run was a fresh start that scanned the rest of it and failed: `(?:[A-Za-z0-9]+[_-])*` before a
 * keyword, `[A-Za-z0-9+.-]*` before `://`, `[A-Za-z0-9_-]{6,}` before a dot. On `abc-def_ghi-` repeated that is quadratic
 * (13.9 s at 256 KiB; a 1 MiB tool output held the daemon for about 80 s). Each now anchors on the part that is cheap to fail
 * (the `://`, the start of the run, the keyword and its `=`) and reads the run once. What did not change is what is masked:
 * the unit tests keep a frozen copy of the old rules and require the same output over a corpus.
 *
 * Every other rule is a literal prefix, a bounded repeat or a greedy run with nothing after it: nothing to rescan.
 */

/**
 * Ordered: the structural rules first (a PEM block or a URL's userinfo would otherwise be half-eaten by a
 * later rule), then the token shapes, then `key=value` assignments, which keep the key and mask the value only.
 */
const STRUCTURE_AND_TOKEN_RULES: readonly Rule[] = [
  // PEM private keys. An unterminated block (a truncated tail) is masked to the end: fail closed.
  {
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/gu,
    replace: '[redacted private key]',
  },
  // scheme://user:pass@host — the userinfo is the credential. The scheme is read BACKWARDS from `://`, so only a `://` pays
  // for a walk of its own run (runs end at the previous `://`, so the walks never overlap), and a long run with none pays nothing.
  { contains: ['://', '@'], pattern: /(?<=\b[A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@"'<>]+@/gu, replace: `${REDACTED}@` },
  // Ferretry's own: session credentials (fys_), connector tokens (fyc_at_, fyc_rt_), anything fy?_ shaped.
  { pattern: /\bfy[a-z]_[A-Za-z0-9_-]{6,}/gu, replace: REDACTED },
  // A SHA-256 digest (64 hex, or `sha256:` + 64 hex): the daemon keeps tokens and codes only as digests, and a digest is
  // what a lookup or a guess starts from, so it never leaves either.
  { pattern: /\b(?:sha-?256[:=]\s*)?[0-9a-f]{64}\b/giu, replace: REDACTED },
  // Anthropic, then OpenAI (`sk-` incl. `sk-proj-`), which would also match Anthropic's if run first.
  { pattern: /\bsk-ant-[A-Za-z0-9_-]{6,}/gu, replace: REDACTED },
  { pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}/gu, replace: REDACTED },
  // GitHub.
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{16,}/gu, replace: REDACTED },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{16,}/gu, replace: REDACTED },
  // AWS access key ids.
  { pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu, replace: REDACTED },
  // Slack.
  { pattern: /\bxox[abprs]-[A-Za-z0-9-]{8,}/gu, replace: REDACTED },
  // Google API keys.
  { pattern: /\bAIza[0-9A-Za-z_-]{30,}/gu, replace: REDACTED },
];

/** `Basic <token>` and `Bearer <token>`: the word is kept, the token goes. */
const AUTHORIZATION_RULES: readonly Rule[] = [
  { pattern: /\b(Basic)[ \t]+[A-Za-z0-9+/=]{8,}/gu, replace: `$1 ${REDACTED}` },
  { pattern: /\b(Bearer)[ \t]+[A-Za-z0-9._~+/=-]{8,}/giu, replace: `$1 ${REDACTED}` },
];

/**
 * A maximal run of the characters a JSON web token's three parts are made of, that is followed by a dot and a second run
 * that is followed by a dot: the first part. The run is anchored at its own start, so the engine tries it once per run, and
 * it is taken whole (a lookahead cannot be backed into, so a run that fails is not given back one character at a time).
 * 9 is `eyJ` and the six characters after it.
 */
const JWT_FIRST_PART = /(?<![A-Za-z0-9_-])(?=([A-Za-z0-9_-]{9,}))\1(?=\.[A-Za-z0-9_-]{6,}\.)/gu;
/** The rest of the token, read where the first part ended: `.payload.signature` (the signature may be empty). */
const JWT_REST = /\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/uy;

/** Where the token starts inside its first part: the leftmost `eyJ` at a word boundary with six characters after it, or -1. */
function jwtStart(firstPart: string): number {
  for (
    let at = firstPart.indexOf('eyJ');
    at >= 0 && at + 9 <= firstPart.length;
    at = firstPart.indexOf('eyJ', at + 1)
  ) {
    // Inside a run the only boundary is a hyphen; at its start the character before is not part of a run at all.
    if (at === 0 || firstPart[at - 1] === '-') return at;
  }
  return -1;
}

/** JSON web tokens (header.payload.signature, header starts `eyJ`): the token from its `eyJ` on, the text before it kept. */
const maskJwts: Pass = function* (text) {
  yield;
  if (!text.includes('eyJ')) return text;
  let masked = '';
  let copied = 0;
  let from = 0;
  for (let seen = 1; ; seen += 1) {
    JWT_FIRST_PART.lastIndex = from;
    const part = JWT_FIRST_PART.exec(text);
    if (part === null) break;
    from = part.index + part[0].length;
    const start = jwtStart(part[0]);
    if (start >= 0) {
      JWT_REST.lastIndex = from;
      const rest = JWT_REST.exec(text);
      if (rest !== null) {
        const end = from + rest[0].length;
        masked += text.slice(copied, part.index + start) + REDACTED;
        copied = from = end;
      }
    }
    if (seen % MATCHES_PER_TURN === 0) yield;
  }
  return copied === 0 ? text : masked + text.slice(copied);
};

/** What names a credential in a key (the key itself may carry any prefix: `DB_PASSWORD`, `x-auth-token`). */
const KEYWORD =
  '(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|credential|auth(?:orization)?|digest)s?';
/** The keyword, an optional quote, the `:` or `=`, and the blanks after it: where the value starts. */
const KEY_AND_SEPARATOR = new RegExp(`${KEYWORD}["']?\\s*[:=]\\s*`, 'giu');
/** The value: quoted (and then it may hold spaces) or a run up to a delimiter; not one already masked or a scheme word. */
const KEY_VALUE = /(?!\[redacted\]|Bearer\b|Basic\b)(?:"[^"\n]*"|'[^'\n]*'|[^\s"',;&)}\]]+)/iuy;

/**
 * Letters and digits, and word characters, as the `iu` regular expressions above decide them: under `iu` even `[A-Za-z0-9]` also
 * matches U+017F (long s) and U+212A (Kelvin sign), the case-fold partners of `s` and `k`, and so do `\w` and `\b`. That is what
 * makes `x_ſecret` and `ſ_token` keys and `ſtoken` not one. Compared by code so a walk over a megabyte is not a megabyte of
 * regular-expression calls; the equivalence test holds these two to the old rules.
 */
const isLetterOrDigit = (code: number): boolean =>
  (code >= 97 && code <= 122) ||
  (code >= 65 && code <= 90) ||
  (code >= 48 && code <= 57) ||
  code === 0x17f ||
  code === 0x212a;
const isWordCharacter = (code: number): boolean => isLetterOrDigit(code) || code === 95;

/**
 * Whether a keyword at `at` begins a key: at a word boundary, or after a run of `letters-and-digits` + `_` / `-` pieces that
 * itself begins at one (`DB_PASSWORD`, `x-auth-token`, but not `mytoken`, `_token` or `a-_token`). The same decision the
 * old `\b(?:[A-Za-z0-9]+[_-])*` made by trying every start; here a hyphen decides at once (it is not a word character, so a
 * boundary stands right after it), and an underscore sends the walk back over the one piece before it, so a key costs one
 * pass over its own run and a run holds one key.
 */
function keyBeginsAt(text: string, at: number): boolean {
  let begin = at;
  for (;;) {
    const before = begin === 0 ? Number.NaN : text.charCodeAt(begin - 1);
    if (Number.isNaN(before) || !isWordCharacter(before)) return true;
    if (before !== 95) return false;
    let piece = begin - 1;
    while (piece > 0 && isLetterOrDigit(text.charCodeAt(piece - 1))) piece -= 1;
    if (piece === begin - 1) return false;
    begin = piece;
  }
}

/** `password=…`, `"api_key": "…"`, `TOKEN: …` — the value only. Quoted values may hold spaces. */
const maskAssignments: Pass = function* (text) {
  yield;
  let masked = '';
  let copied = 0;
  let from = 0;
  for (let seen = 1; ; seen += 1) {
    KEY_AND_SEPARATOR.lastIndex = from;
    const key = KEY_AND_SEPARATOR.exec(text);
    if (key === null) break;
    from = key.index + 1;
    // The key is checked BEFORE the value is read: a value can be a megabyte, and a keyword that is not a key must not read it.
    if (keyBeginsAt(text, key.index)) {
      const valueAt = key.index + key[0].length;
      KEY_VALUE.lastIndex = valueAt;
      const value = KEY_VALUE.exec(text);
      if (value !== null) {
        masked += text.slice(copied, valueAt) + REDACTED;
        copied = from = valueAt + value[0].length;
      }
    }
    if (seen % MATCHES_PER_TURN === 0) yield;
  }
  return copied === 0 ? text : masked + text.slice(copied);
};

/** The passes in order: the structure and token shapes, then JWTs, then `Basic`/`Bearer`, then assignments. */
const PASSES: readonly Pass[] = [
  ...STRUCTURE_AND_TOKEN_RULES.map(replacing),
  maskJwts,
  ...AUTHORIZATION_RULES.map(replacing),
  maskAssignments,
];

/**
 * The host's own tokens (admin, warden) are 32 random bytes in unpadded base64url: exactly 43 characters of
 * `[A-Za-z0-9_-]`. The kernel masks their LITERALS in what comes back, but only the kernel holds them, so a value the
 * caller supplied reaches the plugin unmasked. This is the shape of that literal, applied where a value the CALLER
 * chose is about to be written down (the calls log), never to text that came back from the machine.
 */
const HOST_TOKEN_SHAPE = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/gu;

/** Masks every host-token-shaped run inside a text a caller supplied. Pure and synchronous. */
export function redactHostTokenShapes(text: string): string {
  return text.replace(HOST_TOKEN_SHAPE, REDACTED);
}

/** A regular expression keeps the last text it matched (`RegExp.lastMatch`, `$1`): here the text is not yet masked. */
const forgetLastMatch = (): void => {
  /(?:)/u.exec('');
};

/** Runs a pass to its end, never pausing. */
function finish(pass: Generator<void, string, void>): string {
  for (let step = pass.next(); ; step = pass.next()) if (step.done === true) return step.value;
}

/** Masks the SHAPES of common credentials, in one synchronous run. Linear in the text; for a large one use {@link redactCredentialPatternsSliced}. */
export function redactCredentialPatterns(text: string): string {
  try {
    let result = text;
    for (const pass of PASSES) result = finish(pass(result));
    return result;
  } finally {
    forgetLastMatch();
  }
}

/** Milliseconds the passes hold the thread before the event loop gets a turn (a macrotask: `Bun.sleep(0)`, never `setImmediate`). */
const SLICE_MS = 8;

/** A text longer than this is masked by {@link redactCredentialPatternsSliced}; a shorter one finishes in well under a slice. */
const SLICED_ABOVE = 32 * 1024;

/**
 * The same masks as {@link redactCredentialPatterns}, handing the event loop a turn between passes once the work has held
 * the thread for {@link SLICE_MS}. A pass is one linear read of the text; the longest on a 1 MiB hostile text is the slice.
 */
export async function redactCredentialPatternsSliced(text: string): Promise<string> {
  try {
    let result = text;
    let turn = performance.now();
    for (const pass of PASSES) {
      const running = pass(result);
      for (let step = running.next(); ; step = running.next()) {
        if (step.done === true) {
          result = step.value;
          break;
        }
        if (performance.now() - turn < SLICE_MS) continue;
        forgetLastMatch();
        await Bun.sleep(0);
        turn = performance.now();
      }
    }
    return result;
  } finally {
    forgetLastMatch();
  }
}

/** Masks a text with the Vault's stored values (this daemon's own redactor, opened for one read), or throws. */
export type StoredSecretMask = (text: string) => Promise<string>;

/**
 * The one door every connector text leaves through. Constructed with the daemon's stored-secret mask.
 */
export class ConnectorTextGuard {
  constructor(private readonly secrets: StoredSecretMask) {}

  /** The text with stored secret values and credential shapes masked, or {@link WITHHELD}. Never throws. */
  async clean(text: string): Promise<string> {
    try {
      // The Vault's own values first (a shape rule must not eat half of one and leave the rest unmatched), then the shapes,
      // then the Vault once more over what the shapes left.
      const stored = await this.secrets(text);
      const shaped =
        stored.length > SLICED_ABOVE ? await redactCredentialPatternsSliced(stored) : redactCredentialPatterns(stored);
      return await this.secrets(shaped);
    } catch {
      return WITHHELD;
    }
  }

  /** Several texts, each cleaned independently (one that cannot be cleaned does not blank the others). */
  async cleanAll(texts: readonly string[]): Promise<string[]> {
    return await Promise.all(texts.map(async text => await this.clean(text)));
  }

  /** Clean every string inside a JSON-like value (for the calls log). Withheld where a string cannot be cleaned. */
  async cleanData(value: unknown): Promise<unknown> {
    if (typeof value === 'string') return await this.clean(value);
    if (Array.isArray(value)) return await Promise.all(value.map(async entry => await this.cleanData(entry)));
    if (typeof value === 'object' && value !== null) {
      const entries = await Promise.all(
        Object.entries(value).map(async ([key, entry]) => [key, await this.cleanData(entry)] as const),
      );
      return Object.fromEntries(entries);
    }
    return value;
  }
}

import { describe, it, spyOn } from 'bun:test';
import should from 'should';
import {
  ConnectorTextGuard,
  redactCredentialPatterns,
  redactCredentialPatternsSliced,
} from '../../../daemon/lib/mcp/redaction.ts';

/**
 * CORE-4d: the shape rules were rewritten to run in linear time (see the note in `redaction.ts`). What they MASK must not
 * have moved. This file keeps a FROZEN COPY of the rules as they were (quantifiers and all, slow on a long run) and requires
 * the same output from both over the fixtures and thousands of generated short strings. The inputs are bounded so the old
 * rules finish; whether the new ones are fast is the perf tier's claim (`tests/perf/mcp/redaction-linear.test.ts`).
 */

const REDACTED = '[redacted]';
const SECRET_KEY =
  '(?:[A-Za-z0-9]+[_-])*(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|credential|auth(?:orization)?|digest)s?';

interface LegacyRule {
  readonly pattern: RegExp;
  readonly replace: string | ((substring: string, ...groups: string[]) => string);
}

const LEGACY_RULES: readonly LegacyRule[] = [
  {
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/gu,
    replace: '[redacted private key]',
  },
  { pattern: /\b([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@"'<>]+@/gu, replace: `$1${REDACTED}@` },
  { pattern: /\bfy[a-z]_[A-Za-z0-9_-]{6,}/gu, replace: REDACTED },
  { pattern: /\b(?:sha-?256[:=]\s*)?[0-9a-f]{64}\b/giu, replace: REDACTED },
  { pattern: /\bsk-ant-[A-Za-z0-9_-]{6,}/gu, replace: REDACTED },
  { pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}/gu, replace: REDACTED },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{16,}/gu, replace: REDACTED },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{16,}/gu, replace: REDACTED },
  { pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu, replace: REDACTED },
  { pattern: /\bxox[abprs]-[A-Za-z0-9-]{8,}/gu, replace: REDACTED },
  { pattern: /\bAIza[0-9A-Za-z_-]{30,}/gu, replace: REDACTED },
  { pattern: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/gu, replace: REDACTED },
  { pattern: /\b(Basic)[ \t]+[A-Za-z0-9+/=]{8,}/gu, replace: `$1 ${REDACTED}` },
  { pattern: /\b(Bearer)[ \t]+[A-Za-z0-9._~+/=-]{8,}/giu, replace: `$1 ${REDACTED}` },
  {
    pattern: new RegExp(
      `(\\b${SECRET_KEY}["']?\\s*[:=]\\s*)(?!\\[redacted\\]|Bearer\\b|Basic\\b)(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s"',;&)}\\]]+)`,
      'giu',
    ),
    replace: (_whole, head) => `${head}${REDACTED}`,
  },
];

const legacy = (text: string): string => {
  let result = text;
  for (const rule of LEGACY_RULES)
    result =
      typeof rule.replace === 'string'
        ? result.replace(rule.pattern, rule.replace)
        : result.replace(rule.pattern, rule.replace);
  return result;
};

const part = (...pieces: string[]): string => pieces.join('');
const DIGEST = part('a1b2c3d4e5f60718', '29384a5b6c7d8e9f', '0123456789abcdef', 'fedcba9876543210');
const PEM = (kind: string): string => `-----BEGIN ${kind}PRIVATE KEY-----\nMIIEow\n-----END ${kind}PRIVATE KEY-----`;

/** The fixtures: every shape a rule names, and the near misses that must stay as they are. */
const FIXTURES: readonly string[] = [
  // Under `iu`, `ſ` (U+017F) and `K` (U+212A) are letters of a key prefix: the old rules masked all of these.
  'ſ_token=hunter2',
  '\u212a_token=hunter2',
  'aſ_token=hunter2',
  'DB\u212a_PASSWORD=hunter2',
  'x ſ_secret: hunter2',
  'a_ſ_token=x',
  `before ${part('fys', '_', 'abcdEFGH12345678abcd')} after`,
  part('fyc', '_at_', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg'),
  part('sk', '-ant-', 'api03-AbCdEfGhIjKlMnOp'),
  part('sk', '-', 'proj-AbCdEfGhIjKlMnOpQrStUvWx'),
  part('gh', 'p_', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'),
  part('github', '_pat_', 'AbCdEfGhIjKlMnOpQrStUv_0123456789'),
  part('AK', 'IA', 'ABCDEFGHIJKLMNOP'),
  part('xox', 'b-', '1234567890-AbCdEfGhIj'),
  part('AI', 'za', 'SyA-AbCdEfGhIjKlMnOpQrStUvWxYz01234'),
  part('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'abcDEF123_-xyz'),
  part('xx-', 'ey', 'JhbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', '.'),
  // The header's length: six characters after `eyJ` is a token, five is not, and a payload of five is not.
  'eyJabcdef.abcdefg.s eyJabcde.abcdefg.s eyJabcdef.abcde.s eyJabcdef.abcdef. x-eyJabcde.abcdefg.s a-eyJabcdef.abcdef.z',
  'eyJabcde-eyJabcdef.abcdef.s .eyJabcdef..abcdef.s eyJ.abcdefghi.abcdefghi _eyJabcdef.abcdef.x',
  'Authorization: Bearer abcdef0123456789xyz',
  'Authorization: Basic dXNlcjpwYXNzd29yZA==',
  PEM('RSA '),
  `x\n${PEM('')}\ny`,
  `-----BEGIN ${'PRIVATE '}KEY-----\nMIIEvQIBADANBg\nmore`,
  'password=hunter22',
  'DB_PASSWORD: "correct horse"',
  '{"api_key": "abc123xyz"}',
  'export GITHUB_TOKEN=zzz999',
  "client_secret='s3cr3t value'",
  'clone https://alice:pa55w0rd@git.example.com/repo.git now',
  `id ${DIGEST} end`,
  `sha256:${DIGEST}`,
  `tokenDigest: "${DIGEST}"`,
  `digest=${DIGEST}`,
  `commit ${DIGEST.slice(0, 40)}`,
  'Visit https://example.com/path?a=1 and fix the token counter in sk-learn docs.',
  'mytoken=abc and _token=abc and a-_token=abc and x-auth-token=abc and a_b_token=abc',
  'xclient_secret=1 ; _a_token: 2 ; --token=3 ; token = [redacted] ; token=Bearer abc ; password="open',
  "token=a_token=b; secret: 'q' password='unclosed\nnext password=ok",
  'TOKEN=abc Token: def tOkEn="ghi" PASSWORDS=zzz api-key=k apiKey: v ACCESS_KEY=1 private_key=2 Credential=3',
  'a://b@c://d@e ://x@y h+t.p://u:p@h/ 1http://a@b -x://a@b _x://a@b',
];

/** A seeded generator: a failure names its seed and reproduces. */
const generator = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
};

/** Pieces a credential-shaped text is made of; the generated strings are glued from these, with separators between. */
const PIECES: readonly string[] = [
  'token',
  'Token',
  'TOKEN',
  'tokens',
  'password',
  'passwd',
  'pass',
  'pwd',
  'secret',
  'client_secret',
  'client-secret',
  'api_key',
  'apikey',
  'api-key',
  'access_key',
  'private-key',
  'credential',
  'auth',
  'authorization',
  'digest',
  'x',
  'a1',
  'db',
  'my',
  'abc',
  'DEF',
  'ghi',
  'value',
  'h',
  'ſecret',
  'Kind',
  'eyJ',
  'eyJabcdef',
  'eyJabcdefghi',
  'abcdefg',
  'sk-',
  'sk-ant-',
  'sk-proj-',
  'ghp_',
  'fys_',
  'fyc_at_',
  'AKIA',
  'ASIA',
  'xoxb-',
  'AIza',
  'Bearer',
  'Basic',
  'bearer',
  'sha256',
  'sha-256',
  DIGEST,
  DIGEST.slice(0, 40),
  '0123456789abcdef',
  'A'.repeat(16),
  'a'.repeat(30),
  '[redacted]',
  'http',
  'ftp',
  'a+b',
  PEM('RSA '),
  '-----BEGIN PRIVATE KEY-----',
];
const SEPARATORS: readonly string[] = [
  '_',
  '-',
  '.',
  '=',
  ':',
  ' ',
  '  ',
  '\n',
  '\t',
  '"',
  "'",
  ',',
  ';',
  '&',
  ')',
  '}',
  ']',
  '/',
  '//',
  '://',
  '@',
  ':',
  '=',
  '_',
  '-',
  '',
  '',
  '',
  '=\n',
  ' = ',
  ': "',
  "= '",
  '.',
  '.',
  '-',
];

const generated = (count: number, seed: number): string[] => {
  const next = generator(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  return Array.from({ length: count }, () => {
    let text = '';
    for (let index = 1 + Math.floor(next() * 12); index > 0; index -= 1) text += pick(PIECES) + pick(SEPARATORS);
    return text;
  });
};

const first = (expected: string[], actual: string[], inputs: readonly string[]): string => {
  const at = actual.findIndex((value, index) => value !== expected[index]);
  return at < 0
    ? ''
    : `input ${JSON.stringify(inputs[at])}\n  old ${JSON.stringify(expected[at])}\n  new ${JSON.stringify(actual[at])}`;
};

describe('the linear shape rules mask exactly what the old ones masked', () => {
  it('on every fixture', () => {
    const expected = FIXTURES.map(legacy);
    const actual = FIXTURES.map(redactCredentialPatterns);
    should(first(expected, actual, FIXTURES)).equal('');
    // The corpus is not vacuous: most fixtures change.
    should(expected.filter((out, index) => out !== FIXTURES[index]).length).be.above(25);
  });

  it('on 2,000 generated strings that mix keys, URLs with userinfo, assignments and separators', () => {
    const inputs = generated(2000, 20261209);
    const expected = inputs.map(legacy);
    const actual = inputs.map(redactCredentialPatterns);
    should(first(expected, actual, inputs)).equal('');
    should(expected.filter((out, index) => out !== inputs[index]).length).be.above(600);
  });

  it('on 4,000 more, from another seed, with the pieces glued tighter', () => {
    const inputs = generated(4000, 7).map(text => text.replaceAll(' ', '').replaceAll('\n', ''));
    const expected = inputs.map(legacy);
    const actual = inputs.map(redactCredentialPatterns);
    should(first(expected, actual, inputs)).equal('');
  });

  it('through the sliced pass too', async () => {
    const inputs = [...FIXTURES, ...generated(200, 99)];
    for (const input of inputs) should(await redactCredentialPatternsSliced(input)).equal(legacy(input));
  });

  it('hands the thread back between steps once a slice has run out, and still masks the same', async () => {
    // A clock that jumps 100 ms on every read: every step finds the slice spent, so the pass yields as often as it can.
    let now = 0;
    const clock = spyOn(performance, 'now').mockImplementation(() => (now += 100));
    try {
      const inputs = [...FIXTURES, ...generated(50, 7)];
      for (const input of inputs) should(await redactCredentialPatternsSliced(input)).equal(legacy(input));
    } finally {
      clock.mockRestore();
    }
  });

  it('with several large texts paused mid-pass at once, each is still masked as if it ran alone', async () => {
    const guard = new ConnectorTextGuard(async text => text);
    // Each text is well over the size the guard slices at, and the secret-mask awaits make the guard's passes interleave.
    const texts = [0, 1, 2, 3].map(shift =>
      [...FIXTURES.slice(shift), ...FIXTURES.slice(0, shift)].join('\n').repeat(40),
    );
    const together = await Promise.all(texts.map(async text => await guard.clean(text)));
    for (const [index, text] of texts.entries()) should(together[index]).equal(redactCredentialPatterns(text));
    should(together[0]).not.equal(texts[0]);
  });
});

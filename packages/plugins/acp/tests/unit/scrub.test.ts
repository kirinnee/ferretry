import { describe, expect, test } from 'bun:test';
import { hasUnmaskable, MASK, scrubber, secretValues } from '../../daemon/lib/scrub.ts';

const server = { name: 's', command: '/bin/tool', args: [], env: { TOKEN: 'canary-"quoted"-value', SHORT: 'k7Qz9' } };
const http = { name: 'h', type: 'http' as const, url: 'https://x', headers: { Authorization: 'Bearer abcdef-123456' } };

describe('the runner scrubber (R5)', () => {
  const scrub = scrubber(secretValues([server, http]));

  test('masks every env and header value, as written and as JSON escapes it, with no length floor', () => {
    expect(scrub.text('a canary-"quoted"-value b')).toBe(`a ${MASK} b`);
    expect(scrub.text(JSON.stringify({ x: 'canary-"quoted"-value' }))).not.toContain('quoted');
    expect(scrub.text('Bearer abcdef-123456')).toBe(MASK);
    // Sol r2 #2: a five-character value is a secret like any other.
    expect(scrub.text('echo k7Qz9 done')).toBe(`echo ${MASK} done`);
  });

  test('a draft holds back a trailing run that may start a value, and masks a whole one', () => {
    expect(scrub.draft('the token is canary-"quoted"-val')).toBe('the token is ');
    expect(scrub.draft('the token is canary-"quoted"-value')).toBe(`the token is ${MASK}`);
    // The JSON-escaped spelling is held back too.
    expect(scrub.draft('{"x":"canary-\\"quo')).toBe('{"x":"');
    // A tail that began like a value and stopped matching is plain text again.
    expect(scrub.draft('Bearer abcdef-1x')).toBe('Bearer abcdef-1x');
    expect(scrub.draft('Bearer')).toBe('');
    expect(scrub.draft('Bearer ')).toBe('');
    expect(scrub.draft('')).toBe('');
    expect(scrubber([]).draft('anything')).toBe('anything');
  });

  test('walks a JSON value without changing its shape', () => {
    expect(scrub.deep({ a: ['Bearer abcdef-123456', 3, null], 'Bearer abcdef-123456': true })).toEqual({
      a: [MASK, 3, null],
      [MASK]: true,
    });
  });

  test('no values means nothing is masked', () => {
    expect(scrubber([]).text('anything')).toBe('anything');
  });

  test('a value too short to hide without mangling every line is found, an empty one is not', () => {
    const named = (env: Record<string, string>) => [{ name: 's', command: '/bin/tool', args: [], env }];
    expect(hasUnmaskable(named({ A: '1' }))).toBe(true);
    expect(hasUnmaskable(named({ A: 'on' }))).toBe(true);
    expect(hasUnmaskable(named({ A: 'abc' }))).toBe(false);
    expect(hasUnmaskable(named({ A: '' }))).toBe(false);
    expect(hasUnmaskable([http])).toBe(false);
    expect(secretValues(named({ A: '' }))).toEqual([]);
  });
});

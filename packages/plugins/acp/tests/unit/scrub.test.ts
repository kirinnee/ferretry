import { describe, expect, test } from 'bun:test';
import { MASK, scrubber, secretValues } from '../../daemon/lib/scrub.ts';

const server = { name: 's', command: '/bin/tool', args: [], env: { TOKEN: 'canary-"quoted"-value', FLAG: '1' } };
const http = { name: 'h', type: 'http' as const, url: 'https://x', headers: { Authorization: 'Bearer abcdef-123456' } };

describe('the runner scrubber (R5)', () => {
  const scrub = scrubber(secretValues([server, http]));

  test('masks every env and header value, as written and as JSON escapes it, and leaves short flags alone', () => {
    expect(scrub.text('a canary-"quoted"-value b')).toBe(`a ${MASK} b`);
    expect(scrub.text(JSON.stringify({ x: 'canary-"quoted"-value' }))).not.toContain('quoted');
    expect(scrub.text('Bearer abcdef-123456')).toBe(MASK);
    expect(scrub.text('FLAG=1')).toBe('FLAG=1');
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
});

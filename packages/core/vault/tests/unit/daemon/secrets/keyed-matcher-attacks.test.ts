import { createHash } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';

/**
 * The heap-holder's view of a matcher: everything it holds, read through its own fields (what a heap snapshot shows).
 * These are the security review's attacks (CORE-4 r0, B1 and B2), ported. Each reads only the matcher's own state, and
 * each must recover NOTHING of the value beyond what the declared residual allows.
 */

/** Every field the matcher holds, as plain data: digests (Buffers) become their length, big arrays a checksum. */
function shapeOf(root: unknown): string {
  const seen = new Set<object>();
  const walk = (value: unknown): unknown => {
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') return value;
    if (typeof value !== 'object' || value === null) return String(value);
    if (Buffer.isBuffer(value)) return `<digest ${value.length}>`;
    if (seen.has(value)) return '<seen>';
    seen.add(value);
    if (ArrayBuffer.isView(value)) {
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      return `<${value.constructor.name} ${createHash('sha1').update(bytes).digest('hex')}>`;
    }
    if (value instanceof Map)
      return [...value.entries()]
        .map(([key, held]) => [walk(key), walk(held)])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    if (value instanceof Set) return [...value].map(walk).sort();
    if (Array.isArray(value)) return value.map(walk);
    return Object.fromEntries(
      Object.entries(value)
        // The set digests are, by design, the one thing that differs with the value.
        .filter(([key]) => key !== 'digests')
        .map(([key, held]) => [key, walk(held)]),
    );
  };
  return JSON.stringify(walk(root));
}

/** Every distinct 32-bit anchor the matcher holds, wherever it keeps them (the keys of any map of entries). */
function anchorsOf(root: unknown): Set<number> {
  const seen = new Set<object>();
  const found = new Set<number>();
  const walk = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || seen.has(value) || ArrayBuffer.isView(value)) return;
    seen.add(value);
    if (value instanceof Map) {
      for (const [key, held] of value) {
        if (typeof key === 'number' && Array.isArray(held)) found.add(key >>> 0);
        walk(held);
      }
      return;
    }
    for (const held of Array.isArray(value) ? value : Object.values(value)) walk(held);
  };
  walk(root);
  return found;
}

describe('the matcher holds nothing that grows with, or depends on, a value past its first 12 characters', () => {
  const secret = 'sk-ant-api03-Zq8vR2mXk9LpT4wYb7NcHd3FjS6gAe1UoIx5';

  it('the per-length prefix hashes are gone: no character after the 12th is recovered by subtraction', async () => {
    const m: any = await KeyedMatcher.build(new Map([['ANTHROPIC_KEY', secret]]));
    // The attack of the review: first_{L+1} - BASE * first_L = c_{L+1}, over the chain of prefix hashes.
    const prefixes: Map<number, { length: number }[]> = m.prefixes instanceof Map ? m.prefixes : new Map();
    const base = m.powersA === undefined ? 0 : (m.powersA[1] as number) >>> 0;
    const items: { first: number; length: number }[] = [];
    for (const [first, bucket] of prefixes) for (const prefix of bucket) items.push({ first, length: prefix.length });
    items.sort((a, b) => a.length - b.length);
    let recovered = '';
    for (let index = 1; index < items.length; index++)
      recovered += String.fromCharCode((items[index]!.first - Math.imul(items[index - 1]!.first, base)) >>> 0);
    expect(recovered).not.toContain(secret.slice(12, 20));
    expect(recovered).toBe('');
  });

  it('two values that differ only after the 12th character differ only in their full digests', async () => {
    const head = 'abcdefghijkl';
    const one = await KeyedMatcher.build(new Map([['A', `${head}${'X'.repeat(23)}1`]]));
    const two = await KeyedMatcher.build(new Map([['A', `${head}${'Y'.repeat(23)}2`]]));
    expect(one.valueDigests).not.toEqual(two.valueDigests);
    expect(shapeOf(one)).toBe(shapeOf(two));
  });

  it('what is held does not grow with the length of a value', async () => {
    const long = await KeyedMatcher.build(new Map([['A', `abcdefghijkl${'q7'.repeat(8_000)}`]]));
    expect(shapeOf(long).length).toBeLessThan(4_000);
  });
});

describe('B2: one anchor equation per value, so the first 12 characters are not solved', () => {
  it('an ASCII value leaves one 32-bit anchor on its first 12 characters, however it is spelled', async () => {
    const m = await KeyedMatcher.build(new Map([['DB_PASSWORD', 'Qv7#pLm2xR9!kT4z']]));
    expect(anchorsOf(m).size).toBe(1);
  });

  it('the review attack (UTF-16 anchors and a prefix-12 second hash, solved meet-in-the-middle) finds nothing', async () => {
    // A random 16-char password, not a known prefix.
    const secret = 'k3m9x2q7v4n8z5ab';
    const m: any = await KeyedMatcher.build(new Map([['DB_PASSWORD', secret]]));
    expect(attackFirstTwelve(m)).not.toBe(secret.slice(0, 12));
  }, 120_000);
});

/**
 * The review's attack2, from the matcher's own fields: the UTF-16 anchor is one equation on characters 1..6 (the
 * big-endian anchor is the little-endian one divided by the base, so it adds nothing), the text anchor and the
 * prefix-12 second hash are two more on characters 1..12. Meet-in-the-middle over 3+3 characters solves each stage.
 * The attacker is given the alphabet of the value (lowercase and digits here) to keep the test short; the whole printable
 * alphabet takes the same steps with ~170 times the work. Returns the recovered first 12 characters, or undefined where
 * the fields it needs are gone.
 */
function attackFirstTwelve(m: any): string | undefined {
  if (!m.bytes?.all || !(m.prefixes instanceof Map) || !m.powersA || !m.powersB) return undefined;
  const A = m.powersA[1] >>> 0;
  const B = m.powersB[1] >>> 0;
  const imul = Math.imul;
  const pw = (base: number, exponent: number): number => {
    let result = 1;
    for (let index = 0; index < exponent; index++) result = imul(result, base);
    return result;
  };
  const wide: number[] = [];
  for (const anchors of m.bytes.all)
    for (const [hash, entries] of anchors.byHash) if (entries.some((entry: any) => entry.wide)) wide.push(hash >>> 0);
  let textA = 0;
  for (const anchors of m.text.all) for (const [hash] of anchors.byHash) textA = hash >>> 0;
  let textB = 0;
  for (const [, bucket] of m.prefixes) for (const prefix of bucket) if (prefix.length === 12) textB = prefix.second;
  const chars = [...'0123456789abcdefghijklmnopqrstuvwxyz'].map(c => c.charCodeAt(0));
  const meet = (coefficients: number[][], targets: number[]): number[][] => {
    const left = new Map<string, number[]>();
    for (const a of chars)
      for (const b of chars)
        for (const c of chars) {
          const key = targets
            .map(
              (target, k) =>
                (target -
                  imul(a, coefficients[k]![0]!) -
                  imul(b, coefficients[k]![1]!) -
                  imul(c, coefficients[k]![2]!)) >>>
                0,
            )
            .join(',');
          left.set(key, [a, b, c]);
        }
    const solutions: number[][] = [];
    for (const d of chars)
      for (const e of chars)
        for (const f of chars) {
          const key = coefficients.map(co => (imul(d, co[3]!) + imul(e, co[4]!) + imul(f, co[5]!)) >>> 0).join(',');
          const l = left.get(key);
          if (l) solutions.push([...l, d, e, f]);
        }
    return solutions;
  };
  // Whichever wide anchor is the little-endian one, one stage-1 equation on characters 1..6 (bytes 0,2,4..: base^(11-2i)).
  for (const target of wide) {
    for (const first of meet([[0, 1, 2, 3, 4, 5].map(i => pw(A, 11 - 2 * i))], [target])) {
      let restA = textA;
      let restB = textB;
      for (let index = 0; index < 6; index++) {
        restA = (restA - imul(first[index]!, pw(A, 11 - index))) >>> 0;
        restB = (restB - imul(first[index]!, pw(B, 11 - index))) >>> 0;
      }
      const rest = meet(
        [[0, 1, 2, 3, 4, 5].map(i => pw(A, 5 - i)), [0, 1, 2, 3, 4, 5].map(i => pw(B, 5 - i))],
        [restA, restB],
      );
      if (rest.length > 0) return String.fromCharCode(...first, ...rest[0]!);
    }
  }
  return undefined;
}

/** Every entry the matcher holds (an object with a `digest`), wherever it keeps it. */
function entriesOf(root: unknown): Record<string, unknown>[] {
  const seen = new Set<object>();
  const found: Record<string, unknown>[] = [];
  const walk = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || seen.has(value) || ArrayBuffer.isView(value)) return;
    seen.add(value);
    if ('digest' in value) found.push(value as Record<string, unknown>);
    for (const held of value instanceof Map ? value.values() : Object.values(value)) walk(held);
  };
  walk(root);
  return found;
}

describe('round 2 B1: no digest of a PART of a value exists, so the search cannot be split into a sum', () => {
  // Plain, UTF-8-only (non-ASCII), multi-line (forms) and short values: every spelling a value can rest as.
  const values = new Map([
    ['ASCII', 'Qv7#pLm2xR9!kT4zAbCdEf01'],
    ['WIDE', 'ключ-🔐-secret-value-0123456789'],
    ['LINES', 'a\r\nb-line-two-of-the-key-AAAA\nc-line-three\n'],
    ['SHORT', 'pin-4321'],
    ['QUOTED', 'say "hello" to C:\\key-0123456789'],
  ]);

  it('every entry holds exactly ONE Buffer, its full digest', async () => {
    const entries = entriesOf(await KeyedMatcher.build(values));
    expect(entries.length).toBeGreaterThanOrEqual(values.size);
    for (const entry of entries) {
      const buffers = Object.values(entry).filter(held => ArrayBuffer.isView(held));
      expect(buffers).toHaveLength(1);
      expect(Object.keys(entry).sort()).toEqual(['chars', 'digest', 'form', 'inText', 'length', 'names']);
    }
  });

  it('no Buffer anywhere in the matcher is a digest of the first 12 characters of a value', async () => {
    const m = await KeyedMatcher.build(values);
    const digests = new Set<string>();
    const walk = (value: unknown, seen = new Set<object>()): void => {
      if (typeof value !== 'object' || value === null || seen.has(value)) return;
      seen.add(value);
      if (Buffer.isBuffer(value)) digests.add(value.toString('hex'));
      else for (const held of value instanceof Map ? value.values() : Object.values(value)) walk(held, seen);
    };
    walk(m);
    // The per-value digests are the only ones: one per entry, so a head digest would make the count exceed the entries.
    expect(digests.size).toBe(entriesOf(m).length);
  });
});

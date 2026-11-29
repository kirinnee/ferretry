import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { judgeConfigKey, judgeConfigListing } from '../../../host/permissions.ts';

const encode = (text: string) => new TextEncoder().encode(text);

// Every way a filter name can be spelled to hide from, or split, a line- or `=`-based reader.
const ATOMS = [
  '',
  'a',
  'A',
  '\u2028',
  '\u2029',
  '\u0085',
  '\r',
  '\n',
  '\t',
  '\v',
  '\f',
  '\0',
  ' ',
  '\u00a0',
  '"',
  "'",
  '\\',
  '=',
  '.',
  '..',
  '-',
  '_',
  '\u00e9',
  '\ufb01',
  '\u212a',
  '\u{1f600}',
  '\ufffd',
  '\u200b',
  '\ufeff',
];
const SAFE_NAME = /^[A-Za-z0-9_.-]+$/u;

function* names(): Generator<string> {
  for (const a of ATOMS) {
    yield a;
    for (const b of ATOMS) {
      yield a + b;
      for (const c of ATOMS) yield a + 'x' + b + c;
    }
  }
}

describe('SEC-K1b r3: the read-pin config listing is parsed by one total, fail-closed function', () => {
  test('every generated hostile filter name is either exactly neutralised by its own name or refused', () => {
    let refused = 0;
    let driven = 0;
    for (const name of names())
      for (const variable of ['clean', 'smudge', 'process', 'required', '']) {
        const verdict = judgeConfigKey(`filter.${name}.${variable}`);
        // A filter key is never "nothing to do": it names a driver or it refuses.
        expect(verdict.kind).not.toBe('other');
        if (verdict.kind === 'driver') {
          driven += 1;
          // Neutralised by exactly the name Git would look the driver up under, and only for a safe spelling.
          expect(verdict.name).toBe(name);
          expect(SAFE_NAME.test(name)).toBe(true);
          expect(variable).not.toBe('');
        } else refused += 1;
      }
    expect(driven).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });

  test('the named hostile cases each refuse', () => {
    for (const key of [
      'filter..clean',
      'filter.\u2028.clean',
      'filter.a\u2028b.clean',
      'filter.a\u2029b.clean',
      'filter.a\u0085b.clean',
      'filter.a\rb.clean',
      'filter.a\nb.clean',
      'filter.a\tb.clean',
      'filter.a\0b.clean',
      'filter.a b.clean',
      'filter.a"b.clean',
      'filter.a=b.clean',
      'filter.a=.clean',
      'filter.=a.clean',
      'filter.\u00e9.clean',
      'filter.a.clean\n',
      'filter.a.clean\u2028',
      'filter.a.',
      'filter.',
      'filter.clean',
      'FILTER.a.clean',
      'Filter.a.clean',
      '\uff46ilter.a.clean',
      '\ufb01lter.a.clean',
      '',
    ])
      expect(judgeConfigKey(key).kind, JSON.stringify(key)).toBe('refused');
  });

  test('a key that names no filter is nothing to do, and a safe filter key names its driver', () => {
    for (const key of [
      'core.bare',
      'user.name',
      'remote.origin.url',
      'diff.a.textconv',
      'filters.a.clean',
      'xfilter.a.clean',
    ])
      expect(judgeConfigKey(key).kind, key).toBe('other');
    expect(judgeConfigKey('filter.lfs.clean')).toEqual({ kind: 'driver', name: 'lfs' });
    expect(judgeConfigKey('filter.lfs-2.x.process')).toEqual({ kind: 'driver', name: 'lfs-2.x' });
    expect(judgeConfigKey('filter.A_b.smudge')).toEqual({ kind: 'driver', name: 'A_b' });
  });

  test('a listing is NUL-terminated keys: names with line terminators cannot split or hide a key', () => {
    expect(judgeConfigListing(encode(''))).toEqual([]);
    expect(judgeConfigListing(encode('core.bare\0filter.a.clean\0filter.b.clean\0filter.a.smudge\0'))).toEqual([
      'a',
      'b',
    ]);
    for (const bad of [
      'core.bare\0filter..clean\0',
      'core.bare\0filter.a\u2028b.clean\0',
      'core.bare\0filter.a\u2029b.clean\0',
      'core.bare\0filter.a\nb.clean\0',
      'core.bare\0filter.a\rb.clean\0',
      'filter.a\0b.clean\0',
      'core.bare\0\0filter.a.clean\0',
      'core.bare\0filter.a.clean',
      'core.bare',
    ])
      expect(judgeConfigListing(encode(bad)), JSON.stringify(bad)).toBeUndefined();
    // Not well-formed UTF-8: a name whose bytes cannot be read faithfully is never trusted.
    expect(
      judgeConfigListing(Uint8Array.from([0x66, 0x69, 0x6c, 0x74, 0x65, 0x72, 0x2e, 0xff, 0x2e, 0x63, 0x00])),
    ).toBeUndefined();
  });

  test('the listing parse has no skip branch: no `continue` anywhere in the key judge, listing judge or readGitArguments', () => {
    const source = readFileSync(new URL('../../../host/permissions.ts', import.meta.url), 'utf8');
    const start = source.indexOf('export function judgeConfigKey');
    const end = source.indexOf('/**\n * Whether `program` is declared');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(source.slice(start, end)).not.toMatch(/\bcontinue\b/u);
  });
});

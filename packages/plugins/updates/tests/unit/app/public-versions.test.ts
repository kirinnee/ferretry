import { afterEach, describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { buildName, cameOut } from '../../../app/lib/build-words.ts';
import { bundledPublicVersions, newPublicVersions, parsePublicVersions } from '../../../app/lib/public-versions.ts';

const LIST = [
  '69.3 | - | A third thing',
  '69.2 | 2026-12-31T16:00-08:00 | A second thing | with a bar',
  '69.1 | 2026-12-31T14:27-08:00 | A first thing',
  '',
].join('\n');

describe('the public versions', () => {
  test('the file of this repository: every line is read, newest first, and only the first may be not out yet', async () => {
    const text = await Bun.file(resolve(import.meta.dir, '../../../../../../config/public-versions.txt')).text();
    const versions = parsePublicVersions(text, 0);
    expect(versions.length).toBeGreaterThan(0);
    expect(versions).toHaveLength(text.trimEnd().split('\n').length);
    expect(versions.slice(1).filter(version => version.at === undefined)).toEqual([]);
    const order = versions.map(version => version.number.split('.').map(Number) as [number, number]);
    const sorted = [...order].sort(([a, b], [c, d]) => c - a || d - b);
    expect(order).toEqual(sorted);
    expect(new Set(versions.map(version => version.number)).size).toBe(versions.length);
  });

  test('the first line is the build that carries the list, so its time is the build’s own', () => {
    expect(parsePublicVersions(LIST, 1_798_790_000)).toEqual([
      { number: '69.3', at: new Date(1_798_790_000_000).toISOString(), title: 'A third thing' },
      { number: '69.2', at: '2027-01-01T00:00:00.000Z', title: 'A second thing | with a bar' },
      { number: '69.1', at: '2026-12-31T22:27:00.000Z', title: 'A first thing' },
    ]);
    expect(parsePublicVersions(LIST, 0)[0]).toEqual({ number: '69.3', title: 'A third thing' });
    expect(parsePublicVersions('no line of it\n', 0)).toEqual([]);
  });

  test('a device has seen none at its first look at them, and then only what came after', () => {
    const versions = parsePublicVersions(LIST, 0);
    expect([...newPublicVersions(versions, null)]).toEqual([]);
    expect([...newPublicVersions(versions, '4.297.4')]).toEqual(['69.3', '69.2', '69.1']);
    expect([...newPublicVersions(versions, '69.1')]).toEqual(['69.3', '69.2']);
    expect([...newPublicVersions(versions, '69.3')]).toEqual([]);
  });

  const host = globalThis as { __FY_PUBLIC_VERSIONS__?: unknown };
  afterEach(() => {
    delete host.__FY_PUBLIC_VERSIONS__;
  });
  test('a build that stamped none has none', () => {
    expect(bundledPublicVersions()).toEqual([]);
    host.__FY_PUBLIC_VERSIONS__ = LIST;
    expect(bundledPublicVersions().map(version => version.number)).toEqual(['69.3', '69.2', '69.1']);
  });

  test('the words: a number before the release number, and a time only where one is known', () => {
    expect(buildName('5.0.0', { number: '69.3' })).toBe('Ferretry 69.3');
    expect(buildName('5.0.0', undefined)).toBe('Ferretry 5.0.0');
    expect(cameOut({ at: '2027-01-01T00:00:00.000Z' })).toMatch(/^Came out \S.*\.$/u);
    expect(cameOut({ number: '69.3' })).toBeUndefined();
  });
});

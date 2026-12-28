import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  ACCEPTED_HOSTED_APP_ORIGINS,
  acceptedHostedAppOrigins,
  ALSO_ACCEPTED_HOSTED_APP_ORIGINS,
  HOSTED_APP_ORIGIN,
  isAcceptedHostedAppOrigin,
  servedAddressWords,
} from '../../../contract/hosted-app.ts';

const MAIN = 'https://main.example.test';
const SECOND = 'https://second.example.test';

describe('the addresses a build accepts (one main address, a list of others)', () => {
  test('today the list is empty and the build accepts exactly its main address', () => {
    expect(ALSO_ACCEPTED_HOSTED_APP_ORIGINS).toEqual([]);
    expect(ACCEPTED_HOSTED_APP_ORIGINS).toEqual([HOSTED_APP_ORIGIN]);
  });

  test('every entry of the REAL list is a plain https origin (a bad one would be dropped, and so never checked)', () => {
    for (const entry of ALSO_ACCEPTED_HOSTED_APP_ORIGINS) {
      expect(acceptedHostedAppOrigins(MAIN, [entry])).toEqual([MAIN, entry]);
      expect(new URL(entry).origin).toBe(entry);
    }
    expect(ACCEPTED_HOSTED_APP_ORIGINS).toHaveLength(new Set(ACCEPTED_HOSTED_APP_ORIGINS).size);
  });

  test('the main address comes first, then each other address once', () => {
    expect(acceptedHostedAppOrigins(MAIN, [SECOND])).toEqual([MAIN, SECOND]);
    expect(acceptedHostedAppOrigins(MAIN, [SECOND, MAIN, SECOND, `${SECOND}/`])).toEqual([MAIN, SECOND]);
  });

  test('an entry that is not a plain https origin is dropped, never trusted', () => {
    for (const bad of [
      'http://x.example.test',
      `${SECOND}/path`,
      `${SECOND}?x=1`,
      'https://u:p@x.example.test',
      'x',
      '',
    ])
      expect(acceptedHostedAppOrigins(MAIN, [bad])).toEqual([MAIN]);
  });

  test('a second address is accepted, a THIRD is not', () => {
    const accepted = acceptedHostedAppOrigins(MAIN, [SECOND]);
    expect(isAcceptedHostedAppOrigin(MAIN, accepted)).toBe(true);
    expect(isAcceptedHostedAppOrigin(SECOND, accepted)).toBe(true);
    expect(isAcceptedHostedAppOrigin('https://third.example.test', accepted)).toBe(false);
  });

  test('the sentence names every accepted address', () => {
    expect(servedAddressWords([MAIN])).toBe(MAIN);
    expect(servedAddressWords([MAIN, SECOND])).toBe(`${MAIN} or ${SECOND}`);
  });
});

/**
 * RED WITHOUT THE GUARD: a place that ACCEPTS an address and knows only the main one refuses the second address for ever. The
 * ways that has been written are `[HOSTED_APP_ORIGIN]` as a list of allowed origins and `originOf(HOSTED_APP_ORIGIN)` as the set of
 * app pages; the accepting places (Access's host, Connections' browser origins, the Browsers' pairing-screen guard) ask the one
 * accepted list instead. Links, notices and the catalog (which SAY an address) keep using the main one.
 */
describe('no accepting place knows only the main address', () => {
  const root = join(import.meta.dir, '../../../../../../packages');
  const sources = [...new Bun.Glob('**/*.{ts,tsx}').scanSync({ cwd: root, absolute: true })].filter(
    file => !/\/(node_modules|tests|testing|dist|generated)\//u.test(file) && !/\.test\./u.test(file),
  );

  test('the sources are found', () => {
    expect(sources.length).toBeGreaterThan(500);
  });

  test('none lists the main address alone as what is allowed, or reads only it as the app page', () => {
    const offenders = sources.flatMap(file =>
      readFileSync(file, 'utf8')
        .split('\n')
        .map((line, index) => ({ line, at: `${relative(root, file)}:${index + 1}` }))
        .filter(({ line }) => /\[\s*HOSTED_APP_ORIGIN\s*\]|originOf\(\s*HOSTED_APP_ORIGIN\s*\)/u.test(line))
        .map(({ at }) => at),
    );
    expect(offenders).toEqual([]);
  });
});

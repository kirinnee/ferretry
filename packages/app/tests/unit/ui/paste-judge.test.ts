import { describe, expect, it } from 'bun:test';
import { judgePaste, stateOfLink } from '../../../src/ui/paste-judge.ts';

const LINK = 'https://claude.example.test/oauth/authorize?code=true&state=mine';
const ADDRESS_LINK = 'https://auth.example.test/oauth/authorize?response_type=code&state=mine';

describe('judgePaste', () => {
  it('reads the state of a link, and nothing from one without', () => {
    expect(stateOfLink(LINK)).toBe('mine');
    expect(stateOfLink('https://x.example.test/a')).toBeUndefined();
    expect(stateOfLink('not an address')).toBeUndefined();
    expect(stateOfLink(undefined)).toBeUndefined();
  });

  it('takes a whole code made for this link', () => {
    expect(judgePaste('code', ' abc123#mine \n', LINK).kind).toBe('whole');
  });

  it('says a half code is not whole, and never repeats it', () => {
    const half = judgePaste('code', 'abc123', LINK);
    expect(half.kind).toBe('not-whole');
    expect(JSON.stringify(half)).not.toContain('abc123');
    expect(judgePaste('code', 'abc#', LINK).kind).toBe('not-whole');
    expect(judgePaste('code', 'a b#mine', LINK).kind).toBe('not-whole');
    expect(judgePaste('code', 'a#b#mine', LINK).kind).toBe('not-whole');
  });

  it('refuses a code of an earlier link, so it is not sent', () => {
    expect(judgePaste('code', 'abc123#before', LINK).kind).toBe('old');
  });

  it('judges by shape alone when the link has no state', () => {
    expect(judgePaste('code', 'abc#xyz', 'https://x.example.test/a').kind).toBe('whole');
  });

  it('takes a whole address with the state of this link', () => {
    expect(judgePaste('address', 'http://localhost:1455/auth/callback?code=c1&state=mine', ADDRESS_LINK).kind).toBe(
      'whole',
    );
  });

  it('refuses a half address, an address of an earlier link, and anything that is not an address', () => {
    expect(judgePaste('address', 'http://localhost:1455/auth/callback', ADDRESS_LINK).kind).toBe('not-whole');
    expect(judgePaste('address', 'localhost:1455', ADDRESS_LINK).kind).toBe('not-whole');
    expect(judgePaste('address', 'ftp://localhost/?code=c&state=mine', ADDRESS_LINK).kind).toBe('not-whole');
    expect(judgePaste('address', 'http://localhost:1455/auth/callback?code=c1&state=before', ADDRESS_LINK).kind).toBe(
      'old',
    );
  });
});

describe('judgePaste, a code with nothing to compare', () => {
  it('takes one long whole word and refuses a short or spaced one', () => {
    expect(judgePaste('token', ' 4/0-made-up-1 ', 'https://accounts.example.test/o?state=x').kind).toBe('whole');
    expect(judgePaste('token', '4/0A', undefined).kind).toBe('not-whole');
    expect(judgePaste('token', '4/0-made up-1', undefined).kind).toBe('not-whole');
  });
});

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { appendScreenText, readSignInScreen } from '../../daemon/lib/sign-in-screen.ts';

/** The bytes agy 1.5.26 really wrote under a pseudo-terminal 1000 columns wide (state and challenge made fixed). */
const RAW = readFileSync(new URL('../fixtures/agy-1.5.26-signin.raw', import.meta.url), 'latin1');
const AFTER_MENU = RAW.indexOf('Signing in');

const feed = (text: string, size: number): string => {
  let tail = '';
  for (let at = 0; at < text.length; at += size) tail = appendScreenText(tail, text.slice(at, at + size));
  return tail;
};

describe('agy 1.5.26 first-run screens', () => {
  test('the real menu is read as the menu with Google OAuth selected, whatever size the chunks arrive in', () => {
    expect(AFTER_MENU).toBeGreaterThan(0);
    for (const size of [1, 7, 64, 4096]) {
      expect(readSignInScreen(feed(RAW.slice(0, AFTER_MENU), size))).toEqual({ kind: 'menu' });
    }
  });
  test('the real link screen yields Google’s one sign-in link, through the hyperlink escapes', () => {
    for (const size of [1, 13, 512, 100000]) {
      const seen = readSignInScreen(feed(RAW, size));
      expect(seen.kind).toBe('link');
      if (seen.kind !== 'link') throw new Error('no link');
      const url = new URL(seen.url);
      expect(url.hostname).toBe('accounts.google.com');
      expect(url.searchParams.get('redirect_uri')).toBe('https://antigravity.google/oauth-callback');
      expect(url.searchParams.get('state')).toBe('FIXEDSTATE');
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    }
  });
  test('the idle prompt is signed in, and beats an older menu', () => {
    const tail = appendScreenText(
      appendScreenText('', 'Select login method:\r\n > 1. Google OAuth\r\n'),
      '\u001b[2J Describe your next engineering task here...\r\n',
    );
    expect(readSignInScreen(tail)).toEqual({ kind: 'signed-in' });
  });
  test('a menu that is not the one read is "changed", never pressed', () => {
    expect(
      readSignInScreen('Select login method:\r\n > 1. Use a Google Cloud project\r\n  2. Google OAuth\r\n'),
    ).toEqual({
      kind: 'menu-changed',
    });
  });
  test('a link on any other host, or a link inside prose, is not published', () => {
    expect(readSignInScreen('https://evil.example/o/oauth2/auth?client_id=1\r\n')).toEqual({ kind: 'unknown' });
    expect(readSignInScreen('https://accounts.google.com.evil.example/o/oauth2/auth?x=1\r\n')).toEqual({
      kind: 'unknown',
    });
    expect(readSignInScreen('visit https://accounts.google.com/o/oauth2/auth?x=1 now\r\n')).toEqual({
      kind: 'unknown',
    });
  });
  test('output of a screen it does not know is unknown, and the tail stays bounded', () => {
    expect(readSignInScreen('Something else entirely')).toEqual({ kind: 'unknown' });
    expect(appendScreenText('', 'x'.repeat(100_000)).length).toBeLessThanOrEqual(16_384);
  });
});

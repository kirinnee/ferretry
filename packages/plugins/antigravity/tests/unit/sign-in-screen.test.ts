import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { appendScreenText, readSignInScreen } from '../../daemon/lib/sign-in-screen.ts';

/** The bytes agy 1.5.32 really wrote under a pseudo-terminal 1000 columns wide (state and challenge made fixed). */
const RAW = readFileSync(new URL('../fixtures/agy-1.5.32-signin.raw', import.meta.url), 'latin1');
const AFTER_MENU = RAW.indexOf('Your browser should open');

const feed = (text: string, size: number): string => {
  let tail = '';
  for (let at = 0; at < text.length; at += size) tail = appendScreenText(tail, text.slice(at, at + size));
  return tail;
};

describe('agy 1.5.32 first-run screens', () => {
  test('the real menu is read as the menu with Continue with Google selected, whatever size the chunks arrive in', () => {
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
      appendScreenText('', 'Select login method:\r\n > 1. Continue with Google\r\n'),
      '\u001b[2J Describe your next engineering task here...\r\n',
    );
    expect(readSignInScreen(tail)).toEqual({ kind: 'signed-in' });
  });
  test('the 1.5.32 idle pane of a signed-in agy (empty prompt box, status line) is signed in', () => {
    const pane =
      '\u001b[2J ──────────\r\n >\r\n ──────────\r\n ? for shortcuts                                       Gemini 4 Neon · high\r\n';
    expect(readSignInScreen(pane)).toEqual({ kind: 'signed-in' });
    expect(
      readSignInScreen('Select login method:\r\n > 1. Continue with Google\r\n ? for shortcuts today\r\n'),
    ).toEqual({
      kind: 'menu',
    });
  });
  test('the screens agy 1.5.32 draws once it is signed in and has more to ask (colour scheme, folder trust) are signed in, not a 90 s wait', () => {
    expect(
      readSignInScreen('Welcome to Antigravity CLI!\r\nChoose your color scheme:        ╭──────╮\r\n  > terminal\r\n'),
    ).toEqual({ kind: 'signed-in' });
    expect(
      readSignInScreen(
        'Accessing workspace:\r\n/some/folder\r\nDo you trust the contents of this project?\r\n> Yes, I trust this folder\r\n',
      ),
    ).toEqual({ kind: 'signed-in' });
    // Prose that merely contains the words is not a screen.
    expect(readSignInScreen('please Do you trust the contents of this project? maybe\r\n')).toEqual({
      kind: 'unknown',
    });
  });
  test('a menu that is not the one read is "changed", never pressed', () => {
    expect(
      readSignInScreen('Select login method:\r\n > 1. Use enterprise SSO\r\n  2. Continue with Google\r\n'),
    ).toEqual({
      kind: 'menu-changed',
    });
  });
  test('the 1.5.26 menu wording is not the one read: it is "changed", never pressed', () => {
    expect(
      readSignInScreen('Select login method:\r\n > 1. Google OAuth\r\n  2. Use a Google Cloud project\r\n'),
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

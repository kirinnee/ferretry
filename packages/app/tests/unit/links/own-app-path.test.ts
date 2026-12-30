import { describe, expect, it } from 'bun:test';
import { ownAppComputer } from '../../../src/links/own-app-path.ts';

describe('a path of this app in somebody’s words', () => {
  it.each([
    ['/d/fy_daemon_AbC-1/settings/logins/logins', 'fy_daemon_AbC-1'],
    ['/d/x/settings/warden', 'x'],
    ['/d/x', 'x'],
    ['/d/x/', 'x'],
    ['/d/x/ferrets/zoe/chat?task=F12&tab=spec', 'x'],
    ['/d/x/settings/warden#box', 'x'],
  ])('names the computer of %s', (href, computer) => {
    expect(ownAppComputer(href)).toBe(computer);
  });

  it.each([
    ['another site', '//evil.test/d/x/y'],
    ['an address with a scheme', 'https://app.test/d/x/y'],
    ['a path that is not a computer’s', '/elsewhere/d/x'],
    ['a relative path', 'd/x/y'],
    ['no computer', '/d/'],
    ['a backslash', '/d/x\\..\\pair'],
    ['an encoded slash', '/d/x%2f..%2fpair'],
    ['an encoded backslash', '/d/x%5c/y'],
    ['an encoded dot', '/d/x/%2e%2e/pair'],
    ['a dot part', '/d/x/../../pair'],
    ['a dot part at the end', '/d/x/settings/..'],
    ['an empty part', '/d/x//pair'],
    ['a computer with a stranger’s letters', '/d/x y/settings'],
  ])('names none for %s', (_name, href) => {
    expect(ownAppComputer(href)).toBeUndefined();
  });
});

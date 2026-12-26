import { describe, expect, it } from 'bun:test';
import { settledLogins } from '../../../app/lib/settled-logins.ts';
import { login, loginList } from '../cli/fakes.ts';

const status = (word: string) => ({ ...login().status, word });
const one = (word: string, signInCounter?: number) =>
  loginList(login({ id: 'a', status: status(word), signInCounter }));
const word = (read: ReturnType<typeof settledLogins>): string | undefined => read.list.logins[0]?.status.word;

describe('a login that is being checked', () => {
  it('keeps the status from before the check, for every card of the same computer', () => {
    const store = {};
    expect(settledLogins(store, one('needs_sign_in', 1)).checking.size).toBe(0);
    const during = settledLogins(store, one('checking', 1));
    expect([word(during), [...during.checking], [...during.unsure]]).toEqual(['needs_sign_in', ['a'], []]);
    expect(word(settledLogins(store, one('ready', 1)))).toBe('ready');
    expect(word(settledLogins(store, one('checking', 1)))).toBe('ready');
  });

  it('is unsure when nothing was known, and not when it was signed in since', () => {
    const store = {};
    expect([...settledLogins(store, one('checking', 1)).unsure]).toEqual(['a']);
    settledLogins(store, one('needs_sign_in', 1));
    const after = settledLogins(store, one('checking', 2));
    expect([word(after), [...after.unsure]]).toEqual(['checking', []]);
    // Another computer knows nothing of it.
    expect([...settledLogins({}, one('checking', 2)).unsure]).toEqual(['a']);
  });
});

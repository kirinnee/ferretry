/** The sign-in card's words and address reading (`app/lib/sign-in-card.ts`): pure, with made-up addresses only. */
import { describe, expect, it } from 'bun:test';
import {
  addressView,
  neverSeesWords,
  originFor,
  pressedWords,
  savingTimeOver,
  stepWords,
  stoppedWords,
  wrongWords,
} from '../../../app/lib/sign-in-card.ts';

const A = 'https://login.example.com';
const row = (kind: string, state: 'done' | 'now' | 'next', problem?: 'refused' | 'too_old' | 'saved_unusable') =>
  ({ origin: A, kind, state, ...(problem === undefined ? {} : { problem }) }) as never;

describe('the address, as the card draws it', () => {
  it('should break only after a dot and keep every part whole, with the port on the last one', () => {
    const view = addressView('https://sign-in.accounts.example.com:8443');
    expect(view.parts.map(part => part.text)).toEqual(['sign-in.', 'accounts.', 'example.', 'com:8443']);
    expect(new Set(addressView('https://a.a.a.example.com').parts.map(part => part.upTo)).size).toBe(5);
    expect(view.text).toBe('sign-in.accounts.example.com:8443');
    expect(view.secure).toBe(true);
    expect(view.ascii).toBeUndefined();
  });

  it('should read an xn-- name as its letters and keep the xn-- form, and leave a bad one alone', () => {
    const idn = addressView('https://xn--bcher-kva.example.com');
    expect(idn.text).toBe('bücher.example.com');
    expect(idn.ascii).toBe('xn--bcher-kva.example.com');
    expect(addressView('https://xn--zz--.example.com').text).toContain('xn--zz--.example.com');
  });

  it('should read a name of near and far letters back as it was written', () => {
    // The browser writes the `xn--` form; the card must read it back to the very same letters.
    for (const name of ['büro日本', 'ü😀', '例え-テスト'])
      expect(addressView(new URL(`https://${name}.example.com`).origin).text).toBe(`${name}.example.com`);
  });

  it('should not call http secure, and never throw on text that is no address', () => {
    expect(addressView('http://localhost:3000').secure).toBe(false);
    expect(addressView('https://login.example.com').longPart).toBe(false);
    expect(addressView('https://a-very-long-name-for-a-made-up-service-host.example.com').longPart).toBe(true);
    expect(addressView('not an address').parts.map(part => part.text)).toEqual(['not an address']);
  });
});

describe('what Stop says', () => {
  it('should name what was typed and what was not, from the rows', () => {
    expect(stoppedWords({ steps: [row('username', 'done'), row('password', 'now')] })).toBe(
      'Stopped. Your username was typed there; the password was not.',
    );
    expect(stoppedWords({ steps: [row('login', 'done'), row('code', 'now')] })).toBe(
      'Stopped. Your username and password were typed there; the code was not.',
    );
    expect(stoppedWords({ steps: [row('login', 'done'), row('phone', 'now')] })).toBe(
      'Stopped. Your username and password were typed there.',
    );
    expect(stoppedWords({ steps: [row('username', 'now')] })).toBe('Stopped. Nothing was typed.');
  });

  it('should count a step the site refused as typed', () => {
    expect(stoppedWords({ steps: [row('password', 'now', 'refused')] })).toBe(
      'Stopped. Your password was typed there.',
    );
  });

  it('should not count a step as typed when the saved account could not be used', () => {
    expect(stoppedWords({ steps: [row('password', 'now', 'saved_unusable')] })).toBe('Stopped. Nothing was typed.');
  });
});

describe('the rest of the words', () => {
  it('should word each way a step goes wrong, and nothing otherwise', () => {
    expect(wrongWords({ steps: [row('password', 'now', 'refused')] })).toBe(
      'The site did not take the password. Type it again.',
    );
    expect(wrongWords({ steps: [row('code', 'now', 'too_old')] })).toBe('This code was too old. Type a new one.');
    expect(wrongWords({ steps: [row('password', 'now')], changed: true })).toBe(
      'The site has changed. Ferretry asks step by step now. Nothing more was typed.',
    );
    expect(wrongWords({ steps: [row('password', 'done', 'refused'), row('code', 'now')] })).toBeUndefined();
  });

  it('should number the step that is asked, and say "Signing in" while the machine types', () => {
    expect(stepWords({ mode: 'steps', phase: 'ask', steps: [row('username', 'done'), row('password', 'now')] })).toBe(
      'Step 2: password',
    );
    expect(stepWords({ mode: 'all', phase: 'ask', steps: [row('username', 'now'), row('code', 'next')] })).toBe(
      'All steps at once',
    );
    expect(stepWords({ mode: 'all', phase: 'ask', steps: [row('username', 'done'), row('code', 'now')] })).toBe(
      'Step 2: code',
    );
    expect(stepWords({ mode: 'steps', phase: 'typing', steps: [row('password', 'now')] })).toBe('Signing in');
    expect(stepWords({ mode: 'steps', phase: 'save', steps: [row('login', 'done')] })).toBe('Signed in');
  });

  it('should say a password and a code are not seen, and say nothing for a username', () => {
    expect(neverSeesWords('password', 'Hadi')).toBe('Hadi never sees your password.');
    expect(neverSeesWords('code', 'Hadi')).toBe('Hadi never sees your code.');
    expect(neverSeesWords('username', 'Hadi')).toBeUndefined();
  });

  it('should write a pressed button as text, and the time as over from the moment it is reached', () => {
    expect(pressedWords('Not now')).toBe('A ferret pressed "Not now" after your password.');
    expect(pressedWords(true)).toBe('A ferret pressed a button after your password.');
    expect(savingTimeOver('2026-12-27T00:10:00.000Z', Date.parse('2026-12-27T00:09:59.000Z'))).toBe(false);
    expect(savingTimeOver('2026-12-27T00:10:00.000Z', Date.parse('2026-12-27T00:10:00.000Z'))).toBe(true);
  });
});

describe('the address a box is drawn at', () => {
  const START = 'https://login.example.com';
  const AUTH = 'https://accounts.example.com';
  const at = (origin: string, kind: string, state: 'done' | 'now' | 'next') => ({ origin, kind, state }) as never;

  it('should be the first step still to do that takes the value, wherever it is', () => {
    const card = { start: START, steps: [at(START, 'username', 'done'), at(AUTH, 'password', 'now')] } as never;
    expect(originFor(card, 'password')).toBe(AUTH);
  });

  it('should be the step asked now when no open step takes that value, and where the sign-in began when none is asked', () => {
    const asked = { start: START, steps: [at(START, 'username', 'done'), at(AUTH, 'code', 'now')] } as never;
    expect(originFor(asked, 'password')).toBe(AUTH);
    expect(originFor(asked, undefined)).toBe(AUTH);
    const over = { start: START, steps: [at(AUTH, 'password', 'done')] } as never;
    expect(originFor(over, 'password')).toBe(START);
  });
});

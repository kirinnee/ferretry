import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { AntigravitySignInPanel, type AntigravitySignInApi } from '../../app/features/sign-in-panel.tsx';
import { SIGNED_IN_WORDS, wordsOf } from '../../app/features/sign-in-words.ts';
import type { AntigravitySignIn } from '../../contract/index.ts';

ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const EXPIRES = '2026-12-11T06:10:00.000Z' as never;
const URL_OUT = 'https://accounts.google.com/o/oauth2/auth?client_id=1&state=abc';
const settle = (): Promise<void> => interact(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
const text = (): string => view?.container.textContent ?? '';

/** An api whose state the test moves by hand, and that records what the panel asked. */
function fakeApi(first: AntigravitySignIn) {
  const calls: string[] = [];
  const codes: string[] = [];
  let state = first;
  const api: AntigravitySignInApi = {
    read: async () => state,
    start: async () => {
      calls.push('start');
      state = { state: 'starting', expiresAt: EXPIRES };
      return state;
    },
    submit: async code => {
      codes.push(code);
      calls.push('submit');
      state = { state: 'starting', expiresAt: EXPIRES };
      return state;
    },
    cancel: async () => {
      calls.push('cancel');
      state = { state: 'idle' };
      return state;
    },
  };
  return { api, calls, codes, set: (next: AntigravitySignIn) => (state = next) };
}

describe('the Antigravity sign-in panel', () => {
  it('offers one button, from any device, and starts the daemon-driven sign-in on the press', async () => {
    const f = fakeApi({ state: 'idle' });
    view = await mount(<AntigravitySignInPanel api={f.api} />);
    await settle();
    expect(text()).toContain('No terminal needed');
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-antigravity-start]'), 'the start button').click(),
    );
    await settle();
    expect(f.calls).toEqual(['start']);
    expect(view?.container.querySelector('[data-antigravity-sign-in="starting"]')).not.toBeNull();
  });
  it('shows Google’s link and a masked code field, sends the one code, and empties the field at once', async () => {
    const f = fakeApi({ state: 'awaiting-code', expiresAt: EXPIRES, verificationUrl: URL_OUT });
    view = await mount(<AntigravitySignInPanel api={f.api} clock={() => 0} />);
    await settle();
    // Open is a real link (the href holds the address, no visible text does); Copy link is a button.
    expect(must(view.container.querySelector('[data-sign-in-open]'), 'Open').textContent).toBe('Open Google');
    expect(must(view.container.querySelector('[data-sign-in-open]'), 'Open').tagName).toBe('A');
    expect(view.container.textContent).not.toContain(URL_OUT);
    expect(must(view.container.querySelector('[data-sign-in-copy-link]'), 'Copy').textContent).toBe('Copy link');
    const input = must(view.container.querySelector<HTMLInputElement>('#antigravity-code'), 'the code field');
    expect(input.type).toBe('password');
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, ' 4/0AVeryPrivateCode ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-sign-in-check]'), 'the finish button').click(),
    );
    await settle();
    expect(f.codes).toEqual(['4/0AVeryPrivateCode']);
    // The code is in no attribute and no text of the page, and the field is empty.
    expect(view.container.innerHTML).not.toContain('4/0AVeryPrivateCode');
    expect(input.value).toBe('');
  });
  it('Cancel ends the sign-in', async () => {
    const f = fakeApi({ state: 'awaiting-code', expiresAt: EXPIRES, verificationUrl: URL_OUT });
    view = await mount(<AntigravitySignInPanel api={f.api} clock={() => 0} />);
    await settle();
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-antigravity-cancel]'), 'cancel').click(),
    );
    await settle();
    expect(f.calls).toEqual(['cancel']);
  });
  it('a sign-in nobody used ends QUIETLY, and a press on Copy link makes a new link and copies only that', async () => {
    const NEW_URL = 'https://accounts.google.com/o/oauth2/auth?client_id=1&state=new';
    const f = fakeApi({ state: 'awaiting-code', expiresAt: EXPIRES, verificationUrl: URL_OUT });
    let now = 0;
    f.api.start = async () => {
      f.calls.push('start');
      f.set({ state: 'awaiting-code', expiresAt: EXPIRES, verificationUrl: NEW_URL });
      return { state: 'awaiting-code', expiresAt: EXPIRES, verificationUrl: NEW_URL };
    };
    view = await mount(<AntigravitySignInPanel api={f.api} clock={() => now} pollMs={5} />);
    await settle();
    now = Date.parse(EXPIRES) + 1;
    f.set({ state: 'failed', reason: 'The sign-in ran out of time', remedy: 'Sign in again' });
    await settle();
    // No red line and no failed screen: the line is still there.
    expect(view.container.querySelector('[data-antigravity-problem]')).toBeNull();
    expect(view.container.querySelector('[data-antigravity-sign-in="awaiting-code"]')).not.toBeNull();
    expect(text()).not.toContain('ran out of time');
    await interact(() => must(view?.container.querySelector<HTMLElement>('[data-sign-in-copy-link]'), 'Copy').click());
    await settle();
    expect(f.calls).toEqual(['cancel', 'start']);
  });
  it('signed in offers starting a ferret and tells the page once', async () => {
    const f = fakeApi({ state: 'signed-in' });
    let told = 0;
    view = await mount(<AntigravitySignInPanel api={f.api} onSignedIn={() => (told += 1)} />);
    await settle();
    expect(text()).toContain(SIGNED_IN_WORDS);
    expect(text()).toContain('Start an Antigravity ferret to use it');
    expect(text()).not.toContain('Ready');
    expect(told).toBe(1);
  });
  it('a failure says why and what to do, with Try again', async () => {
    const f = fakeApi({
      state: 'failed',
      reason: 'This Antigravity version changed its sign-in screen; sign in at a terminal',
      remedy: 'Sign in at a terminal on this machine: /pinned/antigravity',
    });
    view = await mount(<AntigravitySignInPanel api={f.api} />);
    await settle();
    expect(text()).toContain('changed its sign-in screen');
    expect(must(view.container.querySelector('[data-antigravity-start]'), 'try again').textContent).toBe('Try again');
  });
  it('a refused code says so and keeps the link, and every state has words', () => {
    expect(
      wordsOf({ state: 'awaiting-code', expiresAt: EXPIRES, verificationUrl: URL_OUT, lastCode: 'rejected' }),
    ).toContain('did not take that code');
    for (const state of [{ state: 'idle' }, { state: 'starting', expiresAt: EXPIRES }, { state: 'signed-in' }] as const)
      expect(wordsOf(state).length).toBeGreaterThan(10);
  });
});

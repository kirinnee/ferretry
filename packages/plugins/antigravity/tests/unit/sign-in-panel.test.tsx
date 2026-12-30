import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { AntigravitySignInPanel, type AntigravitySignInApi } from '../../app/features/sign-in-panel.tsx';
import { SIGNED_IN_WORDS, wordsOf } from '../../app/features/sign-in-words.ts';
import type { AntigravitySignIn, AntigravityUsage } from '../../contract/index.ts';
import { refillWords } from '../../app/features/usage-lines.tsx';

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
      state = { state: 'confirming', expiresAt: EXPIRES };
      return state;
    },
    cancel: async () => {
      calls.push('cancel');
      state = { state: 'idle' };
      return state;
    },
    usage: async () => ({ state: 'unavailable' as const, reason: 'Antigravity did not answer.' }),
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
    // Never an empty box, nor the first line again: the code was taken, and Cancel is still there.
    expect(text()).toContain('Got it. Asking Google, this usually takes a few seconds.');
    expect(view.container.querySelector('[data-sent-value]')).not.toBeNull();
    expect(view.container.querySelector('[data-sign-in-open]')).toBeNull();
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-antigravity-cancel]'), 'cancel').click(),
    );
    await settle();
    expect(f.calls).toEqual(['submit', 'cancel']);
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

describe('what is left, under the sign-in', () => {
  const NOW = Date.parse('2027-01-01T00:00:00Z');
  const usageOf = (usage: AntigravityUsage) => {
    const f = fakeApi({ state: 'idle' });
    f.api.usage = async () => usage;
    return f;
  };
  const READ: AntigravityUsage = {
    state: 'read',
    groups: [
      {
        name: 'Gemini Models',
        windows: [
          {
            window: 'weekly',
            name: 'Weekly Limit Remaining',
            left: 0.42,
            resetAt: NOW + 3 * 86_400_000 + 4 * 3_600_000,
          },
          { window: '5h', name: 'Five Hour Limit Remaining', left: 0.42, resetAt: NOW + 100 * 60_000 },
        ],
      },
      {
        name: 'Claude and GPT models',
        windows: [
          { window: 'weekly', name: 'Weekly Limit Remaining', left: 1 },
          { window: 'monthly', name: 'Monthly Limit Remaining', left: 0.07 },
        ],
      },
    ],
  };

  it('shows both groups, each on its own line with its windows, the 5 h first, in the words of Claude’s rows', async () => {
    const f = usageOf(READ);
    view = await mount(<AntigravitySignInPanel api={f.api} clock={() => NOW} />);
    await settle();
    const groups = [...(view.container.querySelectorAll('[data-antigravity-group]') ?? [])];
    expect(groups.map(group => group.getAttribute('data-antigravity-group'))).toEqual([
      'Gemini Models',
      'Claude and GPT models',
    ]);
    expect(groups[0]?.textContent).toContain('5 h');
    expect(groups[0]?.textContent).toContain('42% left');
    expect(groups[0]?.textContent).toContain('refills in 1 h 40 min');
    expect(groups[0]?.textContent).toContain('refills in 3 d 4 h');
    expect((groups[0]?.textContent ?? '').indexOf('5 h')).toBeLessThan((groups[0]?.textContent ?? '').indexOf('Week'));
    // Nothing was used in the second group: no refill words. A window the build does not know keeps agy's own name.
    expect(groups[1]?.textContent).not.toContain('refills');
    expect(groups[1]?.textContent).toContain('Monthly Limit Remaining');
    expect(groups[1]?.textContent).toContain('7% left');
  });

  it('draws nothing for a number nobody read while no sign-in is done, and says so after one finished', async () => {
    const quiet = usageOf({ state: 'unavailable', reason: 'Antigravity did not answer.' });
    view = await mount(<AntigravitySignInPanel api={quiet.api} />);
    await settle();
    expect(view.container.querySelector('[data-antigravity-left]')).toBeNull();
    expect(view.container.querySelector('[data-antigravity-left-unread]')).toBeNull();
    await view.unmount();
    const done = usageOf({ state: 'unavailable', reason: 'Antigravity did not answer.' });
    done.set({ state: 'signed-in' });
    view = await mount(<AntigravitySignInPanel api={done.api} />);
    await settle();
    expect(view.container.querySelector('[data-antigravity-left-unread]')?.textContent).toContain('not known yet');
  });

  it('a read that fails draws nothing and breaks nothing', async () => {
    const f = fakeApi({ state: 'idle' });
    f.api.usage = async () => {
      throw new Error('no answer');
    };
    view = await mount(<AntigravitySignInPanel api={f.api} />);
    await settle();
    expect(view.container.querySelector('[data-antigravity-left]')).toBeNull();
    expect(text()).toContain('No terminal needed');
  });
});

describe('the refill words', () => {
  const NOW = 0;
  it('say minutes, hours and days the way the other rows do, and nothing when nothing refills', () => {
    expect(refillWords(undefined, NOW)).toBeUndefined();
    expect(refillWords(10_000, NOW)).toBe('refills now');
    expect(refillWords(40 * 60_000, NOW)).toBe('refills in 40 min');
    expect(refillWords(120 * 60_000, NOW)).toBe('refills in 2 h');
    expect(refillWords(5 * 86_400_000, NOW)).toBe('refills in 5 d');
    expect(refillWords(-1, NOW)).toBe('refills now');
  });
});

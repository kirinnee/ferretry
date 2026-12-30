/** The sign-in of ONE own account: the flow asks and starts Kiro for that account, moves no setting, and its card tells nothing of another one. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { KiroAccountSignIn } from '../../app/features/account-sign-in.tsx';
import type { KiroSignInApi } from '../../app/features/sign-in-panel.tsx';
import type { KiroSignInFlowView, KiroSignInView } from '../../contract/index.ts';
import { CODE, LINKS, signInWorld } from '../support/sign-in-world.ts';

ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

describe('the flow for an own account', () => {
  it('asks and starts Kiro for that account alone, and turns no setting on or back', async () => {
    const w = signInWorld();
    await w.start('google', 'phone', 'work');
    await w.pass(2_000);
    expect(w.flow.view('phone')).toMatchObject({ state: 'awaiting-approval', userCode: CODE });
    expect(w.flow.accountFor('phone')).toBe('work');
    expect([w.flow.runsFor('work'), w.flow.runsFor('home'), w.flow.runsFor()]).toEqual([true, false, false]);
    w.signIn('yes');
    w.exit(0);
    await w.turn();
    expect(w.flow.view('phone')).toEqual({ state: 'signed-in' });
    expect(w.spends()).toBe('key');
    expect(w.log.filter(line => line.startsWith('ask')).every(line => line === 'ask work')).toBe(true);
    expect(w.log).toContain('spawn work');
    for (const never of ['press', 'take-back', 'noted', 'spawn', 'ask']) expect(w.log).not.toContain(never);
  });
  it('another device is told neither the account nor the code', async () => {
    const w = signInWorld();
    await w.start('google', 'phone', 'work');
    await w.pass(2_000);
    expect(w.flow.view('tablet')).toEqual({ state: 'elsewhere', expiresAt: expect.anything() });
    expect(w.flow.accountFor('tablet')).toBeUndefined();
  });
  it('signed in already: said at once, no Kiro is started and nobody is asked for a passkey', async () => {
    const w = signInWorld();
    w.signIn('yes');
    await w.start('google', 'phone', 'work');
    expect(w.flow.view('phone')).toEqual({ state: 'signed-in' });
    expect(w.log).not.toContain('spawn work');
  });
  it('signed out later: its kept "signed in" goes, and no other account’s', async () => {
    const w = signInWorld();
    w.signIn('yes');
    await w.start('google', 'phone', 'work');
    const { ended } = w.flow;
    expect(w.flow.view('phone')).toEqual({ state: 'signed-in' });
    w.flow.forget(ended);
    w.flow.forget(ended, 'home');
    expect(w.flow.view('phone')).toEqual({ state: 'signed-in' });
    w.flow.forget(ended, 'work');
    expect(w.flow.view('phone')).toEqual({ state: 'idle' });
  });
  it('an account that goes away: its sign-in is ended and forgotten; another one’s is left alone', async () => {
    const w = signInWorld();
    await w.start('google', 'phone', 'work');
    await w.pass(2_000);
    await w.flow.release('home');
    expect(w.flow.runsFor('work')).toBe(true);
    await w.flow.release('work');
    expect(w.log).toContain('end');
    expect(w.flow.runsFor('work')).toBe(false);
    expect(w.flow.view('phone')).toEqual({ state: 'idle' });
    expect(w.flow.accountFor('phone')).toBeUndefined();
  });
});

const EXPIRES = '2026-12-28T18:10:00.000Z' as never;
const LINK: KiroSignInFlowView = {
  state: 'awaiting-approval',
  with: 'google',
  expiresAt: EXPIRES,
  verificationUrl: LINKS.google,
  userCode: CODE,
};
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 12; turn += 1) await interact(() => new Promise<void>(done => setTimeout(done, 1)));
};
const text = () => view?.container.textContent ?? '';
const find = (name: string) => view?.container.querySelector<HTMLElement>(`[data-kiro-${name}]`) ?? null;

function card(first: Partial<KiroSignInView> = {}) {
  const calls: string[] = [];
  const now = { view: { flow: { state: 'idle' }, spends: 'key', ...first } as KiroSignInView, fails: false };
  const answer = async () => {
    if (now.fails) throw new Error('This machine is not there.');
    return now.view;
  };
  const api: Pick<KiroSignInApi, 'read' | 'start' | 'cancel'> = {
    read: answer,
    start: async (way, account) => {
      calls.push(`start ${way} ${account ?? ''}`);
      now.view = { flow: { state: 'starting', with: way, expiresAt: EXPIRES }, spends: 'key', account };
      return await answer();
    },
    cancel: async () => {
      calls.push('cancel');
      now.view = { flow: { state: 'idle' }, spends: 'key' };
      return now.view;
    },
  };
  const show = async () => {
    view = await mount(
      <KiroAccountSignIn
        api={api}
        account="work"
        name="Work"
        onSignedIn={() => void calls.push('told')}
        pollMs={5}
        clock={() => Date.parse('2026-12-28T18:01:00Z')}
      />,
    );
    await settle();
  };
  return { calls, now, show };
}

describe('the card of an own account', () => {
  it('a press signs in to THIS account; the link and the code show; done, it says so by the name and tells the page once', async () => {
    const c = card();
    await c.show();
    expect(text()).toContain('Sign in to Kiro with:');
    expect(text()).toContain('An organization’s sign-in works only as this computer’s own');
    await interact(() => must(view?.container.querySelector<HTMLElement>('[data-kiro-way="github"]'), 'way').click());
    await settle();
    expect(c.calls).toEqual(['start github work']);
    c.now.view = { flow: LINK, spends: 'key', account: 'work' };
    await settle();
    expect(find('code')?.textContent).toBe(CODE);
    c.now.view = { flow: { state: 'signed-in' }, spends: 'key', account: 'work' };
    await settle();
    expect(find('signed-in')?.textContent).toBe('Signed in to Work. Choose it at a runtime to use it.');
    await settle();
    expect(c.calls.filter(call => call === 'told')).toHaveLength(1);
  });
  it('a sign-in to this computer’s own account runs, or ended: no code of it here, and it is not this account’s', async () => {
    const c = card({ flow: LINK });
    await c.show();
    expect(text()).toContain('A sign-in to another Kiro account is running');
    expect(text()).not.toContain(CODE);
    await interact(() => must(find('end'), 'end').click());
    await settle();
    expect(c.calls).toEqual(['cancel']);
    await view?.unmount();
    const over = card({ flow: { state: 'signed-in' } });
    await over.show();
    expect(find('signed-in')).toBeNull();
    expect(over.calls).toEqual([]);
  });
  it('it failed: why and what to do, with the ways still there; a machine that does not answer says that', async () => {
    const c = card({ flow: { state: 'failed', reason: 'Kiro said no', remedy: 'Try again.' }, account: 'work' });
    await c.show();
    expect(find('failed')?.textContent).toBe('Kiro said no. Try again.');
    expect(view?.container.querySelectorAll('[data-kiro-way]')).toHaveLength(3);
    await view?.unmount();
    const gone = card();
    gone.now.fails = true;
    await gone.show();
    expect(find('problem')?.textContent).toBe('This machine is not there.');
  });
});

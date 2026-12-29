/**
 * "SITES FERRETRY KNOWS THE STEPS OF" on the Accounts screen: nothing is drawn while there are none, each address is shown
 * whole with its steps in words and Forget, Forget takes effect at once and asks nothing twice, a refused one puts the row
 * back with a sentence, and a list that cannot be read says so instead of "none".
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { noteClientDaemon } from '@ferretry/app/testing';
import {
  SIGN_IN_WAYS_REFUSED,
  SIGN_IN_WAYS_UNREADABLE,
  SignInWaysPanel,
} from '../../../app/features/accounts/sign-in-ways-panel.tsx';
import { type Mounted, mount, must } from '../../support/app/dom.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { type Call, fakeClient } from '../../support/app/fake-client.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

class Refused extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

const STEPS = [
  { origin: 'https://login.example.com', kind: 'username' },
  { origin: 'https://login.example.com', kind: 'password' },
  { origin: 'https://login.example.com', kind: 'code', codeFrom: 'app' },
];
const way = (start: string, workedAt: string) => ({ start, steps: STEPS, workedAt });
const LONG = `https://${'a-very-long-part-of-a-name-'.repeat(3)}example.com`;

const draw = async (ways: readonly unknown[], answer?: (call: Call) => unknown) => {
  const fake = fakeClient(call => {
    const given = answer?.(call);
    if (given !== undefined) return given;
    if (call.route === 'GET /v1/accounts/sign-in-ways') return { v: 1, ways };
    if (call.route === 'DELETE /v1/accounts/sign-in-ways')
      return { start: new URLSearchParams(call.path.split('?')[1]).get('start'), forgotten: true };
    throw new Error(`no answer for ${call.route}`);
  });
  noteClientDaemon(fake.client, 'ways-machine');
  const view = await mount(<SignInWaysPanel client={fake.client} />);
  mounted.push(view);
  await settle();
  const rows = (): string[] =>
    [...view.container.querySelectorAll('[data-sign-in-way]')].map(each => each.getAttribute('data-sign-in-way') ?? '');
  return { view, fake, rows };
};

describe('the steps Ferretry keeps for sites, on the Accounts screen', () => {
  it('should draw nothing while there are none', async () => {
    const shown = await draw([]);
    expect(shown.view.container.querySelector('[data-accounts-sign-in-ways]')).toBeNull();
  });

  it('should draw each address whole with its steps in words, and say what it never holds', async () => {
    const shown = await draw([
      way('https://login.example.com', new Date(Date.now() - 3_600_000).toISOString()),
      way(LONG, '2026-12-20T00:00:00.000Z'),
    ]);
    expect(shown.rows()).toEqual(['https://login.example.com', LONG]);
    const first = must(shown.view.container.querySelector('[data-sign-in-way]'), 'the first row');
    expect(first.querySelector('[data-sign-in-way-steps]')?.textContent).toBe('Username, password, code from an app');
    const text = shown.view.container.textContent ?? '';
    expect(text).toContain('Sites Ferretry knows the steps of');
    expect(text).toContain('Never what you typed.');
    expect(shown.view.container.querySelector('[data-sign-in-way-address]')?.textContent).toBe(
      'https://login.example.com',
    );
    // A long address is whole, and may break anywhere: it never pushes the page wider.
    expect(shown.view.container.querySelector(`[data-sign-in-way="${LONG}"] code`)?.className).toContain('break-all');
  });

  it('should forget at once, with no second question, naming ONE exact address', async () => {
    const shown = await draw([
      way('https://login.example.com', '2026-12-26T00:00:00.000Z'),
      way('https://www.example.com', '2026-12-25T00:00:00.000Z'),
    ]);
    const forget = must(
      shown.view.container.querySelector<HTMLButtonElement>(
        '[data-sign-in-way="https://login.example.com"] [data-sign-in-way-forget]',
      ),
      'Forget',
    );
    expect(forget.className).toContain('min-h-[44px]');
    await click(forget);
    await settle();
    expect(shown.rows()).toEqual(['https://www.example.com']);
    const deletes = shown.fake.calls.filter(call => call.method === 'DELETE');
    expect(deletes.map(call => call.path)).toEqual(['/v1/accounts/sign-in-ways?start=https%3A%2F%2Flogin.example.com']);
    expect(shown.view.container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('should put a refused one back with a sentence', async () => {
    const shown = await draw([way('https://login.example.com', '2026-12-26T00:00:00.000Z')], call => {
      if (call.route === 'DELETE /v1/accounts/sign-in-ways') throw new Refused('SECRET-DETAIL', 'grant_denied');
      return undefined;
    });
    await click(must(shown.view.container.querySelector<HTMLButtonElement>('[data-sign-in-way-forget]'), 'Forget'));
    await settle();
    expect(shown.rows()).toEqual(['https://login.example.com']);
    const note = shown.view.container.querySelector('[data-sign-in-ways-note]')?.textContent;
    expect(note).toBe(SIGN_IN_WAYS_REFUSED);
    expect(shown.view.container.textContent).not.toContain('SECRET-DETAIL');
  });

  it('should say a list it cannot read in one sentence, and draw nothing where reading is not allowed', async () => {
    const broken = await draw([], call => {
      if (call.route === 'GET /v1/accounts/sign-in-ways') throw new Refused('x', 'sign_in_ways_unreadable');
      return undefined;
    });
    expect(broken.view.container.querySelector('[data-accounts-sign-in-ways-unreadable]')?.textContent).toBe(
      SIGN_IN_WAYS_UNREADABLE,
    );
    const away = await draw([], call => {
      if (call.route === 'GET /v1/accounts/sign-in-ways') throw new Refused('x', 'grant_denied');
      return undefined;
    });
    expect(away.view.container.querySelector('[data-accounts-sign-in-ways]')).toBeNull();
  });
});

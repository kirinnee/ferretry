/**
 * THE ONE-FACTOR LINE (W1-19, owner ruling 17 Dec): an account card shows the red line "Codes are made here: one factor."
 * exactly when the machine holds the password AND a code seed, and the 2FA list says the seed is sealed on this machine.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ONE_FACTOR_WARNING } from '../../../contract/account-switch.ts';
import { AccountsSurface } from '../../../app/features/accounts/accounts-surface.tsx';
import { list } from '../../support/app/accounts-fixtures.ts';
import { type Mounted, mount, must } from '../../support/app/dom.ts';
import { click, settle } from '../../support/app/dom-form.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

const open = async (id: string) => {
  const client = {
    call: async (route: string) => {
      if (route === 'GET /v1/accounts') return list();
      if (route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
      if (route === 'GET /v1/accounts/switches') return { switches: {}, codesHere: {} };
      throw new Error(`no answer for ${route}`);
    },
  } as never;
  const view = await mount(<AccountsSurface client={client} />);
  mounted.push(view);
  await settle();
  await settle();
  await click(must(view.container.querySelector<HTMLElement>(`[data-accounts-row="${id}"] button`), 'row'));
  return view.container;
};

describe('the one-factor line on an account card', () => {
  it('shows in red when the machine holds the password and a code seed', async () => {
    const card = await open('GITHUB');
    const line = must(card.querySelector<HTMLElement>('[data-accounts-one-factor]'), 'the line');
    expect(line.textContent).toBe(ONE_FACTOR_WARNING);
    expect(line.className).toContain('text-err');
  });

  it('is absent when there is a password and no seed, or no password', async () => {
    expect((await open('GITHUB_WORK')).querySelector('[data-accounts-one-factor]')).toBeNull();
  });

  it('lists a saved seed as sealed on this machine', async () => {
    const card = await open('GITHUB');
    await click(must(card.querySelector<HTMLElement>('[data-accounts-tab="keys"]'), 'keys tab'));
    const key = must(card.querySelector<HTMLElement>('[data-accounts-key]:has([data-accounts-key-words])'), 'seed key');
    expect(key.textContent).toContain('Seed sealed on this machine');
  });
});

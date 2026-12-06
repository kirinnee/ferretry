/**
 * G4 U8: "SIGNED-IN ACCOUNTS" under a browser identity (the `browsers.identity-accounts` slot Browsers offers). The panel reads
 * Accounts' own route, and what it draws is what a REAL accounts daemon answered for the links it noticed itself
 * (`support/daemon/graph-world.ts`). An unreadable list draws nothing, never "none noticed".
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { ReactNode } from 'react';
import type { TestHost } from '@ferretry/kernel/testing';
import { IdentityAccounts, signedInWords } from '../../../app/features/accounts/identity-accounts.tsx';
import { identityAccountsPanel } from '../../../app/surfaces.tsx';
import type { IdentityLinkRow } from '../../../contract/routes/index.ts';
import { graphWorld, OTHER_PASSWORD, PASSWORD } from '../../support/daemon/graph-world.ts';
import { clientOver } from '../../support/app/daemon-client.ts';
import { mount } from '../../support/app/dom.ts';
import { settle } from '../../support/app/dom-form.ts';
import { fakeClient } from '../../support/app/fake-client.ts';

const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

const lines = (root: ParentNode): (string | null)[] =>
  [...root.querySelectorAll('[data-identity-account]')].map(node => node.textContent);

describe('signed-in accounts under an identity', () => {
  it('should list, under `work`, what the daemon noticed there: each account, who it goes through and the host', async () => {
    const w = await graphWorld();
    hosts.push(w.h);
    const mounted = await mount(<IdentityAccounts client={clientOver(w.h) as never} identity="work" />);
    await settle();
    try {
      expect([...lines(mounted.container)].sort()).toEqual([
        'GitHub via Google alice · github.com',
        'Google alice · accounts.google.com',
      ]);
      expect(mounted.container.textContent).toContain('Signed-in accounts');
      expect(mounted.container.textContent).not.toContain(PASSWORD);
      expect(mounted.container.textContent).not.toContain(OTHER_PASSWORD);
    } finally {
      await mounted.unmount();
    }
  });

  it('should say none noticed for an identity the daemon read and found nothing in', async () => {
    const w = await graphWorld();
    hosts.push(w.h);
    const mounted = await mount(<IdentityAccounts client={clientOver(w.h) as never} identity="agent" />);
    await settle();
    try {
      expect(mounted.container.querySelector('[data-identity-accounts-none]')?.textContent).toBe('None noticed yet');
    } finally {
      await mounted.unmount();
    }
  });

  it('should draw nothing where the list cannot be read, and again nothing once it has gone away', async () => {
    const w = await graphWorld();
    hosts.push(w.h);
    w.as({ use: false, configure: false });
    const refused = await mount(<IdentityAccounts client={clientOver(w.h) as never} identity="work" />);
    let answer: (view: unknown) => void = () => undefined;
    const late = await mount(
      <IdentityAccounts client={fakeClient(() => new Promise(resolve => (answer = resolve))).client} identity="work" />,
    );
    await settle();
    try {
      expect(refused.container.innerHTML).toBe('');
    } finally {
      await refused.unmount();
      await late.unmount();
    }
    answer({ v: 1, links: [] });
    await settle();
  });

  it('should read the links quietly, so a per-act step-up never prompts from Settings › Browser', async () => {
    const seen: { route: string; quiet: boolean }[] = [];
    const client = {
      call: async (route: string, init?: { readonly quiet?: boolean }) => {
        seen.push({ route, quiet: init?.quiet === true });
        return { v: 1, links: [] };
      },
    } as never;
    const mounted = await mount(<IdentityAccounts client={client} identity="work" />);
    await settle();
    try {
      expect(seen).toEqual([{ route: 'GET /v1/accounts/identity-links', quiet: true }]);
    } finally {
      await mounted.unmount();
    }
  });

  it('should hide the list, not raise an unhandled rejection, when the answer does not parse', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const bad = await mount(
      <IdentityAccounts client={fakeClient(() => ({ v: 1, links: 'not a list' })).client} identity="work" />,
    );
    await settle();
    try {
      expect(bad.container.innerHTML).toBe('');
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await bad.unmount();
    }
  });

  it('should leave a terminal place out and name a link by its account alone when it has no host', () => {
    const row = (place: object, via?: object) =>
      ({ account: { id: 'A', label: 'Account' }, place, ...(via === undefined ? {} : { via }) }) as IdentityLinkRow;
    expect(signedInWords(row({ kind: 'terminal', tool: 'ssh', host: 'build', dest: 'x' }))).toBe('Account');
    expect(signedInWords(row({ kind: 'site', domains: [], match: [] }))).toBe('Account');
    expect(signedInWords(row({ kind: 'site', domains: ['a.test'], match: [] }, { id: 'G', label: 'Google' }))).toBe(
      'Account via Google · a.test',
    );
  });

  it('should be the slot’s panel: the identity rides beside the subject, and a panel without one draws nothing', async () => {
    const Panel = identityAccountsPanel(fakeClient(() => ({ v: 1, links: [] })).client) as (
      props: Record<string, unknown>,
    ) => ReactNode;
    const some = await mount(<Panel identity="work" />);
    const none = await mount(<Panel />);
    await settle();
    try {
      expect(some.container.querySelector('[data-identity-accounts="work"]')).not.toBeNull();
      expect(none.container.innerHTML).toBe('');
    } finally {
      await some.unmount();
      await none.unmount();
    }
  });
});

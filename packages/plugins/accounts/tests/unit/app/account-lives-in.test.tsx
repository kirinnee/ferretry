/**
 * G4 U8: WHERE ONE ACCOUNT LIVES, on the account's page. The panel reads Accounts' own route, and what it draws is what a REAL
 * accounts daemon answered for links it noticed itself (`support/daemon/graph-world.ts`): the client below hands every call
 * to that daemon's routes. "Forget this link" takes the edge and nothing else.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { TestHost } from '@ferretry/kernel/testing';
import type { AccountList, AccountSummary } from '../../../contract/routes/index.ts';
import { AccountLivesIn, FORGOT_WORDS } from '../../../app/features/accounts/account-lives-in.tsx';
import { graphWorld, OTHER_PASSWORD, PASSWORD } from '../../support/daemon/graph-world.ts';
import { mount, must } from '../../support/app/dom.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { clientOver } from '../../support/app/daemon-client.ts';
import { fakeClient } from '../../support/app/fake-client.ts';

const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

const q = <T extends Element>(root: ParentNode, selector: string): T => must(root.querySelector<T>(selector), selector);
const text = (root: ParentNode, selector: string): string => q(root, selector).textContent ?? '';

const accountOf = async (h: TestHost, id: string): Promise<AccountSummary> =>
  must(
    (await h.request('GET', '/v1/accounts')).json<AccountList>().accounts.find(each => each.id === id),
    id,
  );

const screen = async (account: string) => {
  const w = await graphWorld();
  hosts.push(w.h);
  const client = clientOver(w.h);
  const mounted = await mount(<AccountLivesIn account={await accountOf(w.h, account)} client={client as never} />);
  await settle();
  return { w, client, mounted };
};

describe('where one account lives', () => {
  it('should say which browser identity the account lives in, who it goes through and when, from the daemon’s own links', async () => {
    const { w, mounted } = await screen('GITHUB');
    try {
      const line = text(mounted.container, '[data-accounts-lives-in-line]');
      expect(line).toContain('Lives in: work');
      expect(line).toContain('(via Google alice)');
      expect(line).toMatch(/seen (now|\d+[mhd] ago)/u);
      expect(text(mounted.container, '[data-accounts-lives-in-detail]')).toBe(
        'github.com · noticed after a saved sign-in',
      );
      expect(q(mounted.container, '[data-accounts-lives-in-link]').getAttribute('data-accounts-lives-in-link')).toBe(
        `${w.idOf('GITHUB')}:work`,
      );
      // Only this account's own link: Google alice's is not drawn on GitHub's page.
      expect(mounted.container.querySelectorAll('[data-accounts-lives-in-link]')).toHaveLength(1);
      expect(mounted.container.textContent).not.toContain(PASSWORD);
      expect(mounted.container.textContent).not.toContain(OTHER_PASSWORD);
    } finally {
      await mounted.unmount();
    }
  });

  it('should say a provider account lives in the identity without a "via"', async () => {
    const { mounted } = await screen('GOOGLE');
    try {
      expect(text(mounted.container, '[data-accounts-lives-in-line]')).toMatch(/^Lives in: work, seen /u);
    } finally {
      await mounted.unmount();
    }
  });

  it('should forget the link and only the link: the account, its sign-in and its login are still there', async () => {
    const { w, client, mounted } = await screen('GITHUB');
    try {
      await click(q(mounted.container, '[data-accounts-lives-in-forget]'));
      await settle();
      expect(text(mounted.container, '[data-accounts-lives-in-outcome]')).toBe(FORGOT_WORDS);
      expect(mounted.container.querySelector('[data-accounts-lives-in-link]')).toBeNull();
      expect(mounted.container.querySelector('[data-accounts-lives-in-none]')).not.toBeNull();
      const listed = (await w.h.request('GET', '/v1/accounts')).json<AccountList>();
      expect(listed.accounts.map(each => each.id).sort()).toEqual(['GITHUB', 'GOOGLE']);
      expect(listed.signIns).toHaveLength(2);
      expect(await w.provider.fill('GITHUB', 'password', 0)).toBe(OTHER_PASSWORD);
      // The other account's link is untouched.
      const google = await mount(<AccountLivesIn account={await accountOf(w.h, 'GOOGLE')} client={client as never} />);
      await settle();
      expect(google.container.querySelector('[data-accounts-lives-in-link]')).not.toBeNull();
      await google.unmount();
    } finally {
      await mounted.unmount();
    }
  });

  it('should say, in the daemon’s words, that a forget was refused, and keep the link on the page', async () => {
    const { w, mounted } = await screen('GITHUB');
    try {
      w.as({ use: true, configure: false });
      await click(q(mounted.container, '[data-accounts-lives-in-forget]'));
      await settle();
      const refusal = q(mounted.container, '[data-accounts-lives-in-outcome]');
      expect(refusal.getAttribute('data-accounts-lives-in-outcome')).toBe('failed');
      expect(refusal.getAttribute('role')).toBe('alert');
      expect(mounted.container.querySelector('[data-accounts-lives-in-link]')).not.toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('should hold the forget buttons while one is in flight, and say so on the one pressed', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const { calls, client } = fakeClient(call => {
      if (call.method === 'GET')
        return {
          v: 1,
          links: ['work', 'home'].map(identity => ({
            signIn: 'si_0000000000000001',
            account: { id: 'GITHUB', label: 'GitHub' },
            place: { kind: 'site', domains: ['github.com'], match: [] },
            identity,
            seenAt: '2026-11-27T09:00:00.000Z',
            how: 'owner',
          })),
        };
      return held.then(() => ({ signIn: 'si_0000000000000001', identity: 'work', forgotten: true }));
    });
    const mounted = await mount(
      <AccountLivesIn account={{ id: 'GITHUB', label: 'GitHub' } as AccountSummary} client={client} />,
    );
    await settle();
    try {
      const [first, second] = [
        ...mounted.container.querySelectorAll<HTMLButtonElement>('[data-accounts-lives-in-forget]'),
      ];
      expect(text(mounted.container, '[data-accounts-lives-in-detail]')).toContain('you said so');
      await click(first as HTMLButtonElement);
      expect((first as HTMLButtonElement).textContent).toBe('Forgetting…');
      expect((second as HTMLButtonElement).disabled).toBe(true);
      expect(calls.at(-1)?.path).toBe('/v1/accounts/sign-ins/si_0000000000000001/identity-links/work');
      release();
      await settle();
    } finally {
      await mounted.unmount();
    }
  });

  it('should say when there is no link yet, and when the machine cannot say, never an empty "none"', async () => {
    const none = await mount(
      <AccountLivesIn
        account={{ id: 'GITHUB', label: 'GitHub' } as AccountSummary}
        client={fakeClient(() => ({ v: 1, links: [] })).client}
      />,
    );
    const broken = await mount(
      <AccountLivesIn
        account={{ id: 'GITHUB', label: 'GitHub' } as AccountSummary}
        client={
          fakeClient(() => {
            throw new Error('this device may not read accounts');
          }).client
        }
      />,
    );
    await settle();
    try {
      expect(text(none.container, '[data-accounts-lives-in-none]')).toContain('no browser identity yet');
      expect(text(broken.container, '[data-accounts-lives-in-unavailable]')).toBe(
        'Where this account lives cannot be shown: this device may not read accounts',
      );
      expect(broken.container.querySelector('[data-accounts-lives-in-none]')).toBeNull();
    } finally {
      await none.unmount();
      await broken.unmount();
    }
  });

  it('should draw nothing while it is still reading, and stop reading when it goes away', async () => {
    let answer: (view: unknown) => void = () => undefined;
    const pending = new Promise(resolve => {
      answer = resolve;
    });
    const mounted = await mount(
      <AccountLivesIn
        account={{ id: 'GITHUB', label: 'GitHub' } as AccountSummary}
        client={fakeClient(() => pending).client}
      />,
    );
    expect(mounted.container.querySelector('[data-accounts-lives-in]')).toBeNull();
    await mounted.unmount();
    answer({ v: 1, links: [] });
    await settle();
  });
});

describe('the deliberate Link again action in Accounts', () => {
  it('should show forgotten pairs for this account and restore one only after Link again is pressed', async () => {
    const { w, mounted } = await screen('GITHUB');
    try {
      await click(q(mounted.container, '[data-accounts-lives-in-forget]'));
      await settle();
      expect(mounted.container.querySelectorAll('[data-accounts-lives-in-forgotten]')).toHaveLength(1);
      expect(text(mounted.container, '[data-accounts-lives-in-forgotten]')).toContain(` in work`);
      expect(mounted.container.querySelector('[data-accounts-lives-in-link]')).toBeNull();
      w.as({ use: true, configure: false });
      await click(q(mounted.container, '[data-accounts-lives-in-link-again]'));
      await settle();
      expect(mounted.container.querySelector('[data-accounts-lives-in-link]')).toBeNull();
      expect(mounted.container.querySelector('[data-accounts-lives-in-forgotten]')).not.toBeNull();
      expect(q(mounted.container, '[data-accounts-lives-in-outcome]').getAttribute('role')).toBe('alert');
      w.as({ use: true, configure: true });
      await click(q(mounted.container, '[data-accounts-lives-in-link-again]'));
      await settle();
      expect(mounted.container.querySelector('[data-accounts-lives-in-forgotten]')).toBeNull();
      expect(text(mounted.container, '[data-accounts-lives-in-line]')).toContain('work');
      expect(text(mounted.container, '[data-accounts-lives-in-detail]')).toContain('you said so');
      expect(text(mounted.container, '[data-accounts-lives-in-outcome]')).toContain('Linked again');
    } finally {
      await mounted.unmount();
    }
  });

  it('should hold the Link again button while saving the exact forgetting the owner saw', async () => {
    let release: () => void = () => undefined;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const signIn = 'si_0000000000000001';
    const forgottenAt = '2026-11-27T09:00:00.000Z';
    const { calls, client } = fakeClient(call =>
      call.method === 'GET'
        ? { v: 1, links: [], forgotten: [{ signIn, identity: 'work', forgottenAt }] }
        : pending.then(() => ({ signIn, identity: 'work', linked: true })),
    );
    const mounted = await mount(
      <AccountLivesIn
        account={{
          id: 'GITHUB',
          label: 'GitHub',
          signIns: [signIn],
          fields: { password: false },
          kind: 'login',
          factors: [],
          createdAt: forgottenAt,
          updatedAt: forgottenAt,
        }}
        client={client}
      />,
    );
    await settle();
    try {
      const button = q<HTMLButtonElement>(mounted.container, '[data-accounts-lives-in-link-again]');
      await click(button);
      expect(button.textContent).toBe('Linking…');
      expect(button.disabled).toBe(true);
      expect(calls.at(-1)?.path).toBe(`/v1/accounts/sign-ins/${signIn}/identity-links/work/link-again`);
      expect(calls.at(-1)?.body).toEqual({ forgottenAt });
      release();
      await settle();
    } finally {
      await mounted.unmount();
    }
  });

  it('should tell two forgotten sign-ins of one account in one identity apart, and restore only the one pressed', async () => {
    const first = 'si_0000000000000001';
    const second = 'si_0000000000000002';
    const stamp = '2026-11-27T09:00:00.000Z';
    const signIn = (id: string, host: string) =>
      ({
        id,
        account: 'GITHUB',
        place: { kind: 'site', domains: [host], match: [] },
        method: { kind: 'password' },
        createdAt: stamp,
        updatedAt: stamp,
      }) as never;
    const { calls, client } = fakeClient(call =>
      call.method === 'GET'
        ? {
            v: 1,
            links: [],
            forgotten: [
              { signIn: first, identity: 'work', forgottenAt: stamp },
              { signIn: second, identity: 'work', forgottenAt: stamp },
              { signIn: 'si_0000000000000003', identity: 'work', forgottenAt: stamp },
            ],
          }
        : { signIn: first, identity: 'work', linked: true },
    );
    const mounted = await mount(
      <AccountLivesIn
        account={{
          id: 'GITHUB',
          label: 'GitHub',
          signIns: [first, second, 'si_0000000000000003'],
          fields: { password: false },
          kind: 'login',
          factors: [],
          createdAt: stamp,
          updatedAt: stamp,
        }}
        client={client}
        signIns={[signIn(first, 'github.com'), signIn(second, 'gist.github.com')]}
      />,
    );
    await settle();
    try {
      const rows = [...mounted.container.querySelectorAll('[data-accounts-lives-in-forgotten]')];
      expect(rows.map(row => row.querySelector('p')?.textContent)).toEqual([
        'Forgotten: github.com in work. Future sign-ins keep this link forgotten.',
        'Forgotten: gist.github.com in work. Future sign-ins keep this link forgotten.',
        'Forgotten: si_0000000000000003 in work. Future sign-ins keep this link forgotten.',
      ]);
      const buttons = [...mounted.container.querySelectorAll<HTMLButtonElement>('[data-accounts-lives-in-link-again]')];
      expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual([
        'Link again: github.com to work',
        'Link again: gist.github.com to work',
        'Link again: si_0000000000000003 to work',
      ]);
      expect(buttons.map(button => button.textContent)).toEqual([
        'Link again: github.com',
        'Link again: gist.github.com',
        'Link again: si_0000000000000003',
      ]);
      await click(must(buttons[1], 'second button'));
      const linked = calls.filter(call => call.method !== 'GET');
      expect(linked.map(call => call.path)).toEqual([`/v1/accounts/sign-ins/${second}/identity-links/work/link-again`]);
    } finally {
      await mounted.unmount();
    }
  });
});

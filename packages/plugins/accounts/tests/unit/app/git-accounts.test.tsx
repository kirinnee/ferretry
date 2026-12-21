import { afterEach, expect, it } from 'bun:test';
import { RouterProvider } from '@ferretry/app/testing';
import { AccountsSurface } from '../../../app/features/accounts/accounts-surface.tsx';
import type { GitAccountsView } from '../../../contract/git-view.ts';
import { daemonOf, gitLine, signingWords, tokenWords, visibleGitAccounts } from '../../../app/lib/git-accounts.ts';
import { list } from '../../support/app/accounts-fixtures.ts';
import { mount, type Mounted } from '../../support/app/dom.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { fakeClient } from '../../support/app/fake-client.ts';
import { readGitAccounts } from '../../../app/features/accounts/accounts-api.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
  window.history.replaceState(null, '', '/');
});

const FINGERPRINT = `SHA256:${'A'.repeat(43)}`;
const PUBLIC_KEY = `ssh-ed25519 ${'B'.repeat(68)} Ferretry`;
const git: GitAccountsView = {
  available: true,
  accounts: [
    {
      id: 'github-1',
      provider: 'github',
      host: 'github.com',
      login: 'octo',
      connectedAt: '2026-12-01T00:00:00.000Z',
      token: { held: true, scopes: ['repo', 'read:org'] },
      signing: { kind: 'gpg', fingerprint: 'C'.repeat(40) },
      projectKeys: [
        {
          projectId: '2f4e8f1c-8d0a-4a41-9d3a-0f7b5f2a9c11',
          projectName: 'ferretry',
          publicKey: PUBLIC_KEY,
          fingerprint: FINGERPRINT,
          state: 'registered',
        },
      ],
    },
  ],
};

const surface = async (answer: unknown, href?: string) => {
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts') return list();
    if (call.route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    if (call.route === 'GET /v1/accounts/git-accounts') {
      if (answer instanceof Error) throw answer;
      return answer;
    }
    throw new Error('unavailable');
  });
  if (href !== undefined) window.history.replaceState(null, '', href);
  const node = <AccountsSurface client={fake.client} />;
  const view = await mount(href === undefined ? node : <RouterProvider>{node}</RouterProvider>);
  mounted.push(view);
  await settle();
  await settle();
  return view;
};

it.each(['/d/box%201/settings/accounts', '/app/d/box%201/settings/accounts'])(
  'links Git account management to this daemon through the app router at %s',
  async href => {
    const view = await surface(git, href);
    await click(view.container.querySelector<HTMLElement>('[data-accounts-git-row] button'));
    expect(view.container.querySelector('[data-accounts-git-manage]')?.getAttribute('href')).toBe(
      '/d/box%201/settings/git-accounts/accounts',
    );
  },
);

it('passes quiet and owner-pressed read modes through to the Git listing', async () => {
  const seen: (boolean | undefined)[] = [];
  const client = {
    call: async (_route: string, init?: { readonly quiet?: boolean }) => {
      seen.push(init?.quiet);
      return git;
    },
  };
  await readGitAccounts(client as never, { quiet: true });
  await readGitAccounts(client as never, { quiet: false });
  await readGitAccounts(client as never);
  expect(seen).toEqual([true, false, undefined]);
});

it('carries an owner-pressed Accounts retry to the Git read', async () => {
  const seen: (boolean | undefined)[] = [];
  let locked = true;
  const client = {
    call: async (route: string, init?: { readonly quiet?: boolean }) => {
      if (route === 'GET /v1/accounts') {
        if (locked && init?.quiet !== false)
          throw Object.assign(new Error('step-up required'), { status: 403, code: 'grant_step_up_required' });
        locked = false;
        return list();
      }
      if (route === 'GET /v1/accounts/git-accounts') {
        seen.push(init?.quiet);
        return git;
      }
      throw new Error('unavailable');
    },
  };
  const view = await mount(<AccountsSurface client={client as never} />);
  mounted.push(view);
  await settle();
  await click(view.container.querySelector<HTMLElement>('[data-confirm-to-see] button'));
  await settle();
  expect(seen).toEqual([false]);
  expect(view.container.querySelector('[data-accounts-git-row]')).not.toBeNull();
});

it('lists a Git account beside the saved ones, tagged Git, with its token facts and no value', async () => {
  const view = await surface(git);
  const row = view.container.querySelector('[data-accounts-git-row="github-1"]');
  expect(row?.textContent).toContain('GitHub · octo');
  expect(row?.textContent).toContain('Git');
  expect(row?.textContent).toContain('token connected, scopes repo, read:org');
  expect(row?.textContent).toContain('1 project key');
  expect(view.container.querySelector('[data-accounts-row]')).not.toBeNull();
  expect(view.container.innerHTML).not.toMatch(/ghp_|PRIVATE KEY/u);
});

it('opens read-only: token status, project key, signing key, who may use it, a link to its actions, no archive', async () => {
  const view = await surface(git);
  await click(view.container.querySelector<HTMLElement>('[data-accounts-git-row] button'));
  const q = (selector: string) => view.container.querySelector<HTMLElement>(selector);
  expect(q('[data-accounts-git-token]')?.textContent).toContain('sealed on this machine and is never shown');
  expect(q('[data-accounts-git-key]')?.textContent).toContain(FINGERPRINT);
  expect(q('[data-accounts-git-key]')?.textContent).toContain(PUBLIC_KEY);
  expect(q('[data-accounts-git-signing]')?.textContent).toContain('OpenPGP');
  expect(q('[data-accounts-git-switch]')?.textContent).toContain('Used by projects linked to this account');
  expect(q('[data-accounts-git-manage]')?.getAttribute('href')).toBeTruthy();
  const archive = q('[data-accounts-git-archive]') as HTMLButtonElement;
  expect(archive.disabled).toBe(true);
  expect(archive.title).toContain('silently break their pushes');
  expect(view.container.querySelectorAll('input, textarea')).toHaveLength(0);
  await click(q('[data-accounts-back]'));
  expect(q('[data-accounts-git-row]')).not.toBeNull();
});

it('is found by a search and hidden by one that names nothing of it', async () => {
  const view = await surface(git);
  const search = view.container.querySelector<HTMLElement>('[data-accounts-search]');
  await typeInto(search, 'ferretry');
  expect(view.container.querySelector('[data-accounts-git-row]')).not.toBeNull();
  await typeInto(search, 'nothing-like-this');
  expect(view.container.querySelector('[data-accounts-git-row]')).toBeNull();
});

it('draws no Git section when Git accounts is off or could not be read, and does not call that "no accounts"', async () => {
  for (const answer of [{ available: false, accounts: [] }, new Error('refused')]) {
    const view = await surface(answer);
    expect(view.container.querySelector('[data-accounts-git-group]')).toBeNull();
    expect(view.container.querySelector('[data-accounts-row]')).not.toBeNull();
    await view.unmount();
    mounted.pop();
  }
});

it('words the token, the line, the signing key and the daemon without a value', () => {
  const account = git.accounts[0]!;
  expect(tokenWords({ ...account, needsReconnect: true })).toContain('reconnect');
  expect(tokenWords({ token: { held: true, scopes: [] } })).toContain('no scopes');
  expect(gitLine({ ...account, projectKeys: [] })).toContain('0 project keys');
  expect(signingWords({})).toContain('each project’s own SSH key');
  expect(signingWords({ signing: { kind: 'ssh' } })).toContain('SSH key');
  expect(daemonOf('/d/box%201/settings')).toBe('box 1');
  expect(daemonOf('/settings')).toBeNull();
  expect(daemonOf('/d/%E0%A4%A')).toBeNull();
  expect(visibleGitAccounts(undefined, { view: 'all', query: '' })).toEqual([]);
  expect(visibleGitAccounts(git, { view: 'archived', query: '' })).toEqual([]);
  expect(visibleGitAccounts(git, { view: 'favourites', query: '' })).toEqual([]);
  expect(visibleGitAccounts(git, { view: 'all', tag: 'work', query: '' })).toEqual([]);
  expect(visibleGitAccounts(git, { view: 'all', tag: 'git', query: 'GITHUB' })).toHaveLength(1);
});

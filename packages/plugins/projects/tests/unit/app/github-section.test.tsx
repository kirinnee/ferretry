/**
 * The GitHub step body: the person picks ONE connected account by hand, one press links it, and nothing is proposed from
 * SSH nicknames or written to the machine-wide owner map.
 */
import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { ProjectRepo, ProjectsConnectAccount, ProjectsConnectAccountProps } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { CREATE_STEPS, createProgress } from '../../../app/features/create-project/create-project-model.ts';
import { GithubStep } from '../../../app/features/create-project/github-step.tsx';
import { useGitAccounts } from '../../../app/features/create-project/use-git-accounts.ts';
import { ANSWERED, type Call, clickEvent, refusal, scripted } from './support/client.ts';

const ACCOUNTS = 'GET /v1/git-accounts';
const KEYS = 'POST /v1/git-accounts/:id/keys';
const SET_ACCOUNTS = 'PUT /v1/projects/:id/accounts';
const WRITE = 'PUT /v1/config/file';

const account = (id: string, login: string, keyed = true) => ({ id, login, keys: keyed ? { ssh: { id: 1 } } : {} });
const repo = (path: string, owner: string, name: string, via?: string): ProjectRepo => ({
  path,
  remote: `https://github.com/${owner}/${name}`,
  provider: 'github',
  ...(via === undefined ? {} : { via }),
});
// Repos written with SSH nicknames: the step must not look at them at all.
const REPOS = [repo('a', 'AtomiCloud', 'one', 'github-atomi'), repo('b', 'AtomiCloud', 'two', 'github-atomi')];

const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const settled = (mounted: Mounted, ready: (c: HTMLElement) => boolean, what: string) =>
  settleUntil(() => ready(mounted.container), what, interact);
const button = (mounted: Mounted, text: string): HTMLButtonElement =>
  must(
    [...mounted.container.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === text),
    `the "${text}" button`,
  );
const radio = (mounted: Mounted, id: string): HTMLInputElement =>
  must(mounted.container.querySelector<HTMLInputElement>(`[data-choice="${id}"] input`), `the ${id} row`);
const pick = (mounted: Mounted, id: string) => interact(async () => radio(mounted, id).click());

const card = (seen: ProjectsConnectAccountProps[], approve = 'acc_3'): ProjectsConnectAccount => ({
  panel: (props: ProjectsConnectAccountProps) => {
    seen.push(props);
    return (
      <button type="button" data-fake-connect="" onClick={() => props.onConnected(approve)}>
        Connect
      </button>
    );
  },
});

function Harness(props: {
  client: ProjectsClient;
  repos: readonly ProjectRepo[];
  provided?: ProjectsConnectAccount;
  linked?: string[][];
  nexts?: string[];
  project?: typeof ANSWERED & { accounts?: string[] };
}) {
  const accounts = useGitAccounts(props.client);
  return (
    <GithubStep
      client={props.client}
      connectAccount={props.provided}
      project={props.project ?? ANSWERED}
      repos={props.repos}
      progress={createProgress('github', CREATE_STEPS)}
      accounts={accounts}
      onLinked={ids => props.linked?.push([...ids])}
      onNext={() => props.nexts?.push('next')}
    />
  );
}

const open = async (
  routes: Record<string, unknown>,
  options: {
    repos?: readonly ProjectRepo[];
    provided?: ProjectsConnectAccount;
    linked?: string[][];
    nexts?: string[];
    client?: ProjectsClient;
    project?: typeof ANSWERED & { accounts?: string[] };
  } = {},
) => {
  const calls: Call[] = [];
  const client =
    options.client ??
    scripted(
      {
        [ACCOUNTS]: [account('acc_1', 'octocat'), account('acc_2', 'hubot')],
        [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['acc_1'] },
        ...routes,
      },
      calls,
    );
  const mounted = await mount(
    <Harness
      client={client}
      repos={options.repos ?? REPOS}
      {...(options.provided === undefined ? {} : { provided: options.provided })}
      {...(options.linked === undefined ? {} : { linked: options.linked })}
      {...(options.nexts === undefined ? {} : { nexts: options.nexts })}
      {...(options.project === undefined ? {} : { project: options.project })}
    />,
  );
  return { mounted, calls };
};
const listed = (mounted: Mounted) =>
  settled(mounted, c => c.querySelector('[data-github-accounts]') !== null, 'the list');

describe('the GitHub step body', () => {
  it('lists the connected accounts to pick from, none chosen, and asks nothing else of the machine', async () => {
    const { mounted, calls } = await open({});
    await listed(mounted);
    const titles = [...mounted.container.querySelectorAll('[data-choice] .fy-cl__title')].map(node => node.textContent);
    expect(titles).toEqual(['@octocat', '@hubot']);
    expect(radio(mounted, 'acc_1').checked).toBe(false);
    expect(radio(mounted, 'acc_2').checked).toBe(false);
    expect(button(mounted, 'Use this account').disabled).toBe(true);
    // No nickname proposal, no owner map, no config file read or written.
    expect(calls.map(call => call.route)).toEqual([ACCOUNTS]);
    await mounted.unmount();
  });

  it('links the picked account with one press: accounts is just that id, and no owner map is written', async () => {
    const linked: string[][] = [];
    const { mounted, calls } = await open({ [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['acc_2'] } }, { linked });
    await listed(mounted);
    await pick(mounted, 'acc_2');
    expect(button(mounted, 'Use this account').disabled).toBe(false);
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.querySelector('[data-github-linked]') !== null, 'the link');
    const puts = calls.filter(call => call.route === SET_ACCOUNTS);
    expect(puts).toHaveLength(1);
    expect(puts[0]?.params).toEqual({ id: ANSWERED.id });
    expect(puts[0]?.body).toEqual({ accounts: ['acc_2'] });
    expect(linked).toEqual([['acc_2']]);
    expect(calls.some(call => call.route === WRITE)).toBe(false);
    expect(calls.some(call => call.route.includes('owner-map'))).toBe(false);
    // Once linked, the words say who ferrets push as, and that the check is still to come.
    expect(must(mounted.container.querySelector('[data-github-saved]'), 'the line').textContent).toContain(
      'Ferrets here push as @hubot.',
    );
    expect(must(mounted.container.querySelector('[data-github-check-line]'), 'the line').textContent).toContain(
      'push check is coming',
    );
    expect(mounted.container.querySelector('[data-github-skip-line]')).toBeNull();
    await mounted.unmount();
  });

  it('keeps a save in flight when a connection finishes meanwhile, and says the account the daemon saved', async () => {
    let connected = false;
    let release: (answer: unknown) => void = () => undefined;
    const linked: string[][] = [];
    const { mounted, calls } = await open(
      {
        [ACCOUNTS]: () => [account('acc_1', 'octocat'), ...(connected ? [account('acc_3', 'newcomer')] : [])],
        [SET_ACCOUNTS]: () => new Promise(resolve => (release = resolve)),
      },
      { provided: card([]), linked },
    );
    await listed(mounted);
    await pick(mounted, 'acc_1');
    await press(must(mounted.container.querySelector('[data-github-more]'), 'the button'));
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.textContent?.includes('Linking account…') === true, 'the save in flight');
    // The connection for another account finishes while the save is still out.
    connected = true;
    await press(must(mounted.container.querySelector('[data-fake-connect]'), 'the card'));
    await settled(mounted, () => radio(mounted, 'acc_3').checked, 'the new account picked');
    // The save is still busy: the draft did not cancel it, and it was not sent twice.
    expect(mounted.container.textContent).toContain('Linking account…');
    expect(calls.filter(call => call.route === SET_ACCOUNTS)).toHaveLength(1);
    await interact(async () => release({ ...ANSWERED, accounts: ['acc_1'] }));
    await settled(mounted, c => c.querySelector('[data-github-linked]') !== null, 'the link');
    const saved = must(mounted.container.querySelector('[data-github-saved]'), 'the saved line').textContent ?? '';
    expect(saved).toContain('Ferrets here push as @octocat.');
    expect(saved).not.toContain('newcomer');
    expect(linked).toEqual([['acc_1']]);
    await mounted.unmount();
  });

  it('links an account with no push key without claiming ferrets push as it, and keeps the key control', async () => {
    const { mounted } = await open({
      [ACCOUNTS]: [account('acc_1', 'octocat', false)],
      [KEYS]: { fingerprint: 'SHA256:abc', registered: ['auth', 'signing'] },
    });
    await listed(mounted);
    await pick(mounted, 'acc_1');
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.querySelector('[data-github-linked]') !== null, 'the link');
    const line = must(mounted.container.querySelector('[data-github-saved]'), 'the saved line');
    expect(line.getAttribute('data-github-pushes')).toBe('false');
    expect(line.textContent).not.toContain('push as');
    expect(line.textContent).toContain('no push key yet');
    expect(mounted.container.querySelector('[data-github-key="missing"]')).not.toBeNull();
    // Once the key is made, the claim is true and is said.
    await press(button(mounted, 'Set up push and signing'));
    await settled(mounted, c => c.querySelector('[data-github-pushes="true"]') !== null, 'the claim');
    expect(must(mounted.container.querySelector('[data-github-saved]'), 'the line').textContent).toContain(
      'Ferrets here push as @octocat.',
    );
    await mounted.unmount();
  });

  it('treats a signing-only account as having no push key, and offers the key', async () => {
    const signingOnly = { id: 'acc_1', login: 'octocat', keys: { signing: { id: 2 } } };
    const { mounted } = await open({ [ACCOUNTS]: [signingOnly] });
    await listed(mounted);
    await pick(mounted, 'acc_1');
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.querySelector('[data-github-linked]') !== null, 'the link');
    expect(mounted.container.querySelector('[data-github-saved]')?.textContent).not.toContain('push as');
    expect(mounted.container.querySelector('[data-github-key="missing"]')).not.toBeNull();
    expect(button(mounted, 'Set up push and signing').disabled).toBe(false);
    await mounted.unmount();
  });

  it('keeps showing the saved account while a different one is previewed', async () => {
    const { mounted } = await open({}, { project: { ...ANSWERED, accounts: ['acc_1'] } });
    await listed(mounted);
    await pick(mounted, 'acc_2');
    expect(radio(mounted, 'acc_2').checked).toBe(true);
    expect(must(mounted.container.querySelector('[data-github-saved]'), 'the saved line').textContent).toContain(
      'Ferrets here push as @octocat.',
    );
    expect(mounted.container.querySelector('[data-github-skip-line]')).toBeNull();
    await mounted.unmount();
  });

  it('says what skipping means until an account is linked', async () => {
    const { mounted } = await open({});
    await listed(mounted);
    expect(must(mounted.container.querySelector('[data-github-skip-line]'), 'the line').textContent).toBe(
      'Until you set this up, ferrets here push with your own SSH setup, unchecked.',
    );
    await mounted.unmount();
  });

  it('starts on the account the project already has, and keeps an account a repo names for itself', async () => {
    const linked: string[][] = [];
    const { mounted, calls } = await open(
      { [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['acc_1', 'acc_2'] } },
      {
        linked,
        project: { ...ANSWERED, accounts: ['acc_2'] },
        repos: [{ ...repo('a', 'o', 'one'), account: 'acc_2' }, repo('b', 'o', 'two')],
      },
    );
    await listed(mounted);
    expect(radio(mounted, 'acc_2').checked).toBe(true);
    await pick(mounted, 'acc_1');
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.querySelector('[data-github-linked]') !== null, 'the link');
    expect(calls.find(call => call.route === SET_ACCOUNTS)?.body).toEqual({ accounts: ['acc_1', 'acc_2'] });
    await mounted.unmount();
  });

  it('shows the connect card, and nothing to pick, when no account is connected; a connected account is picked', async () => {
    let connected = false;
    const seen: ProjectsConnectAccountProps[] = [];
    const { mounted } = await open(
      { [ACCOUNTS]: () => (connected ? [account('acc_3', 'newcomer')] : []) },
      { provided: card(seen) },
    );
    await settled(mounted, c => c.querySelector('[data-github-connect]') !== null, 'the card');
    expect(mounted.container.querySelector('[data-github-accounts]')).toBeNull();
    expect(button(mounted, 'Use this account').disabled).toBe(true);
    connected = true;
    await press(must(mounted.container.querySelector('[data-fake-connect]'), 'the card'));
    await listed(mounted);
    expect(radio(mounted, 'acc_3').checked).toBe(true);
    expect(button(mounted, 'Use this account').disabled).toBe(false);
    await mounted.unmount();
  });

  it('says connecting is not available when no plugin provides the card', async () => {
    const { mounted } = await open({ [ACCOUNTS]: [] });
    await settled(mounted, c => c.querySelector('[data-github-connect]') !== null, 'the card');
    expect(mounted.container.querySelector('[data-connect-account="unavailable"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('offers to connect another account beside the list, and the new one is picked', async () => {
    let connected = false;
    const { mounted } = await open(
      {
        [ACCOUNTS]: () => [account('acc_1', 'octocat'), ...(connected ? [account('acc_3', 'newcomer')] : [])],
      },
      { provided: card([]) },
    );
    await listed(mounted);
    await press(must(mounted.container.querySelector('[data-github-more]'), 'the button'));
    connected = true;
    await press(must(mounted.container.querySelector('[data-fake-connect]'), 'the card'));
    await settled(mounted, () => radio(mounted, 'acc_3').checked, 'the new account picked');
    await mounted.unmount();
  });

  it('offers a push key to a picked account without one, shows the key made, and states a refusal as worded', async () => {
    const { mounted, calls } = await open({
      [ACCOUNTS]: [account('acc_1', 'octocat', false)],
      [KEYS]: refusal(409, 'GitHub refused the key (it may already be used by another account)', 'key_refused'),
    });
    await listed(mounted);
    expect(mounted.container.querySelector('[data-github-key]')).toBeNull();
    await pick(mounted, 'acc_1');
    expect(must(mounted.container.querySelector('[data-github-key]'), 'the key line').textContent).toContain(
      'no push key',
    );
    // A missing key does not block the press: the project can be set up and the key added after.
    expect(button(mounted, 'Use this account').disabled).toBe(false);
    await press(button(mounted, 'Set up push and signing'));
    await settled(mounted, c => (c.textContent ?? '').includes('GitHub refused the key'), 'the refusal');
    expect(calls.find(call => call.route === KEYS)).toMatchObject({
      params: { id: 'acc_1' },
      body: { purpose: 'both' },
    });
    await mounted.unmount();

    const ok = await open({
      [ACCOUNTS]: [account('acc_1', 'octocat', false)],
      [KEYS]: { fingerprint: 'SHA256:abc', registered: ['auth', 'signing'] },
    });
    await listed(ok.mounted);
    await pick(ok.mounted, 'acc_1');
    await press(button(ok.mounted, 'Set up push and signing'));
    await settled(ok.mounted, c => (c.textContent ?? '').includes('SHA256:abc'), 'the key');
    await ok.mounted.unmount();
  });

  it('shows the daemon’s refusal of the link beside Next and keeps the step', async () => {
    const linked: string[][] = [];
    const { mounted } = await open({ [SET_ACCOUNTS]: refusal(403, 'this needs a passkey first') }, { linked });
    await listed(mounted);
    await pick(mounted, 'acc_1');
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.querySelector('[data-github-refused]') !== null, 'the refusal');
    expect(must(mounted.container.querySelector('[data-github-refused]'), 'it').textContent).toContain(
      'this needs a passkey first',
    );
    expect(linked).toEqual([]);
    expect(button(mounted, 'Use this account').disabled).toBe(false);
    await mounted.unmount();
  });

  it('reads the connected accounts only on a press when the machine wants the passkey', async () => {
    const inner = scripted({ [ACCOUNTS]: [account('acc_1', 'octocat')] });
    const asking: ProjectsClient = {
      call: <Answer,>(route: string, init?: { readonly quiet?: boolean }) =>
        route === ACCOUNTS && init?.quiet !== false
          ? Promise.reject(refusal(403, 'passkey first', 'grant_step_up_required'))
          : inner.call<Answer>(route, init as never),
    } as ProjectsClient;
    const { mounted } = await open({}, { client: asking });
    await settled(mounted, c => c.querySelector('[data-create-accounts-step-up]') !== null, 'the press');
    expect(button(mounted, 'Use this account').disabled).toBe(true);
    await press(button(mounted, 'Confirm it’s you to see this'));
    await listed(mounted);
    expect(mounted.container.querySelector('[data-create-accounts-step-up]')).toBeNull();
    await mounted.unmount();
  });

  it('says a failed read of the accounts in the daemon’s words', async () => {
    const { mounted } = await open({ [ACCOUNTS]: refusal(500, 'the vault is locked') });
    await settled(mounted, c => c.querySelector('[data-create-accounts-error]') !== null, 'the error');
    expect(must(mounted.container.querySelector('[data-create-accounts-error]'), 'it').textContent).toContain(
      'the vault is locked',
    );
    expect(button(mounted, 'Use this account').disabled).toBe(true);
    await mounted.unmount();
  });

  it('is only Next for a project with no GitHub repos, and never links one', async () => {
    const nexts: string[] = [];
    const { mounted, calls } = await open({}, { repos: [{ path: 'x' }], nexts });
    expect(mounted.container.querySelector('[data-github="none"]')).not.toBeNull();
    await press(button(mounted, 'Next'));
    expect(nexts).toEqual(['next']);
    expect(calls.some(call => call.route === SET_ACCOUNTS)).toBe(false);
    await mounted.unmount();
  });
});

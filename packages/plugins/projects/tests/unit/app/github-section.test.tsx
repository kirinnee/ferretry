/**
 * The GitHub step body: the person picks ONE connected account by hand, one press links it, and nothing is proposed from
 * SSH nicknames or written to a machine-wide file.
 */
import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { ProjectRepo, ProjectsConnectAccount, ProjectsConnectAccountProps } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { CREATE_STEPS, createProgress } from '../../../app/features/create-project/create-project-model.ts';
import type { KeyFollow } from '../../../app/features/project-setup/sections/github-section.tsx';
import { GithubStep } from '../../../app/features/create-project/github-step.tsx';
import { useGitAccounts } from '../../../app/features/create-project/use-git-accounts.ts';
import { ANSWERED, type Call, clickEvent, refusal, scripted } from './support/client.ts';

const ACCOUNTS = 'GET /v1/git-accounts';
const SET_ACCOUNTS = 'PUT /v1/projects/:id/accounts';
const WRITE = 'PUT /v1/config/file';

const account = (id: string, login: string) => ({ id, login });
const repo = (path: string, owner: string, name: string, via?: string): ProjectRepo => ({
  path,
  remote: `https://github.com/${owner}/${name}`,
  provider: 'github',
  ...(via === undefined ? {} : { via }),
});
// Repos written with SSH nicknames: the step must not look at them at all.
const REPOS = [repo('a', 'AcmeHarbor', 'one', 'github-acorn'), repo('b', 'AcmeHarbor', 'two', 'github-acorn')];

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
  keyFollow?: KeyFollow;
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
      keyFollow={props.keyFollow ?? { firstMs: 1, maxMs: 2, budgetMs: 400, wait: async () => undefined }}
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
    keyFollow?: KeyFollow;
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
      {...(options.keyFollow === undefined ? {} : { keyFollow: options.keyFollow })}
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
    // No nickname proposal, no config file read or written.
    expect(calls.map(call => call.route)).toEqual([ACCOUNTS]);
    await mounted.unmount();
  });

  it('links the picked account with one press: accounts is just that id, and no machine-wide file is written', async () => {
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
    // Once linked, the words say who ferrets push as, and that the check is on.
    expect(must(mounted.container.querySelector('[data-github-saved]'), 'the line').textContent).toContain(
      'Ferrets here push as @hubot.',
    );
    expect(must(mounted.container.querySelector('[data-github-check-line]'), 'the line').textContent).toContain(
      "checks this project's pushes and GitHub writes against its repos",
    );
    expect(mounted.container.querySelector('[data-github-skip-line]')).toBeNull();
    await mounted.unmount();
  });

  it('says under a linked account what Git accounts knows of a missing gh, at the moment it is linked and not before', async () => {
    const provided = { ...card([]), ghMissing: () => <p data-fake-gh="">gh is missing</p> };
    const { mounted } = await open({ [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['acc_2'] } }, { provided });
    await listed(mounted);
    await pick(mounted, 'acc_2');
    expect(mounted.container.querySelector('[data-fake-gh]')).toBeNull();
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.querySelector('[data-github-linked]') !== null, 'the link');
    expect(mounted.container.querySelector('[data-fake-gh]')).not.toBeNull();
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

  it('asks for no key (the project gets its own when it is linked) and says so, with the one SAML step, once the key record confirms it', async () => {
    const checked: unknown[] = [];
    const { mounted, calls } = await open(
      { [ACCOUNTS]: [account('acc_1', 'octocat')] },
      {
        provided: {
          panel: () => null,
          projectKeyStatus: async (project, accounts) => {
            checked.push({ project, accounts });
            return { phase: 'ready' };
          },
        },
      },
    );
    await listed(mounted);
    await pick(mounted, 'acc_1');
    expect(mounted.container.textContent).not.toContain('push key');
    expect(button(mounted, 'Use this account').disabled).toBe(false);
    expect(mounted.container.querySelector('[data-github-key-sentence]')).toBeNull();
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.querySelector('[data-github-key-sentence]') !== null, 'the key sentence');
    const sentence = must(mounted.container.querySelector('[data-github-key-sentence]'), 'it').textContent ?? '';
    expect(sentence).toContain('Ferretry made a key for this project on @octocat.');
    expect(sentence).toContain('On SAML-SSO orgs, authorise it once');
    expect(mounted.container.querySelector('a[href="https://github.com/settings/keys"]')).not.toBeNull();
    // The key itself is the daemon's: nothing here asks any route to make one.
    expect(calls.some(call => call.route.startsWith('POST') && call.route.includes('/keys'))).toBe(false);
    expect(checked).toContainEqual({ project: ANSWERED.id, accounts: ['acc_1'] });
    await mounted.unmount();
  });

  it('keeps success words hidden until the key record confirms it, and says why provisioning failed', async () => {
    const { mounted } = await open(
      { [ACCOUNTS]: [account('acc_1', 'octocat')] },
      {
        provided: {
          panel: () => null,
          projectKeyStatus: async () => ({ phase: 'failed', message: 'GitHub refused the key' }),
        },
      },
    );
    await listed(mounted);
    await pick(mounted, 'acc_1');
    await press(button(mounted, 'Use this account'));
    await settled(
      mounted,
      c => (c.querySelector('[data-github-key-status]')?.textContent ?? '').includes('GitHub refused'),
      'the key refusal',
    );
    expect(mounted.container.querySelector('[data-github-key-sentence]')).toBeNull();
    await mounted.unmount();
  });

  it('says the key is being made while it waits, and "still working" only when the wait runs out', async () => {
    let reads = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let held = true;
    const { mounted } = await open(
      { [ACCOUNTS]: [account('acc_1', 'octocat')] },
      {
        // The first wait is held, so the screen can be read while the key is still pending.
        keyFollow: { firstMs: 1, maxMs: 2, budgetMs: 400, wait: () => (held ? gate : Promise.resolve()) },
        provided: {
          panel: () => null,
          projectKeyStatus: async () => {
            reads += 1;
            return { phase: 'waiting' };
          },
        },
      },
    );
    await listed(mounted);
    await pick(mounted, 'acc_1');
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.querySelector('[data-github-key-status]') !== null, 'the pending key');
    expect(mounted.container.querySelector('[data-github-key-status]')?.textContent).toContain('being made');
    held = false;
    release();
    await settled(
      mounted,
      c => (c.querySelector('[data-github-key-status]')?.textContent ?? '').includes('still working'),
      'the budget to run out',
    );
    expect(mounted.container.querySelector('[data-github-key-status]')?.textContent).toContain(
      'check the account screen',
    );
    expect(reads).toBeGreaterThan(20);
    expect(mounted.container.querySelector('[data-github-key-sentence]')).toBeNull();
    await mounted.unmount();
  });

  it('keeps reading past the old window: a key that is ready after 40 reads replaces "being made"', async () => {
    let reads = 0;
    const { mounted } = await open(
      { [ACCOUNTS]: [account('acc_1', 'octocat')] },
      {
        provided: {
          panel: () => null,
          projectKeyStatus: async () => {
            reads += 1;
            return reads > 40 ? { phase: 'ready' } : { phase: 'waiting' };
          },
        },
      },
    );
    await listed(mounted);
    await pick(mounted, 'acc_1');
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.querySelector('[data-github-key-sentence]') !== null, 'the key sentence');
    expect(reads).toBe(41);
    expect(mounted.container.querySelector('[data-github-key-status]')).toBeNull();
    await mounted.unmount();
  });

  it('keeps reading past the old window: a refusal that arrives after 40 reads replaces "being made"', async () => {
    let reads = 0;
    const { mounted } = await open(
      { [ACCOUNTS]: [account('acc_1', 'octocat')] },
      {
        provided: {
          panel: () => null,
          projectKeyStatus: async () => {
            reads += 1;
            return reads > 40 ? { phase: 'failed', message: 'GitHub refused the key' } : { phase: 'waiting' };
          },
        },
      },
    );
    await listed(mounted);
    await pick(mounted, 'acc_1');
    await press(button(mounted, 'Use this account'));
    await settled(
      mounted,
      c => (c.querySelector('[data-github-key-status]')?.textContent ?? '').includes('GitHub refused'),
      'the late refusal',
    );
    expect(reads).toBe(41);
    expect(mounted.container.querySelector('[data-github-key-sentence]')).toBeNull();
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
      'Without one, ferrets use the Git access this computer already has.',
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
    // No account to link: the page draws no Use button, and Next is lit (never a dead page).
    expect([...mounted.container.querySelectorAll('button')].some(b => b.textContent === 'Use this account')).toBe(
      false,
    );
    expect(button(mounted, 'Next').disabled).toBe(false);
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
    // No account to link: the page draws no Use button, and Next is lit (never a dead page).
    expect([...mounted.container.querySelectorAll('button')].some(b => b.textContent === 'Use this account')).toBe(
      false,
    );
    expect(button(mounted, 'Next').disabled).toBe(false);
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
    // No account to link: the page draws no Use button, and Next is lit (never a dead page).
    expect([...mounted.container.querySelectorAll('button')].some(b => b.textContent === 'Use this account')).toBe(
      false,
    );
    expect(button(mounted, 'Next').disabled).toBe(false);
    await mounted.unmount();
  });

  it('with no GitHub repos says so, still draws the account area, and Next goes on without linking', async () => {
    const nexts: string[] = [];
    const { mounted, calls } = await open({}, { repos: [{ path: 'x' }], nexts });
    expect(mounted.container.querySelector('[data-github-no-repos]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-github-connect], [data-github-accounts]')).not.toBeNull();
    await press(button(mounted, 'Next'));
    expect(nexts).toEqual(['next']);
    expect(calls.some(call => call.route === SET_ACCOUNTS)).toBe(false);
    await mounted.unmount();
  });
});

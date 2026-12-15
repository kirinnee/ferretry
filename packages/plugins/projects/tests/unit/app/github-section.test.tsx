/**
 * The GitHub step's body (B5-19 S9): the owner → account lines from Git accounts' proposal, the one press that writes the
 * map and links the accounts, and every state a line can be in (ready, connect as that login, pick).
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
import { choose } from './support/select-box.ts';

const ACCOUNTS = 'GET /v1/git-accounts';
const PROPOSE = 'POST /v1/git-accounts/owner-map/proposals';
const FETCH = 'GET /v1/git-accounts/owner-map/proposals/:id';
const SET_ACCOUNTS = 'PUT /v1/projects/:id/accounts';
const READ = 'GET /v1/config/file';
const WRITE = 'PUT /v1/config/file';

const account = (id: string, login: string) => ({ id, login });
const repo = (path: string, owner: string, name: string, via?: string): ProjectRepo => ({
  path,
  remote: `https://github.com/${owner}/${name}`,
  provider: 'github',
  ...(via === undefined ? {} : { via }),
});
const done = (rows: readonly Record<string, unknown>[], checks: readonly Record<string, unknown>[] = []) => ({
  id: 'proposal-0000000001',
  status: 'done',
  checks,
  rows,
});
const atomi = { owner: 'AtomiCloud', login: 'octocat', accountId: 'github-1', repos: 2, via: 'github-atomi' };
const REPOS = [repo('a', 'AtomiCloud', 'one', 'github-atomi'), repo('b', 'AtomiCloud', 'two', 'github-atomi')];

const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const settled = (mounted: Mounted, ready: (c: HTMLElement) => boolean, what: string) =>
  settleUntil(() => ready(mounted.container), what, interact);
const button = (mounted: Mounted, text: string): HTMLButtonElement =>
  must(
    [...mounted.container.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === text),
    `the "${text}" button`,
  );

const card = (seen: ProjectsConnectAccountProps[], approve = 'github-3'): ProjectsConnectAccount => ({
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
  keyFollow?: KeyFollow;
}) {
  const accounts = useGitAccounts(props.client);
  return (
    <GithubStep
      client={props.client}
      connectAccount={props.provided}
      project={ANSWERED}
      repos={props.repos}
      progress={createProgress('github', CREATE_STEPS)}
      accounts={accounts}
      onLinked={ids => props.linked?.push([...ids])}
      onNext={() => props.nexts?.push('next')}
      follow={{ pollMs: 1, wait: async () => undefined }}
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
    keyFollow?: KeyFollow;
  } = {},
) => {
  const calls: Call[] = [];
  const client =
    options.client ??
    scripted(
      {
        [ACCOUNTS]: [account('github-1', 'octocat')],
        [READ]: { exists: false, text: '', etag: 'absent' },
        [WRITE]: { outcome: 'applied' },
        [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['github-1'] },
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
      {...(options.keyFollow === undefined ? {} : { keyFollow: options.keyFollow })}
    />,
  );
  return { mounted, calls };
};
const owner = (mounted: Mounted, name: string) =>
  must(mounted.container.querySelector(`[data-github-owner="${name}"]`), `the ${name} line`);
const lines = (mounted: Mounted) => settled(mounted, c => c.querySelector('[data-github-owner]') !== null, 'the lines');

describe('the GitHub step body', () => {
  it('follows a proposal that is still running, then draws its answer', async () => {
    let polls = 0;
    const { mounted } = await open({
      [PROPOSE]: { ...done([]), status: 'running', checks: [{ alias: 'github-atomi', state: 'checking' }] },
      [FETCH]: () => (++polls < 2 ? { ...done([]), status: 'running' } : done([atomi])),
    });
    await lines(mounted);
    expect(polls).toBe(2);
    expect(owner(mounted, 'AtomiCloud').textContent).toContain('AtomiCloud → @octocat');
    await mounted.unmount();
  });

  it('keeps "Use these" locked until every owner has an account, and a pick unlocks it', async () => {
    const { mounted, calls } = await open(
      {
        [PROPOSE]: done([atomi, { owner: 'ProtoDurian', repos: 1, via: 'github-durian' }]),
        [ACCOUNTS]: [account('github-1', 'octocat'), account('github-2', 'hubot')],
      },
      { repos: [...REPOS, repo('c', 'ProtoDurian', 'app', 'github-durian')] },
    );
    await lines(mounted);
    expect(button(mounted, 'Use these').disabled).toBe(true);
    expect(owner(mounted, 'ProtoDurian').textContent).toContain('Who acts for ProtoDurian?');
    await choose(must(owner(mounted, 'ProtoDurian').querySelector('[role="combobox"]'), 'the dropdown'), '@hubot');
    await settled(mounted, () => !button(mounted, 'Use these').disabled, 'the unlock');
    await press(button(mounted, 'Use these'));
    await settled(mounted, c => c.querySelector('[data-github-linked]') !== null, 'the link');
    const write = calls.find(call => call.route === WRITE)?.body as { text: string };
    expect(write.text).toBe('owners:\n  "AtomiCloud": "github-1"\n  "ProtoDurian": "github-2"\n');
    // The account with the most repos comes first: it is the project's default.
    expect(calls.find(call => call.route === SET_ACCOUNTS)?.body).toEqual({ accounts: ['github-1', 'github-2'] });
    await mounted.unmount();
  });

  it('says a failed check in the daemon’s words and asks the person to pick, with every owner a pick', async () => {
    const { mounted } = await open({ [PROPOSE]: refusal(503, 'Git accounts is off on this machine') });
    await settled(mounted, c => c.querySelector('[data-github-proposal-failed]') !== null, 'the failure');
    expect(must(mounted.container.querySelector('[data-github-proposal-failed]'), 'it').textContent).toContain(
      'Git accounts is off on this machine',
    );
    await lines(mounted);
    expect(owner(mounted, 'AtomiCloud').querySelector('[data-github-chip="pick"]')).not.toBeNull();
    expect(owner(mounted, 'AtomiCloud').textContent).toContain('from your github-atomi key');
    await mounted.unmount();
  });

  it('names a host that could not say who it is, and offers the pick', async () => {
    const { mounted } = await open({
      [PROPOSE]: done([
        {
          owner: 'AtomiCloud',
          repos: 2,
          via: 'github-atomi',
          problem: { code: 'needs_passphrase', message: 'the key needs your passphrase' },
        },
      ]),
    });
    await lines(mounted);
    expect(must(owner(mounted, 'AtomiCloud').querySelector('[data-github-problem]'), 'it').textContent).toBe(
      "Couldn't check: the key needs your passphrase",
    );
    expect(owner(mounted, 'AtomiCloud').querySelector('[data-github-chip="pick"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('asks Git accounts’ card for exactly the login it needs, and the connected account makes the line ready', async () => {
    let connected = false;
    const seen: ProjectsConnectAccountProps[] = [];
    const { mounted } = await open(
      {
        [PROPOSE]: done([{ owner: 'AtomiCloud', login: 'newcomer', repos: 2, via: 'github-atomi' }]),
        [ACCOUNTS]: () => [account('github-1', 'octocat'), ...(connected ? [account('github-3', 'newcomer')] : [])],
      },
      { provided: card(seen) },
    );
    await lines(mounted);
    expect(owner(mounted, 'AtomiCloud').textContent).toContain('AtomiCloud → @newcomer');
    expect(owner(mounted, 'AtomiCloud').textContent).toContain('not connected');
    expect(seen.at(-1)?.expectedLogin).toBe('newcomer');
    connected = true;
    await press(must(mounted.container.querySelector('[data-fake-connect]'), 'the card'));
    await settled(mounted, c => c.querySelector('[data-github-chip="ready"]') !== null, 'the account');
    expect(button(mounted, 'Use these').disabled).toBe(false);
    await mounted.unmount();
  });

  it('says connecting is not available when no plugin provides the card', async () => {
    const { mounted } = await open({
      [PROPOSE]: done([{ owner: 'AtomiCloud', login: 'newcomer', repos: 2, via: 'github-atomi' }]),
    });
    await lines(mounted);
    expect(mounted.container.querySelector('[data-connect-account="unavailable"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('asks for no key (the project gets its own when it is linked) and says so, with the one SAML step, once the link is made', async () => {
    const checked: unknown[] = [];
    const { mounted, calls } = await open(
      { [PROPOSE]: done([atomi]), [ACCOUNTS]: [account('github-1', 'octocat')] },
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
    await lines(mounted);
    expect(owner(mounted, 'AtomiCloud').textContent).not.toContain('push key');
    expect(button(mounted, 'Use these').disabled).toBe(false);
    expect(mounted.container.querySelector('[data-github-key-sentence]')).toBeNull();
    await press(button(mounted, 'Use these'));
    await settled(mounted, c => c.querySelector('[data-github-key-sentence]') !== null, 'the key sentence');
    const sentence = must(mounted.container.querySelector('[data-github-key-sentence]'), 'it').textContent ?? '';
    expect(sentence).toContain('Ferretry made a key for this project on @octocat.');
    expect(sentence).toContain('On SAML-SSO orgs, authorise it once');
    expect(mounted.container.querySelector('a[href="https://github.com/settings/keys"]')).not.toBeNull();
    // The key itself is the daemon's: nothing here asks any route to make one.
    expect(calls.some(call => call.route.startsWith('POST') && call.route.includes('/keys'))).toBe(false);
    expect(checked).toContainEqual({ project: ANSWERED.id, accounts: ['github-1'] });
    await mounted.unmount();
  });

  it('keeps success words hidden until the key record confirms it, and says why provisioning failed', async () => {
    const { mounted } = await open(
      { [PROPOSE]: done([atomi]) },
      {
        provided: {
          panel: () => null,
          projectKeyStatus: async () => ({ phase: 'failed', message: 'GitHub refused the key' }),
        },
      },
    );
    await lines(mounted);
    await press(button(mounted, 'Use these'));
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
      { [PROPOSE]: done([atomi]) },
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
    await lines(mounted);
    await press(button(mounted, 'Use these'));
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
      { [PROPOSE]: done([atomi]) },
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
    await lines(mounted);
    await press(button(mounted, 'Use these'));
    await settled(mounted, c => c.querySelector('[data-github-key-sentence]') !== null, 'the key sentence');
    expect(reads).toBe(41);
    expect(mounted.container.querySelector('[data-github-key-status]')).toBeNull();
    await mounted.unmount();
  });

  it('keeps reading past the old window: a refusal that arrives after 40 reads replaces "being made"', async () => {
    let reads = 0;
    const { mounted } = await open(
      { [PROPOSE]: done([atomi]) },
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
    await lines(mounted);
    await press(button(mounted, 'Use these'));
    await settled(
      mounted,
      c => (c.querySelector('[data-github-key-status]')?.textContent ?? '').includes('GitHub refused'),
      'the late refusal',
    );
    expect(reads).toBe(41);
    expect(mounted.container.querySelector('[data-github-key-sentence]')).toBeNull();
    await mounted.unmount();
  });

  it('shows the daemon’s refusal of the link beside Next and keeps the step', async () => {
    const linked: string[][] = [];
    const { mounted } = await open(
      { [PROPOSE]: done([atomi]), [SET_ACCOUNTS]: refusal(403, 'this needs a passkey first') },
      { linked },
    );
    await lines(mounted);
    await press(button(mounted, 'Use these'));
    await settled(mounted, c => c.querySelector('[data-github-refused]') !== null, 'the refusal');
    expect(must(mounted.container.querySelector('[data-github-refused]'), 'it').textContent).toContain(
      'this needs a passkey first',
    );
    expect(linked).toEqual([]);
    expect(button(mounted, 'Use these').disabled).toBe(false);
    await mounted.unmount();
  });

  it('says when the owner map change is waiting for the owner, and still links', async () => {
    const linked: string[][] = [];
    const { mounted } = await open({ [PROPOSE]: done([atomi]), [WRITE]: { outcome: 'pending' } }, { linked });
    await lines(mounted);
    await press(button(mounted, 'Use these'));
    await settled(mounted, c => c.querySelector('[data-github-linked]') !== null, 'the link');
    expect(must(mounted.container.querySelector('[data-github-linked]'), 'it').textContent).toContain(
      'waiting for the owner',
    );
    expect(linked).toEqual([['github-1']]);
    await mounted.unmount();
  });

  it('writes no map entry that is already there, and keeps the accounts the project already has', async () => {
    const { mounted, calls } = await open({
      [PROPOSE]: done([atomi]),
      [READ]: { exists: true, text: '# mine\nowners:\n  atomicloud: github-1 # note\n', etag: 'e1' },
    });
    await lines(mounted);
    await press(button(mounted, 'Use these'));
    await settled(mounted, c => c.querySelector('[data-github-linked]') !== null, 'the link');
    expect(calls.some(call => call.route === WRITE)).toBe(false);
    await mounted.unmount();
  });

  it('reads the connected accounts only on a press when the machine wants the passkey', async () => {
    const inner = scripted({
      [PROPOSE]: done([atomi]),
      [ACCOUNTS]: [account('github-1', 'octocat')],
      [READ]: { exists: false, text: '', etag: 'absent' },
    });
    const asking: ProjectsClient = {
      call: <Answer,>(route: string, init?: { readonly quiet?: boolean }) =>
        route === ACCOUNTS && init?.quiet !== false
          ? Promise.reject(refusal(403, 'passkey first', 'grant_step_up_required'))
          : inner.call<Answer>(route, init as never),
    } as ProjectsClient;
    const { mounted } = await open({}, { client: asking });
    await settled(mounted, c => c.querySelector('[data-create-accounts-step-up]') !== null, 'the press');
    expect(button(mounted, 'Use these').disabled).toBe(true);
    await press(button(mounted, 'Confirm it’s you to see this'));
    await lines(mounted);
    expect(mounted.container.querySelector('[data-create-accounts-step-up]')).toBeNull();
    await mounted.unmount();
  });

  it('says a failed read of the accounts in the daemon’s words', async () => {
    const { mounted } = await open({ [PROPOSE]: done([atomi]), [ACCOUNTS]: refusal(500, 'the vault is locked') });
    await settled(mounted, c => c.querySelector('[data-create-accounts-error]') !== null, 'the error');
    expect(must(mounted.container.querySelector('[data-create-accounts-error]'), 'it').textContent).toContain(
      'the vault is locked',
    );
    expect(button(mounted, 'Use these').disabled).toBe(true);
    await mounted.unmount();
  });

  it('is only Next for a project with no GitHub repos, and never asks Git accounts', async () => {
    const nexts: string[] = [];
    const { mounted, calls } = await open({}, { repos: [{ path: 'x' }], nexts });
    expect(mounted.container.querySelector('[data-github="none"]')).not.toBeNull();
    await press(button(mounted, 'Next'));
    expect(nexts).toEqual(['next']);
    expect(calls.some(call => call.route === PROPOSE)).toBe(false);
    await mounted.unmount();
  });
});

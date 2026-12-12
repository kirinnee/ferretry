import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import { PROJECTS_CONNECT_ACCOUNT_HOOK, ProjectRefSchema } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { BROAD_ROOT_WARNING } from '../../../app/lib/registration-model.ts';
import { CreateProjectFlow } from '../../../app/features/create-project/create-project-flow.tsx';
import { ProjectsPage } from '../../../app/views/projects-page.tsx';
import { ANSWERED, type Call, clickEvent, refusal, scripted, typeInto } from './support/client.ts';

const LIST = 'GET /v1/projects';
const FERRETS = 'GET /v1/ferrets';
const FOLDERS = 'GET /v1/projects/folders';
const REGISTER = 'POST /v1/projects';
const ACCOUNTS = 'GET /v1/git-accounts';
const SET_ACCOUNTS = 'PUT /v1/projects/:id/accounts';
const KEYS = 'POST /v1/git-accounts/:id/keys';
const PROJECT_ID = '33333333-3333-4333-8333-333333333333';
const REPOS = 'POST /v1/projects/:id/repos/scan';
const JOB = 'GET /v1/projects/jobs/:id';
/** The scan job the daemon answers: already done, carrying what it found. */
const scanned = (answer: unknown) => ({
  id: '77777777-7777-4777-8777-777777777777',
  kind: 'scan',
  phase: 'done',
  repos: answer,
  startedAt: '2026-12-12T09:00:00.000Z',
});
/** B3's own sentence for a 422 from GitHub (`git-accounts/daemon/features/ssh-keys/service.ts`): shown as the daemon worded it. */
const KEY_REFUSED = 'GitHub refused the key (it may already be used by another account)';

const listing = (path: string) => ({
  path,
  crumbs: [{ name: '~', path: '/home/k' }],
  entries: [],
  truncated: false,
});
const account = (id: string, login: string, keys: Record<string, unknown> = {}) => ({ id, login, keys });
const KEYED = { ssh: { githubKeyId: '1', title: 'Ferretry' } };

const page = (client: ReturnType<typeof scripted>) => (
  <RouterProvider>
    <ProjectsPage client={client} daemon="workstation" />
  </RouterProvider>
);
const settled = (mounted: Mounted, ready: (c: HTMLElement) => boolean, what: string) =>
  settleUntil(() => ready(mounted.container), what, interact);
const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const button = (mounted: Mounted, text: string): Element =>
  must(
    [...mounted.container.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === text),
    `the "${text}" button`,
  );
const step = (mounted: Mounted, name: string) =>
  settled(mounted, c => c.querySelector(`[data-create-step="${name}"]`) !== null, `the ${name} step`);

/** Reads the Repos step through (its Next waits for the scan), ending on the accounts page of the GitHub step. */
const pastRepos = async (mounted: Mounted): Promise<void> => {
  await step(mounted, 'repos');
  await settled(mounted, c => c.querySelector('[data-repos="ready"]') !== null, 'the repos read');
  await press(button(mounted, 'Next'));
  await step(mounted, 'accounts');
};

/** Opens the flow, picks the open folder and registers it, ending on the accounts step. */
const createAt = async (mounted: Mounted): Promise<void> => {
  await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
  await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
  await press(button(mounted, 'Next'));
  await step(mounted, 'name');
  await press(button(mounted, 'Create project'));
  await pastRepos(mounted);
};

const base = (calls: Call[], extra: Record<string, unknown> = {}) =>
  scripted(
    {
      [LIST]: [],
      [FERRETS]: [],
      [FOLDERS]: listing('/home/k/scratch'),
      [REGISTER]: ANSWERED,
      [REPOS]: scanned({ repos: [], truncated: false }),
      [ACCOUNTS]: [account('gha_1', 'octocat'), account('gha_2', 'hubot', KEYED)],
      ...extra,
    },
    calls,
  );

describe('Create a project', () => {
  it('goes folder → name → accounts → keys → done, linking in the order picked and keying only what has no key', async () => {
    const calls: Call[] = [];
    const client = base(calls, {
      [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['gha_2', 'gha_1'] },
      [KEYS]: { fingerprint: 'SHA256:abc', registered: ['auth', 'signing'] },
    });
    const mounted = await mount(page(client));
    await createAt(mounted);
    expect(calls.find(call => call.route === REGISTER)?.body).toEqual({
      kind: 'existing-folder',
      path: '/home/k/scratch',
    });

    await settled(mounted, c => c.querySelector('[data-create-account="gha_1"]') !== null, 'the accounts');
    // hubot first, then octocat: the first picked is the project's default.
    await press(must(mounted.container.querySelector('[data-create-account="gha_2"] input'), 'hubot'));
    await press(must(mounted.container.querySelector('[data-create-account="gha_1"] input'), 'octocat'));
    await press(button(mounted, 'Link these accounts'));
    await step(mounted, 'keys');
    const put = calls.find(call => call.route === SET_ACCOUNTS);
    expect(put?.params).toEqual({ id: ANSWERED.id });
    expect(put?.body).toEqual({ accounts: ['gha_2', 'gha_1'] });

    // Only the account with no key is offered one.
    expect(mounted.container.querySelector('[data-create-key-account="gha_2"]')).toBeNull();
    expect(must(mounted.container.querySelector('[data-create-keys-ready]'), 'the note').textContent).toContain(
      '@hubot already has a key',
    );
    await press(button(mounted, 'Set up push and signing'));
    await settled(mounted, c => (c.textContent ?? '').includes('SHA256:abc'), 'the key');
    expect(calls.find(call => call.route === KEYS)).toMatchObject({
      params: { id: 'gha_1' },
      body: { purpose: 'both' },
    });
    await press(button(mounted, 'Continue'));
    await step(mounted, 'defaults');
    await press(button(mounted, 'Next'));
    await step(mounted, 'done');
    expect(must(mounted.container.querySelector('[data-create-done]'), 'done').textContent).toContain(
      '/home/k/scratch',
    );
    expect(must(mounted.container.querySelector('h1'), 'the page title').textContent).toBe('scratch is ready');
    expect(mounted.container.querySelectorAll('[data-project-account]').length).toBe(2);
    // The page's Next opens the project through the router and closes the stepper.
    await press(button(mounted, 'Open the project'));
    expect(window.location.pathname).toBe(`/d/workstation/projects/${ANSWERED.id}`);
    expect(mounted.container.querySelector('[data-create-sheet]')).toBeNull();
    await mounted.unmount();
  });

  it('lets accounts be skipped: the project already exists', async () => {
    const calls: Call[] = [];
    const mounted = await mount(page(base(calls)));
    await createAt(mounted);
    await press(button(mounted, 'Skip for now'));
    await step(mounted, 'defaults');
    await press(button(mounted, 'Next'));
    await step(mounted, 'done');
    expect(calls.some(call => call.route === SET_ACCOUNTS)).toBe(false);
    expect(mounted.container.querySelector('[data-project-accounts="none"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('writes "setup finished" to the project’s settings file once it reaches Done, and a refusal of that changes nothing the person sees', async () => {
    const calls: Call[] = [];
    const mounted = await mount(
      page(
        base(calls, {
          'GET /v1/config/file': { exists: false, text: '', etag: 'absent' },
          'PUT /v1/config/file': { outcome: 'applied' },
        }),
      ),
    );
    await createAt(mounted);
    await press(button(mounted, 'Skip for now'));
    await step(mounted, 'defaults');
    await press(button(mounted, 'Next'));
    await step(mounted, 'done');
    await settled(mounted, () => calls.some(call => call.route === 'PUT /v1/config/file'), 'the settings write');
    const puts = calls.filter(call => call.route === 'PUT /v1/config/file');
    expect(puts).toHaveLength(1);
    const body = puts[0]?.body as { path: string; text: string; etag: string };
    expect(body.path).toBe(`projects/${ANSWERED.id}.yaml`);
    expect(body.etag).toBe('absent');
    expect(body.text).toMatch(/^setup:\n {2}completedAt: "\d{4}-\d{2}-\d{2}T[\d:.]+Z"\n$/u);
    await mounted.unmount();

    const refused = await mount(page(base([], { 'GET /v1/config/file': refusal(403, 'this needs a passkey first') })));
    await createAt(refused);
    await press(button(refused, 'Skip for now'));
    await step(refused, 'defaults');
    await press(button(refused, 'Next'));
    await step(refused, 'done');
    expect(must(refused.container.querySelector('h1'), 'the page title').textContent).toBe('scratch is ready');
    await refused.unmount();
  });

  it("states the daemon's refusal of the link and of a key as worded, and keeps the step", async () => {
    const client = base([], {
      [SET_ACCOUNTS]: refusal(403, 'this needs a passkey first'),
      [KEYS]: refusal(409, KEY_REFUSED, 'key_refused'),
    });
    const mounted = await mount(page(client));
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-create-account="gha_1"]') !== null, 'the accounts');
    await press(must(mounted.container.querySelector('[data-create-account="gha_1"] input'), 'octocat'));
    await press(button(mounted, 'Link this account'));
    await settled(mounted, c => (c.textContent ?? '').includes('this needs a passkey first'), 'the refusal');
    expect(mounted.container.querySelector('[data-create-step="accounts"]')).not.toBeNull();
    await mounted.unmount();

    const keyed = base([], {
      [SET_ACCOUNTS]: ANSWERED,
      [KEYS]: refusal(409, KEY_REFUSED, 'key_refused'),
    });
    const second = await mount(page(keyed));
    await createAt(second);
    await settled(second, c => c.querySelector('[data-create-account="gha_1"]') !== null, 'the accounts');
    await press(must(second.container.querySelector('[data-create-account="gha_1"] input'), 'octocat'));
    await press(button(second, 'Link this account'));
    await step(second, 'keys');
    await press(button(second, 'Set up push and signing'));
    await settled(second, c => (c.textContent ?? '').includes(KEY_REFUSED), 'the key refusal');
    await second.unmount();
  });

  it("mounts Git accounts' own connect card: the account it reports is listed and picked, with no copy of the flow here", async () => {
    let connected = false;
    const shown: number[] = [];
    // What Git accounts provides: a component given how many are connected and told which account was approved.
    const panel = ({ connected: count, onConnected }: { connected: number; onConnected: (id: string) => void }) => {
      shown.push(count);
      return (
        <button
          type="button"
          data-fake-connect=""
          onClick={() => {
            connected = true;
            onConnected('gha_3');
          }}
        >
          Connect
        </button>
      );
    };
    const client = base([], {
      [ACCOUNTS]: () => [account('gha_1', 'octocat'), ...(connected ? [account('gha_3', 'newcomer')] : [])],
    });
    const mounted = await mount(
      <WithAppHooks provided={{ [PROJECTS_CONNECT_ACCOUNT_HOOK]: { panel } }}>{page(client)}</WithAppHooks>,
    );
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-create-account="gha_1"]') !== null, 'the accounts');
    expect(shown.at(-1)).toBe(1);
    await press(must(mounted.container.querySelector('[data-fake-connect]'), 'the connect card'));
    await settled(mounted, c => c.querySelector('[data-create-account="gha_3"]') !== null, 'the new account listed');
    expect(
      must(mounted.container.querySelector<HTMLInputElement>('[data-create-account="gha_3"] input'), 'newcomer')
        .checked,
    ).toBe(true);
    await mounted.unmount();
  });

  it('says connecting is not available when no plugin provides the card, and the rest of the step still works', async () => {
    const mounted = await mount(page(base([])));
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-connect-account="unavailable"]') !== null, 'the note');
    expect(mounted.container.querySelector('[data-create-account="gha_1"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('says a failed read of the accounts in the daemon\u2019s words, and says when none are connected yet', async () => {
    const failed = await mount(page(base([], { [ACCOUNTS]: refusal(500, 'the vault is locked') })));
    await createAt(failed);
    await settled(failed, c => c.querySelector('[data-create-accounts-error]') !== null, 'the error');
    expect(must(failed.container.querySelector('[data-create-accounts-error]'), 'the error').textContent).toContain(
      'the vault is locked',
    );
    await failed.unmount();
    const empty = await mount(page(base([], { [ACCOUNTS]: [] })));
    await createAt(empty);
    await settled(empty, c => c.querySelector('[data-create-accounts-empty]') !== null, 'the empty note');
    await empty.unmount();
  });

  it('offers one passkey press when the account list was refused for want of the step-up, then lists them', async () => {
    const inner = base([]);
    // A read the page makes on its own is refused; only the person's press (`quiet: false`) is answered.
    const asking: ProjectsClient = {
      call: <Answer,>(route: string, init?: { readonly quiet?: boolean }) =>
        route === ACCOUNTS && init?.quiet !== false
          ? Promise.reject(refusal(403, 'passkey first', 'grant_step_up_required'))
          : inner.call<Answer>(route, init as never),
    } as ProjectsClient;
    const mounted = await mount(page(asking));
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-create-accounts-step-up]') !== null, 'the press');
    expect(mounted.container.querySelector('[data-create-accounts-error]')).toBeNull();
    await press(button(mounted, 'Confirm it’s you to see this'));
    await settled(mounted, c => c.querySelector('[data-create-account="gha_1"]') !== null, 'the accounts');
    expect(mounted.container.querySelector('[data-create-accounts-step-up]')).toBeNull();
    await mounted.unmount();
  });

  it('never calls an unread account list "already keyed": a just-connected account is "not checked yet" until the passkey press reads it', async () => {
    const calls: Call[] = [];
    const inner = base(calls, {
      [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['gha_3'] },
      [ACCOUNTS]: [account('gha_3', 'newcomer')],
      [KEYS]: { fingerprint: 'SHA256:new', registered: ['auth', 'signing'] },
    });
    // The list is its own passkey confirmation: only the person's press (`quiet: false`) is answered.
    const asking: ProjectsClient = {
      call: <Answer,>(route: string, init?: { readonly quiet?: boolean }) =>
        route === ACCOUNTS && init?.quiet !== false
          ? Promise.reject(refusal(403, 'passkey first', 'grant_step_up_required'))
          : inner.call<Answer>(route, init as never),
    } as ProjectsClient;
    const panel = ({ onConnected }: { connected: number; onConnected: (id: string) => void }) => (
      <button type="button" data-fake-connect="" onClick={() => onConnected('gha_3')}>
        Connect
      </button>
    );
    const mounted = await mount(
      <WithAppHooks provided={{ [PROJECTS_CONNECT_ACCOUNT_HOOK]: { panel } }}>{page(asking)}</WithAppHooks>,
    );
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-create-accounts-step-up]') !== null, 'the press');
    await press(must(mounted.container.querySelector('[data-fake-connect]'), 'the connect card'));
    await press(button(mounted, 'Link this account'));
    await step(mounted, 'keys');

    // Unknown is not "has a key": no claim, no key offer, only the way to check.
    expect(mounted.container.querySelector('[data-create-keys="none"]')).toBeNull();
    expect(mounted.container.querySelector('[data-create-keys-ready]')).toBeNull();
    expect(mounted.container.textContent).not.toContain('already has a key');
    expect(must(mounted.container.querySelector('[data-create-keys="unchecked"]'), 'the note').textContent).toContain(
      'Not checked yet',
    );
    await press(button(mounted, 'Confirm it’s you to see this'));
    await settled(mounted, c => c.querySelector('[data-create-key-account="gha_3"]') !== null, 'the key offer');
    expect(mounted.container.querySelector('[data-create-keys="unchecked"]')).toBeNull();
    await press(button(mounted, 'Set up push and signing'));
    await settled(mounted, c => (c.textContent ?? '').includes('SHA256:new'), 'the key');
    await mounted.unmount();
  });

  it('says every linked account already has a key only once the list was read and shows it', async () => {
    const mounted = await mount(page(base([], { [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['gha_2'] } })));
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-create-account="gha_2"]') !== null, 'the accounts');
    await press(must(mounted.container.querySelector('[data-create-account="gha_2"] input'), 'hubot'));
    await press(button(mounted, 'Link this account'));
    await step(mounted, 'keys');
    expect(must(mounted.container.querySelector('[data-create-keys="none"]'), 'the note').textContent).toContain(
      'already has a key',
    );
    expect(mounted.container.querySelector('[data-create-keys="unchecked"]')).toBeNull();
    await mounted.unmount();
  });

  it('keeps the confirm action on the done step when the account list is still unread, then names the links', async () => {
    const inner = base([], {
      [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['gha_3'] },
      [ACCOUNTS]: [account('gha_3', 'newcomer')],
    });
    const asking: ProjectsClient = {
      call: <Answer,>(route: string, init?: { readonly quiet?: boolean }) =>
        route === ACCOUNTS && init?.quiet !== false
          ? Promise.reject(refusal(403, 'passkey first', 'grant_step_up_required'))
          : inner.call<Answer>(route, init as never),
    } as ProjectsClient;
    const panel = ({ onConnected }: { connected: number; onConnected: (id: string) => void }) => (
      <button type="button" data-fake-connect="" onClick={() => onConnected('gha_3')}>
        Connect
      </button>
    );
    const mounted = await mount(
      <WithAppHooks provided={{ [PROJECTS_CONNECT_ACCOUNT_HOOK]: { panel } }}>{page(asking)}</WithAppHooks>,
    );
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-create-accounts-step-up]') !== null, 'the press');
    await press(must(mounted.container.querySelector('[data-fake-connect]'), 'the connect card'));
    await press(button(mounted, 'Link this account'));
    await step(mounted, 'keys');
    await press(button(mounted, 'Next'));
    await step(mounted, 'defaults');
    await press(button(mounted, 'Next'));
    await step(mounted, 'done');
    await press(button(mounted, 'Confirm it’s you to see this'));
    await settled(mounted, c => c.querySelector('[data-project-accounts="ready"]') !== null, 'the links');
    expect(mounted.container.querySelector('[data-project-account="gha_3"]')?.textContent).toBe('@newcomer');
    await mounted.unmount();
  });

  it('clones into the picked folder, in a new folder named after the repository', async () => {
    const calls: Call[] = [];
    // a clone is a job in the daemon: the registration answers it, here already done
    const job = {
      id: '66666666-6666-4666-8666-666666666666',
      kind: 'clone',
      phase: 'done',
      project: ANSWERED,
      startedAt: '2026-12-12T09:00:00.000Z',
    };
    const mounted = await mount(page(base(calls, { [REGISTER]: job })));
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await press(must(mounted.container.querySelector('[data-choice="clone"] input'), 'the clone source'));
    const url = must(
      mounted.container.querySelector<HTMLInputElement>('[data-create-step="folder"] input.mono'),
      'the address',
    );
    await interact(() => typeInto(url, 'https://github.com/you/project.git'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    expect(must(mounted.container.querySelector('[data-create-chosen] .mono'), 'where').textContent).toBe(
      '/home/k/scratch/project',
    );
    await press(button(mounted, 'Next'));
    await press(button(mounted, 'Clone and create'));
    await pastRepos(mounted);
    expect(calls.find(call => call.route === REGISTER)?.body).toEqual({
      kind: 'clone',
      url: 'https://github.com/you/project.git',
      path: '/home/k/scratch/project',
    });
    await mounted.unmount();
  });

  it('keeps Next locked while the next folder is still being read, then advances with the NEW path', async () => {
    const calls: Call[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const folder = (name: string) => ({
      name,
      kind: 'folder',
      isRepo: false,
      hidden: false,
      modifiedAt: '2026-08-01T10:00:00.000Z',
    });
    const mounted = await mount(
      page(
        base(calls, {
          [FOLDERS]: async (call: Call) => {
            if (call.query?.path === '/home/k/child') {
              await gate;
              return {
                ...listing('/home/k/child'),
                crumbs: [
                  { name: '~', path: '/home/k' },
                  { name: 'child', path: '/home/k/child' },
                ],
              };
            }
            return { ...listing('/home/k'), entries: [folder('child')] };
          },
        }),
      ),
    );
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(mounted, c => c.querySelector('[data-explorer-entry="child"]') !== null, 'the home folder');
    await press(must(mounted.container.querySelector('[data-explorer-entry="child"]'), 'child'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"][aria-busy="true"]') !== null, 'busy');
    // The picker still draws the previous folder, but Next must not commit it.
    expect((button(mounted, 'Next') as HTMLButtonElement).disabled).toBe(true);
    await press(button(mounted, 'Next'));
    expect(mounted.container.querySelector('[data-create-step="folder"]')).not.toBeNull();
    await interact(async () => release());
    await settled(mounted, c => c.querySelector('[data-explorer-crumb="/home/k/child"]') !== null, 'child opened');
    await settled(mounted, () => !(button(mounted, 'Next') as HTMLButtonElement).disabled, 'Next unlocked');
    await press(button(mounted, 'Next'));
    await step(mounted, 'name');
    await press(button(mounted, 'Create project'));
    await pastRepos(mounted);
    expect(calls.find(call => call.route === REGISTER)?.body).toEqual({
      kind: 'existing-folder',
      path: '/home/k/child',
    });
    await mounted.unmount();
  });
});

describe('the broad-root warning on the folder step (F6061 U4)', () => {
  it('is shown, beside the Next that registers it, when the open folder is the disk or a home; an ordinary folder has none', async () => {
    const broad = {
      path: '/home',
      crumbs: [
        { name: '/', path: '/' },
        { name: 'home', path: '/home' },
      ],
      entries: [],
      truncated: false,
      broad: true,
    };
    const mounted = await mount(page(base([], { [FOLDERS]: broad })));
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    expect(must(mounted.container.querySelector('[data-explorer-broad]'), 'the warning').textContent).toContain(
      BROAD_ROOT_WARNING,
    );
    expect((button(mounted, 'Next') as HTMLButtonElement).disabled).toBe(false);
    await mounted.unmount();
    const plain = await mount(page(base([])));
    await press(must(plain.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(plain, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    expect(plain.container.querySelector('[data-explorer-broad]')).toBeNull();
    await plain.unmount();
  });
});

describe('the Repos step and the waits around it (B5-19 S8)', () => {
  const REPO_ANSWER = {
    repos: [
      { path: 'zinc', remote: 'https://github.com/AtomiCloud/nitroso.zinc', provider: 'github', checkouts: 2 },
      { path: 'local' },
    ],
    truncated: true,
    truncatedBy: 'folders',
  };

  it('lists one row per repo with its checkouts, says what was cut, and writes nothing', async () => {
    const calls: Call[] = [];
    const mounted = await mount(page(base(calls, { [REPOS]: scanned(REPO_ANSWER) })));
    await createAt(mounted);
    expect(calls.filter(call => call.route === REPOS)).toHaveLength(1);
    await mounted.unmount();
    const again = await mount(page(base([], { [REPOS]: scanned(REPO_ANSWER) })));
    await press(must(again.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(again, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(button(again, 'Next'));
    await step(again, 'name');
    await press(button(again, 'Create project'));
    await settled(again, c => c.querySelector('[data-repos="ready"]') !== null, 'the repos');
    expect(must(again.container.querySelector('h1'), 'the title').textContent).toBe('Repos in scratch');
    expect(again.container.querySelector('[data-repos-summary]')?.textContent).toBe('2 repos, 3 checkouts.');
    expect([...again.container.querySelectorAll('[data-repo-row]')].map(row => row.textContent)).toEqual([
      'AtomiCloud/nitroso.zinc2 checkouts · GitHub',
      'locallocal only',
    ]);
    expect(again.container.querySelector('[data-repos-note]')?.textContent).toContain('Stopped after 4,000 folders');
    await again.unmount();
  });

  it('keeps Next locked while the scan runs, and a failed scan offers Try again with Next free', async () => {
    let attempt = 0;
    const mounted = await mount(
      page(
        base([], {
          [REPOS]: () => {
            attempt += 1;
            if (attempt === 1) throw refusal(500, 'the folder could not be read');
            return scanned(REPO_ANSWER);
          },
        }),
      ),
    );
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(button(mounted, 'Next'));
    await step(mounted, 'name');
    await press(button(mounted, 'Create project'));
    await settled(mounted, c => c.querySelector('[data-repos="failed"]') !== null, 'the failure');
    expect(mounted.container.textContent).toContain('the folder could not be read');
    expect((button(mounted, 'Next') as HTMLButtonElement).disabled).toBe(false);
    await press(button(mounted, 'Try again'));
    await settled(mounted, c => c.querySelector('[data-repos="ready"]') !== null, 'the second read');
    expect(attempt).toBe(2);
    await mounted.unmount();
  });

  it('says how many folders are checked and repos found while the scan walks', async () => {
    const running = {
      id: '77777777-7777-4777-8777-777777777777',
      kind: 'scan',
      phase: 'scanning',
      foldersChecked: 312,
      reposFound: 3,
      startedAt: '2026-12-12T09:00:00.000Z',
    };
    const mounted = await mount(page(base([], { [REPOS]: running, [JOB]: () => new Promise(() => {}) })));
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(button(mounted, 'Next'));
    await step(mounted, 'name');
    await press(button(mounted, 'Create project'));
    await settled(
      mounted,
      c => (c.textContent ?? '').includes('312 folders checked · 3 repos found'),
      'the live count',
    );
    expect((button(mounted, 'Next') as HTMLButtonElement).disabled).toBe(true);
    await mounted.unmount();
  });

  it('shows a clone as git reports it, with the phase, the percent and that leaving does not stop it', async () => {
    const job = {
      id: '66666666-6666-4666-8666-666666666666',
      kind: 'clone',
      phase: 'receiving',
      percent: 45,
      startedAt: '2026-12-12T09:00:00.000Z',
    };
    const mounted = await mount(
      page(base([], { [REGISTER]: job, 'GET /v1/projects/jobs/:id': () => new Promise(() => {}) })),
    );
    await press(must(mounted.container.querySelector('[data-choice="clone"] input'), 'the clone source'));
    await interact(() =>
      typeInto(
        must(mounted.container.querySelector<HTMLInputElement>('[data-create-step="folder"] input.mono'), 'address'),
        'https://github.com/you/project.git',
      ),
    );
    await press(button(mounted, 'Next'));
    await step(mounted, 'name');
    await press(button(mounted, 'Clone and create'));
    await settled(mounted, c => c.querySelector('[data-create-clone="receiving"]') !== null, 'the progress');
    const block = must(mounted.container.querySelector('[data-create-clone]'), 'the block');
    expect(block.textContent).toContain('Cloning project');
    expect(block.textContent).toContain('Receiving objects 45%');
    expect(block.textContent).toContain('keeps going');
    expect(block.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('45');
    await mounted.unmount();
  });

  it('offers to open the project a folder is inside, and makes no second one', async () => {
    const inside = Object.assign(refusal(422, 'that folder is inside nitroso', 'inside_project'), {
      body: { project: { id: PROJECT_ID, name: 'nitroso' } },
    });
    const mounted = await mount(page(base([], { [REGISTER]: inside })));
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(button(mounted, 'Next'));
    await step(mounted, 'name');
    await press(button(mounted, 'Create project'));
    await settled(mounted, c => c.querySelector('[data-create-inside]') !== null, 'the offer');
    expect(must(mounted.container.querySelector('[data-create-inside]'), 'offer').textContent).toContain('nitroso');
    await press(button(mounted, 'Open nitroso'));
    expect(window.location.pathname).toBe(`/d/workstation/projects/${PROJECT_ID}`);
    await mounted.unmount();
  });

  it('starts at Repos for a project that already exists, naming the older projects inside it', async () => {
    const calls: Call[] = [];
    const client = base(calls, { [REPOS]: scanned({ repos: [], truncated: false }) });
    const mounted = await mount(
      <RouterProvider>
        <CreateProjectFlow
          client={client}
          status={null}
          onRegister={async () => true}
          onClose={() => {}}
          existing={{ ...ANSWERED, contains: [ProjectRefSchema.parse({ id: PROJECT_ID, name: 'zinc' })] }}
        />
      </RouterProvider>,
    );
    await settled(mounted, c => c.querySelector('[data-repos="ready"]') !== null, 'the repos');
    expect(must(mounted.container.querySelector('h1'), 'title').textContent).toBe('Repos in scratch');
    expect(mounted.container.querySelector('[data-repos-contains]')?.textContent).toContain('zinc');
    expect(calls.map(call => call.route)).toContain(REPOS);
    expect(mounted.container.querySelector('[data-step-back]')).toBeNull();
    await mounted.unmount();
  });
});

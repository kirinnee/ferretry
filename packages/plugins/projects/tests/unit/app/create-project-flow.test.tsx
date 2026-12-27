import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { ProjectRefSchema } from '../../../contract/index.ts';
import { BROAD_ROOT_WARNING } from '../../../app/lib/registration-model.ts';
import { CreateProjectFlow } from '../../../app/features/create-project/create-project-flow.tsx';
import { ProjectsPage } from '../../../app/views/projects-page.tsx';
import { ANSWERED, type Call, clickEvent, refusal, scripted, typeInto } from './support/client.ts';

const LIST = 'GET /v1/projects';
const FERRETS = 'GET /v1/ferrets';
const FOLDERS = 'GET /v1/projects/folders';
/** After Where → Next for a folder: the "Make this folder a project?" page, its one press; a refusal lands on the Name page, which already shows it. */
const afterNext = async (mounted: Mounted, waitForNext = true): Promise<void> => {
  await settled(mounted, c => c.querySelector('[data-folder-repos="found"]') !== null, 'the folder read');
  await press(button(mounted, 'Make it a project'));
  if (!waitForNext) return;
  await settled(
    mounted,
    c =>
      c.querySelector('[data-create-step="name"]') !== null || c.querySelector('[data-create-step="repos"]') !== null,
    'the page after the press',
  );
};

const REGISTER = 'POST /v1/projects';
const FOLDER_REPOS = 'POST /v1/projects/folder-repos';
const ACCOUNTS = 'GET /v1/git-accounts';
const SET_ACCOUNTS = 'PUT /v1/projects/:id/accounts';
const READ = 'GET /v1/config/file';
const WRITE = 'PUT /v1/config/file';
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
/** Two GitHub repos under one owner, both written with the nickname `github-acorn`. */
const LANTERN = {
  repos: [
    {
      path: 'zinc',
      remote: 'https://github.com/AcmeHarbor/lantern.zinc',
      provider: 'github',
      via: 'github-acorn',
      checkouts: 2,
    },
    { path: 'other', remote: 'https://github.com/AcmeHarbor/other', provider: 'github', via: 'github-acorn' },
  ],
  truncated: false,
};
const listing = (path: string) => ({
  path,
  crumbs: [{ name: '~', path: '/home/k' }],
  entries: [],
  truncated: false,
});
const account = (id: string, login: string, keys: Record<string, unknown> = {}) => ({ id, login, keys });
const KEYED = { ssh: { hostKeyId: '1', title: 'Ferretry' } };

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

/** Reads the Repos step through (its Next waits for the scan), ending on the GitHub step. */
const pastRepos = async (mounted: Mounted): Promise<void> => {
  await step(mounted, 'repos');
  await settled(mounted, c => c.querySelector('[data-repos="ready"]') !== null, 'the repos read');
  await press(button(mounted, 'Next'));
  await step(mounted, 'github');
};

/** Opens the flow, picks the open folder and registers it, ending on the GitHub step. */
const createAt = async (mounted: Mounted): Promise<void> => {
  await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
  await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
  await press(button(mounted, 'Next'));
  // A folder that is there already goes to "Make this folder a project?" (one read of the chosen folder, one press).
  await step(mounted, 'make');
  await settled(mounted, c => c.querySelector('[data-folder-repos="found"]') !== null, 'the folder read');
  await press(button(mounted, 'Make it a project'));
  await pastRepos(mounted);
};

const base = (calls: Call[], extra: Record<string, unknown> = {}) =>
  scripted(
    {
      [LIST]: [],
      [FERRETS]: [],
      [FOLDERS]: listing('/home/k/scratch'),
      [REGISTER]: ANSWERED,
      [FOLDER_REPOS]: (call: Call) => ({
        folder: (call.body as { path: string }).path,
        repos: [],
        truncated: false,
        accountsNotAsked: 0,
      }),
      [REPOS]: scanned({ repos: [], truncated: false }),
      [READ]: { exists: false, text: '', etag: 'absent' },
      [WRITE]: { outcome: 'applied' },
      [ACCOUNTS]: [account('github-1', 'octocat'), account('github-2', 'hubot', KEYED)],
      ...extra,
    },
    calls,
  );

describe('Create a project', () => {
  it('goes folder → name → repos → GitHub → defaults → done: the person picks the account by hand and one press links it', async () => {
    const calls: Call[] = [];
    const client = base(calls, {
      [REPOS]: scanned(LANTERN),
      [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['github-2'] },
    });
    const mounted = await mount(page(client));
    await createAt(mounted);
    expect(calls.find(call => call.route === REGISTER)?.body).toEqual({
      kind: 'existing-folder',
      path: '/home/k/scratch',
    });
    await settled(mounted, c => c.querySelector('[data-github-accounts]') !== null, 'the accounts');
    const radio = (id: string) =>
      must(mounted.container.querySelector<HTMLInputElement>(`[data-choice="${id}"] input`), `the ${id} row`);
    // Nothing is chosen for the person.
    expect(radio('github-1').checked).toBe(false);
    expect(radio('github-2').checked).toBe(false);
    await interact(async () => radio('github-2').click());
    await press(button(mounted, 'Use this account'));
    await settled(mounted, c => c.querySelector('[data-github-linked]') !== null, 'the link');
    expect(calls.some(call => call.route === WRITE)).toBe(false);
    const puts = calls.filter(call => call.route === SET_ACCOUNTS);
    expect(puts).toHaveLength(1);
    expect(puts[0]?.params).toEqual({ id: ANSWERED.id });
    expect(puts[0]?.body).toEqual({ accounts: ['github-2'] });
    expect(mounted.container.textContent).toContain('Ferrets here push as @hubot.');
    await press(button(mounted, 'Next'));
    await step(mounted, 'defaults');
    await press(button(mounted, 'Next'));
    await step(mounted, 'done');
    expect(must(mounted.container.querySelector('h1'), 'the page title').textContent).toBe('scratch is ready');
    expect(mounted.container.querySelectorAll('[data-project-account]').length).toBe(1);
    await press(button(mounted, 'Open the project'));
    expect(window.location.pathname).toBe(`/d/workstation/projects/${ANSWERED.id}`);
    expect(mounted.container.querySelector('[data-create-sheet]')).toBeNull();
    await mounted.unmount();
  });

  it('lets GitHub be skipped, saying what that means; nothing is linked or written', async () => {
    const calls: Call[] = [];
    const mounted = await mount(page(base(calls, { [REPOS]: scanned(LANTERN) })));
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-github-accounts]') !== null, 'the accounts');
    expect(must(mounted.container.querySelector('[data-github-skip-line]'), 'the line').textContent).toBe(
      'Until you set this up, ferrets here push with your own SSH setup, unchecked.',
    );
    await press(button(mounted, 'Skip for now'));
    await step(mounted, 'defaults');
    await press(button(mounted, 'Next'));
    await step(mounted, 'done');
    expect(calls.some(call => call.route === SET_ACCOUNTS)).toBe(false);
    expect(mounted.container.querySelector('[data-project-accounts="none"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('says nothing about what is missing while the accounts are still being read, and Next stays dark', async () => {
    const mounted = await mount(page(base([], { [REPOS]: scanned(LANTERN), [ACCOUNTS]: () => new Promise(() => {}) })));
    await createAt(mounted);
    expect(mounted.container.querySelector('[data-github-missing]')).toBeNull();
    expect((button(mounted, 'Next') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a failed read of the accounts never leaves a dead page: Next is lit and goes on', async () => {
    const mounted = await mount(
      page(base([], { [REPOS]: scanned(LANTERN), [ACCOUNTS]: () => Promise.reject(new Error('the machine is down')) })),
    );
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-create-accounts-error]') !== null, 'the read failure');
    expect(mounted.container.querySelector('[data-github-missing]')).toBeNull();
    expect((button(mounted, 'Next') as HTMLButtonElement).disabled).toBe(false);
    await press(button(mounted, 'Next'));
    await step(mounted, 'defaults');
  });

  it('with accounts here and none picked or linked, the line under the list says to pick, then to press Use this account; Next is dark', async () => {
    const mounted = await mount(page(base([], { [REPOS]: scanned(LANTERN) })));
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-github-accounts]') !== null, 'the accounts');
    const line = () => mounted.container.querySelector('[data-github-missing]')?.textContent;
    expect(line()).toBe('Pick an account, or skip for now.');
    expect((button(mounted, 'Next') as HTMLButtonElement).disabled).toBe(true);
    await interact(async () =>
      must(mounted.container.querySelector<HTMLInputElement>('[data-choice="github-2"] input'), 'the row').click(),
    );
    expect(line()).toBe('Press Use this account, or skip for now.');
    // The line stands under the button it speaks of, in the page, not in the footer over Next.
    const use = must(mounted.container.querySelector('[data-github-use]'), 'the Use button');
    const missing = must(mounted.container.querySelector('[data-github-missing]'), 'the line');
    expect(use.compareDocumentPosition(missing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mounted.container.querySelector('[data-step-note] [data-github-missing]')).toBeNull();
  });

  it('with no account listed the line says to connect one, and Next is lit', async () => {
    const mounted = await mount(page(base([], { [REPOS]: scanned(LANTERN), [ACCOUNTS]: [] })));
    await createAt(mounted);
    await settled(mounted, c => c.querySelector('[data-github-connect]') !== null, 'the card');
    expect(mounted.container.querySelector('[data-github-missing]')?.textContent).toBe(
      'Connect an account, or skip for now.',
    );
    expect((button(mounted, 'Next') as HTMLButtonElement).disabled).toBe(false);
  });

  it('with no GitHub repo here still offers the accounts and the connect card, says why, and Next goes on untouched', async () => {
    const calls: Call[] = [];
    const mounted = await mount(page(base(calls)));
    await createAt(mounted);
    expect(must(mounted.container.querySelector('[data-github-no-repos]'), 'the line').textContent).toBe(
      'No GitHub repos here yet. The account you pick is used when one comes.',
    );
    expect(mounted.container.querySelector('[data-github-connect], [data-github-accounts]')).not.toBeNull();
    expect(calls.some(call => call.route === SET_ACCOUNTS)).toBe(false);
    await press(button(mounted, 'Next'));
    await step(mounted, 'defaults');
    await mounted.unmount();
  });

  it('writes "setup finished" to the project’s settings file once it reaches Done, and a refusal of that changes nothing the person sees', async () => {
    const calls: Call[] = [];
    const mounted = await mount(page(base(calls)));
    await createAt(mounted);
    await press(button(mounted, 'Next'));
    await step(mounted, 'defaults');
    await press(button(mounted, 'Next'));
    await step(mounted, 'done');
    await settled(mounted, () => calls.some(call => call.route === WRITE), 'the settings write');
    const puts = calls.filter(call => call.route === WRITE);
    expect(puts).toHaveLength(1);
    const body = puts[0]?.body as { path: string; text: string; etag: string };
    expect(body.path).toBe(`projects/${ANSWERED.id}.yaml`);
    expect(body.etag).toBe('absent');
    expect(body.text).toMatch(/^setup:\n {2}completedAt: "\d{4}-\d{2}-\d{2}T[\d:.]+Z"\n$/u);
    await mounted.unmount();

    const refused = await mount(page(base([], { [READ]: refusal(403, 'this needs a passkey first') })));
    await createAt(refused);
    await press(button(refused, 'Next'));
    await step(refused, 'defaults');
    await press(button(refused, 'Next'));
    await step(refused, 'done');
    expect(must(refused.container.querySelector('h1'), 'the title').textContent).toBe('scratch is ready');
    await refused.unmount();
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
    await afterNext(mounted);
    await pastRepos(mounted);
    expect(calls.find(call => call.route === REGISTER)?.body).toEqual({
      kind: 'existing-folder',
      path: '/home/k/child',
    });
    await mounted.unmount();
  });
});

describe('Next opens a typed path first', () => {
  const typedNext = async (calls: Call[], answer: (call: Call) => unknown) => {
    const mounted = await mount(page(base(calls, { [FOLDERS]: answer })));
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await settled(mounted, () => !(button(mounted, 'Next') as HTMLButtonElement).disabled, 'Next unlocked');
    await press(must(mounted.container.querySelector('[data-explorer-bar-switch]'), 'the pencil'));
    const field = must(mounted.container.querySelector<HTMLInputElement>('[data-explorer-bar] input'), 'the field');
    await interact(() => typeInto(field, '/home/k/typed'));
    await press(button(mounted, 'Next'));
    return mounted;
  };

  it('found: the typed folder is the project folder, in the same press', async () => {
    const calls: Call[] = [];
    const mounted = await typedNext(calls, (call: Call) => listing(call.query?.path ?? '/home/k/scratch'));
    await afterNext(mounted);
    await pastRepos(mounted);
    expect(calls.find(call => call.route === REGISTER)?.body).toEqual({
      kind: 'existing-folder',
      path: '/home/k/typed',
    });
    await mounted.unmount();
  });

  it('refused: the sentence stands, the step stays and nothing is registered', async () => {
    const calls: Call[] = [];
    const mounted = await typedNext(calls, (call: Call) => {
      if (call.query?.path === '/home/k/typed')
        return refusal(403, 'that folder is not there, or cannot be listed', 'folder_refused');
      return listing(call.query?.path ?? '/home/k/scratch');
    });
    await settled(mounted, c => c.querySelector('[data-explorer-path-error]') !== null, 'the refusal');
    expect(mounted.container.querySelector('[data-explorer-path-error]')?.textContent).toContain('Nothing was chosen');
    expect(mounted.container.querySelector('[data-create-step="folder"]')).not.toBeNull();
    expect(calls.some(call => call.route === REGISTER)).toBe(false);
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
      { path: 'zinc', remote: 'https://github.com/AcmeHarbor/lantern.zinc', provider: 'github', checkouts: 2 },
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
    await afterNext(again);
    await settled(again, c => c.querySelector('[data-repos="ready"]') !== null, 'the repos');
    expect(must(again.container.querySelector('h1'), 'the title').textContent).toBe('Repos in scratch');
    expect(again.container.querySelector('[data-repos-summary]')?.textContent).toBe('2 repos, 3 checkouts.');
    expect([...again.container.querySelectorAll('[data-repo-row]')].map(row => row.textContent)).toEqual([
      'AcmeHarbor/lantern.zinc2 checkouts · GitHub',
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
    await afterNext(mounted);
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
    await afterNext(mounted);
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
    const inside = Object.assign(refusal(422, 'that folder is inside lantern', 'inside_project'), {
      body: { project: { id: PROJECT_ID, name: 'lantern' } },
    });
    const mounted = await mount(page(base([], { [REGISTER]: inside })));
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(button(mounted, 'Next'));
    await afterNext(mounted);
    await settled(mounted, c => c.querySelector('[data-create-inside]') !== null, 'the offer');
    expect(must(mounted.container.querySelector('[data-create-inside]'), 'offer').textContent).toContain('lantern');
    await press(button(mounted, 'Open lantern'));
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

describe('"Make this folder a project?" and the account on the way', () => {
  const PUSHING = {
    folder: '/home/k/scratch',
    repos: [
      {
        path: '.',
        name: 'scratch',
        remote: 'github.com/octocat/scratch',
        provider: 'github',
        accounts: [{ id: 'github-2', login: 'hubot', reach: 'push' }],
      },
    ],
    truncated: false,
    accountsNotAsked: 0,
  };
  const toMake = async (mounted: Mounted): Promise<void> => {
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(button(mounted, 'Next'));
    await settled(mounted, c => c.querySelector('[data-folder-repos="found"]') !== null, 'the folder read');
  };
  const registers = (calls: Call[]) => calls.filter(call => call.route === REGISTER).length;

  it('says the key before the press, and the account chosen there is linked after a refusal sent the person over the Name page', async () => {
    const calls: Call[] = [];
    let asked = 0;
    const client = base(calls, {
      [FOLDER_REPOS]: PUSHING,
      [REGISTER]: () =>
        ++asked === 1 ? refusal(422, 'a refusal the Name page shows', 'project_registration_failed') : ANSWERED,
      [SET_ACCOUNTS]: { ...ANSWERED, accounts: ['github-2'] },
    });
    const mounted = await mount(page(client));
    await toMake(mounted);
    expect(mounted.container.textContent).toContain(
      'This adds a key to @hubot at GitHub, used by all ferrets of this project.',
    );
    expect(mounted.container.textContent).toContain('Your ferrets push with @hubot');
    await press(button(mounted, 'Make it a project'));
    await step(mounted, 'name');
    await press(button(mounted, 'Create project'));
    await step(mounted, 'repos');
    expect(calls.filter(call => call.route === SET_ACCOUNTS).map(call => call.body)).toEqual([
      { accounts: ['github-2'] },
    ]);
  });

  it('a failed link keeps the project: no Back, "Go on without an account" goes to Repos and registers nothing twice', async () => {
    const calls: Call[] = [];
    const client = base(calls, {
      [FOLDER_REPOS]: PUSHING,
      [SET_ACCOUNTS]: refusal(502, 'GitHub did not answer', 'link_failed'),
    });
    const mounted = await mount(page(client));
    await toMake(mounted);
    await press(button(mounted, 'Make it a project'));
    await settled(mounted, c => (c.textContent ?? '').includes('linking @hubot failed'), 'the failed link');
    expect(button(mounted, 'Try linking again')).toBeDefined();
    expect(
      [...mounted.container.querySelectorAll('button')].some(node => (node.textContent ?? '').trim() === 'Back'),
    ).toBe(false);
    await press(button(mounted, 'Change'));
    const select = must(
      mounted.container.querySelector<HTMLSelectElement>('select[aria-label="Account for this project"]'),
      'the account list',
    );
    await interact(async () => {
      select.value = '';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await press(button(mounted, 'Go on without an account'));
    await step(mounted, 'repos');
    expect(registers(calls)).toBe(1);
  });

  it('the way back from the Name page after a failed link: same account, nothing read again, the button works, no third registration', async () => {
    const calls: Call[] = [];
    let registered = 0;
    let linked = 0;
    const client = base(calls, {
      [FOLDER_REPOS]: PUSHING,
      [REGISTER]: () =>
        ++registered === 1 ? refusal(422, 'a refusal the Name page shows', 'project_registration_failed') : ANSWERED,
      [SET_ACCOUNTS]: () =>
        ++linked === 1 ? refusal(502, 'GitHub did not answer', 'link_failed') : { ...ANSWERED, accounts: ['github-2'] },
    });
    const mounted = await mount(page(client));
    await toMake(mounted);
    await press(button(mounted, 'Make it a project'));
    await step(mounted, 'name');
    await press(button(mounted, 'Create project'));
    await settled(mounted, c => (c.textContent ?? '').includes('linking @hubot failed'), 'the failed link');
    // The make page again: not "already the project", the same account, the folder was read once.
    expect(mounted.container.textContent).not.toContain('already the project');
    expect(calls.filter(call => call.route === FOLDER_REPOS)).toHaveLength(1);
    await press(button(mounted, 'Try linking again'));
    await step(mounted, 'repos');
    expect(calls.filter(call => call.route === SET_ACCOUNTS).map(call => call.body)).toEqual([
      { accounts: ['github-2'] },
      { accounts: ['github-2'] },
    ]);
    expect(registers(calls)).toBe(2);
  });
});

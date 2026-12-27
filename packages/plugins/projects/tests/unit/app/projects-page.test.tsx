import { describe, expect, it } from 'bun:test';
import {
  deviceViewHarness,
  fakeReachRow,
  interact,
  type Mounted,
  mount,
  must,
  RouterProvider,
  settleUntil,
} from '@ferretry/app/testing';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import type { FerretRow } from '../../../app/lib/ferrets.ts';
import { projectsStoreFor } from '../../../app/views/context.ts';
import { ProjectsPage } from '../../../app/views/projects-page.tsx';
import { ANSWERED, type Call, clickEvent, ferret, PROJECT, refusal, scripted } from './support/client.ts';

const LIST = 'GET /v1/projects';
/** After Where → Next for a folder: the "Make this folder a project?" page, its one press; a refusal lands on the Name page, which already shows it. */
const afterNext = async (mounted: Mounted, waitForNext = true): Promise<void> => {
  await settled(mounted, c => c.querySelector('[data-folder-repos="found"]') !== null, 'the folder read');
  await press(buttonNamed(mounted, 'Make it a project'));
  if (!waitForNext) return;
  await settled(
    mounted,
    c =>
      c.querySelector('[data-create-step="name"]') !== null || c.querySelector('[data-create-step="repos"]') !== null,
    'the page after the press',
  );
  if (mounted.container.querySelector('[data-create-step="name"]') !== null)
    await press(buttonNamed(mounted, 'Create project'));
};

const REGISTER = 'POST /v1/projects';
const FOLDER_REPOS = 'POST /v1/projects/folder-repos';
const FERRETS = 'GET /v1/ferrets';
const FOLDERS = 'GET /v1/projects/folders';
const SUGGESTIONS = 'GET /v1/projects/suggestions';
const DISMISS = 'POST /v1/projects/suggestions/dismiss';
const SCAN = 'POST /v1/projects/suggestions/scan';

/** What the daemon answers for its suggested folders: a folder of four repositories and a single repository. */
const suggested = (over: Record<string, unknown> = {}) => ({
  suggestions: [
    {
      path: '/home/k/Workspace/lantern',
      name: 'lantern',
      kind: 'folder',
      repoCount: 4,
      tier: 'git',
      repoNames: ['a', 'b', 'c', 'd'],
      ferretsRan: false,
    },
    {
      path: '/home/k/solo',
      name: 'solo',
      kind: 'repo',
      tier: 'remote',
      remote: 'github.com/o/solo',
      repoCount: 1,
      repoNames: ['solo'],
      ferretsRan: false,
    },
  ],
  dismissed: [],
  folded: [],
  scanning: false,
  scannedAt: '2026-12-14T09:00:00.000Z',
  ...over,
});

/** A folder ferrets ran in that nothing else said anything about: the daemon answers it as a plain folder. */
const used = (path: string) => ({
  path,
  name: path.slice(path.lastIndexOf('/') + 1),
  kind: 'recent',
  tier: 'plain',
  repoCount: 0,
  repoNames: [],
  ferretsRan: true,
  lastActivity: '2026-12-14T09:00:00.000Z',
});

/** The explorer's listing of a folder (empty), as the daemon answers it: the page's "Add project" is the Create flow. */
const folderListing = (path: string) => ({
  path,
  crumbs: [{ name: '~', path: '/home/k' }],
  entries: [],
  truncated: false,
});

// The hub's registry rows are in-app links, so the page reads the router. The shell always provides one; these suites
// provide the shell's own (with no plugin screens), so a navigation assertion exercises production code.
const page = (client: ProjectsClient, daemon = 'workstation') => (
  <RouterProvider>
    <ProjectsPage client={client} daemon={daemon} />
  </RouterProvider>
);

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  });
};

const settled = async (mounted: Mounted, ready: (container: HTMLElement) => boolean, what: string): Promise<void> => {
  await settleUntil(() => ready(mounted.container), what, interact);
};

const press = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(clickEvent()));
};

/** The folder the create flow has chosen: what the old typed path field held. */
const chosenFolder = (mounted: Mounted): string =>
  must(mounted.container.querySelector('[data-create-chosen] .mono'), 'the chosen folder').textContent ?? '';

const buttonNamed = (mounted: Mounted, text: string): Element =>
  must(
    [...mounted.container.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === text),
    `the "${text}" button`,
  );

/** Drives the Create-a-project flow to its registration: open it, pick the open folder, name step, create. */
const registerByHand = async (mounted: Mounted, _path: string, waitForNext = true): Promise<void> => {
  await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
  await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
  await press(buttonNamed(mounted, 'Next'));
  await afterNext(mounted, waitForNext);
};

const registry = (rows: readonly ProjectInfo[], ferrets: readonly FerretRow[] = []) =>
  scripted({ [LIST]: rows, [FERRETS]: ferrets });

describe('ProjectsPage: a project whose folder is gone', () => {
  const FOLDER = 'GET /v1/projects/:id/folder';
  const GONE = ProjectInfoSchema.parse({ ...ANSWERED, id: '33333333-3333-4333-8333-333333333333', name: 'gone' });

  it('says "Folder not found" on that project’s row only, and not for a read that failed', async () => {
    const client = scripted({
      [LIST]: [PROJECT, ANSWERED, GONE],
      [FERRETS]: [],
      [FOLDER]: (call: Call) => {
        if (call.params?.id === GONE.id) return { present: false };
        if (call.params?.id === PROJECT.id) return { present: true };
        return refusal(500, 'the daemon could not read it');
      },
    });
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelector('[data-project-folder-missing]') !== null, 'the missing mark');
    const marked = [...mounted.container.querySelectorAll('[data-project-folder-missing]')].map(mark =>
      mark.closest('[data-project-card]')?.getAttribute('data-project-card'),
    );
    expect(marked).toEqual(['gone']);
    await mounted.unmount();
  });
});

describe('ProjectsPage', () => {
  it('opens the add form at once when the address asks for it (?add=1), and keeps it closed otherwise', async () => {
    // The DOM is installed by the first mount; the address is set before the page under test draws.
    await (await mount(<p>dom</p>)).unmount();
    window.history.replaceState({}, '', '/d/workstation/projects?add=1');
    const asked = await mount(page(registry([])));
    expect(asked.container.querySelector('#add-project-form')).not.toBeNull();
    await asked.unmount();
    window.history.replaceState({}, '', '/d/workstation/projects');
    const plain = await mount(page(registry([])));
    expect(plain.container.querySelector('#add-project-form')).toBeNull();
    await plain.unmount();
  });

  it('keeps an unread registry visibly loading instead of calling it empty', async () => {
    let release: (rows: readonly ProjectInfo[]) => void = () => undefined;
    const pending = new Promise<readonly ProjectInfo[]>(resolve => {
      release = resolve;
    });
    const mounted = await mount(page(scripted({ [LIST]: () => pending, [FERRETS]: [] })));

    expect(mounted.container.textContent).toContain('Loading registered projects…');
    expect(mounted.container.querySelector('[data-loading="page"]')).not.toBeNull();
    // The suggested folders sit below the registry: none is drawn while the registry loads, or its late answer would move them.
    expect(mounted.container.querySelector('[data-project-suggestions-state], [data-project-suggestions]')).toBeNull();

    release([]);
    await settled(
      mounted,
      c => c.querySelector('[data-project-suggestions-state], [data-project-suggestions]') !== null,
      'the suggested folders, once the registry is read',
    );
    await settle();
    await mounted.unmount();
  });

  it('renders a failed registry read as an alert', async () => {
    const mounted = await mount(page(scripted({ [LIST]: new Error('daemon is offline'), [FERRETS]: [] })));
    await settled(mounted, c => c.querySelector('[role="alert"]') !== null, 'the alert');

    expect(must(mounted.container.querySelector('[role="alert"]'), 'the alert').textContent).toContain(
      'Could not read this daemon’s project registry: daemon is offline',
    );
    await mounted.unmount();
  });

  it('distinguishes an empty registry from one that has not settled', async () => {
    const mounted = await mount(page(registry([])));
    await settled(mounted, c => c.querySelector('[data-registered-state="empty"]') !== null, 'the empty registry');

    expect(mounted.container.textContent).toContain('No projects registered');
    expect(mounted.container.textContent).toContain('A folder on this machine');
    expect(mounted.container.textContent).toContain('Clone a repository');
    await mounted.unmount();
  });

  it('renders every registered project with its daemon-reported path and provenance, linked by its UUID', async () => {
    const mounted = await mount(page(registry([PROJECT])));
    await settled(mounted, c => c.querySelector('h3') !== null, 'the registered row');

    expect(must(mounted.container.querySelector('h3'), 'the row heading').textContent).toBe('ferretry');
    // A card: the path is its tooltip, not a line of text.
    expect(must(mounted.container.querySelector('[data-project-card]'), 'the card').getAttribute('title')).toBe(
      '/work/ferretry',
    );
    expect(mounted.container.textContent).not.toContain('/work/ferretry');
    expect(must(mounted.container.querySelector('h3 a'), 'the row link').getAttribute('href')).toBe(
      `/d/workstation/projects/${PROJECT.id}`,
    );
    await mounted.unmount();
  });

  it('opens a registered project in-app rather than leaving through the document', async () => {
    const mounted = await mount(page(registry([PROJECT])));
    await settled(mounted, c => c.querySelector('h3 a') !== null, 'the row link');

    await press(must(mounted.container.querySelector('h3 a'), 'the row link'));

    expect(window.location.pathname).toBe(`/d/workstation/projects/${PROJECT.id}`);
    await mounted.unmount();
  });

  it('lists a folder ferrets used only when the daemon says so, and enrols nothing on its own', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: [PROJECT],
        // The page adds no row from the ferret list: a scratch folder here is the daemon's to judge, and it left it out.
        [FERRETS]: [ferret('f-1', '/home/k/scratch'), ferret('f-2', '/tmp/claude-1000/x/scratchpad')],
        [SUGGESTIONS]: suggested({ suggestions: [used('/home/k/scratch')] }),
      },
      calls,
    );
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelector('[data-project-suggestion]') !== null, 'a discovery');

    const rows = [...mounted.container.querySelectorAll('[data-project-suggestion]')];
    expect(rows.map(row => row.getAttribute('data-project-suggestion'))).toEqual(['/home/k/scratch']);
    expect(calls.some(call => call.route === REGISTER)).toBe(false);
    await mounted.unmount();
  });

  it('lists the daemon’s suggested folders as ONE list ranked by tier, and registers nothing on its own', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: [PROJECT],
        [FERRETS]: [],
        [SUGGESTIONS]: suggested({ suggestions: [used('/home/k/scratch'), ...suggested().suggestions] }),
      },
      calls,
    );
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelectorAll('[data-project-suggestion]').length === 3, 'the one list');

    // A repo with a remote first, then one without, then a plain folder, whatever order the daemon listed them in.
    expect(
      [...mounted.container.querySelectorAll('[data-project-suggestion]')].map(row =>
        row.getAttribute('data-project-suggestion'),
      ),
    ).toEqual(['/home/k/solo', '/home/k/Workspace/lantern', '/home/k/scratch']);
    expect(mounted.container.textContent).toContain('Git repo · github.com/o/solo');
    expect(mounted.container.textContent).toContain('Plain folder');
    expect(mounted.container.textContent).toContain('4 repos: a, b, c, d');
    expect(calls.some(call => call.route === REGISTER)).toBe(false);
    await mounted.unmount();
  });

  it('"Make a project" is one tap: it sends one confirmed-discovery for that folder', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: [PROJECT],
        [FERRETS]: [],
        [SUGGESTIONS]: suggested(),
        [FOLDER_REPOS]: (call: Call) => ({
          folder: (call.body as { path: string }).path,
          repos: [],
          truncated: false,
          accountsNotAsked: 0,
        }),
        [REGISTER]: ANSWERED,
      },
      calls,
    );
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelector('[data-project-suggestion]') !== null, 'the list');
    await press(
      must(
        mounted.container.querySelector(
          '[data-project-suggestion="/home/k/Workspace/lantern"] [data-variant="primary"]',
        ),
        'Make a project',
      ),
    );
    await settled(mounted, c => c.querySelector('[data-project-registered]') !== null, 'the notice');
    expect(calls.filter(call => call.route === REGISTER).map(call => call.body)).toEqual([
      { kind: 'confirmed-discovery', path: '/home/k/Workspace/lantern' },
    ]);
    // The page read the suggestions again after the write, so what became a project can drop out.
    expect(calls.filter(call => call.route === SUGGESTIONS).length).toBeGreaterThanOrEqual(2);
    await mounted.unmount();
  });

  it('"Not now" is remembered by the daemon and the row goes away; nothing is registered', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: [PROJECT],
        [FERRETS]: [],
        [SUGGESTIONS]: suggested(),
        [DISMISS]: (call: Call) =>
          suggested({
            suggestions: suggested().suggestions.filter(row => row.path !== (call.body as { path: string }).path),
            dismissed: [(call.body as { path: string }).path],
          }),
      },
      calls,
    );
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelectorAll('[data-project-suggestion]').length === 2, 'the list');
    const notNow = [...mounted.container.querySelectorAll('[data-project-suggestion="/home/k/solo"] button')].find(
      button => button.textContent?.trim() === 'Not now',
    );
    await press(must(notNow, 'Not now'));
    await settled(mounted, c => c.querySelectorAll('[data-project-suggestion]').length === 1, 'the row to go');

    expect(calls.filter(call => call.route === DISMISS).map(call => call.body)).toEqual([{ path: '/home/k/solo' }]);
    expect(calls.some(call => call.route === REGISTER)).toBe(false);
    await mounted.unmount();
  });

  it('a ferret folder that was put off is not offered, though the ferret list still shows it', async () => {
    const client = scripted({
      [LIST]: [PROJECT],
      [FERRETS]: [ferret('f-1', '/home/k/scratch')],
      [SUGGESTIONS]: suggested({ suggestions: [used('/home/k/scratch')], dismissed: ['/home/k/scratch'] }),
    });
    const mounted = await mount(page(client));
    await settle();
    await settle();
    expect(mounted.container.querySelector('[data-project-suggestion]')).toBeNull();
    await mounted.unmount();
  });

  it('a "Not now" the daemon took holds for a recent row even when the daemon leaves the path out of its answer (finding 3)', async () => {
    const client = scripted({
      [LIST]: [PROJECT],
      [FERRETS]: [],
      // The daemon remembers the dismissal but, the checkout being gone, does not say its path.
      [SUGGESTIONS]: suggested({ suggestions: [used('/home/k/removed'), used('/home/k/kept')] }),
      [DISMISS]: () => suggested({ suggestions: [used('/home/k/removed'), used('/home/k/kept')], dismissed: [] }),
    });
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelectorAll('[data-project-suggestion]').length === 2, 'the two recents');
    const notNow = [...mounted.container.querySelectorAll('[data-project-suggestion="/home/k/removed"] button')].find(
      button => button.textContent?.trim() === 'Not now',
    );
    await press(must(notNow, 'Not now'));
    await settled(mounted, c => c.querySelectorAll('[data-project-suggestion]').length === 1, 'the row to go');
    expect(mounted.container.querySelector('[data-project-suggestion="/home/k/removed"]')).toBeNull();
    expect(mounted.container.querySelector('[data-project-suggestion="/home/k/kept"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('a refused "Not now" leaves the row where it was', async () => {
    const client = scripted({
      [LIST]: [PROJECT],
      [FERRETS]: [],
      [SUGGESTIONS]: suggested({ suggestions: [used('/home/k/stay')] }),
      [DISMISS]: () => refusal(500, 'the daemon is busy'),
    });
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelector('[data-project-suggestion="/home/k/stay"]') !== null, 'the row');
    await press(
      must(
        [...mounted.container.querySelectorAll('[data-project-suggestion="/home/k/stay"] button')].find(
          button => button.textContent?.trim() === 'Not now',
        ),
        'Not now',
      ),
    );
    await settle();
    await settle();
    expect(mounted.container.querySelector('[data-project-suggestion="/home/k/stay"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('Look again asks the daemon to scan, and says it is looking while it does', async () => {
    const calls: Call[] = [];
    let scanned = false;
    const client = scripted(
      {
        [LIST]: [PROJECT],
        [FERRETS]: [],
        [SUGGESTIONS]: () => suggested({ scanning: scanned }),
        [SCAN]: () => {
          scanned = true;
          return suggested({ scanning: true });
        },
      },
      calls,
    );
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelector('[data-project-suggestion]') !== null, 'the list');
    await press(must(mounted.container.querySelector('[aria-label="Look for folders again"]'), 'Look again'));
    await settled(mounted, c => (c.textContent ?? '').includes('Looking…'), 'the looking state');
    expect(calls.filter(call => call.route === SCAN)).toHaveLength(1);
    await mounted.unmount();
  });

  it('confirms a discovery over POST /v1/projects and refreshes only this daemon’s slice', async () => {
    const calls: Call[] = [];
    let reads = 0;
    const client = scripted(
      {
        [LIST]: () => {
          reads += 1;
          return reads > 1 ? [PROJECT, ANSWERED] : [PROJECT];
        },
        [FERRETS]: [],
        [SUGGESTIONS]: () => suggested({ suggestions: reads > 1 ? [] : [used('/home/k/scratch')] }),
        [FOLDER_REPOS]: (call: Call) => ({
          folder: (call.body as { path: string }).path,
          repos: [],
          truncated: false,
          accountsNotAsked: 0,
        }),
        [REGISTER]: ANSWERED,
      },
      calls,
    );

    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelector('[data-project-suggestion] button') !== null, 'the confirm button');
    await press(must(mounted.container.querySelector('[data-project-suggestion] button'), 'the confirm button'));
    await settled(mounted, c => c.querySelector('[data-project-registered]') !== null, 'the notice');
    await settled(mounted, c => c.querySelector('[data-project-suggestion]') === null, 'the discovery to fold away');

    expect(calls.filter(call => call.route === REGISTER).map(call => call.body)).toEqual([
      { kind: 'confirmed-discovery', path: '/home/k/scratch' },
    ]);
    // The write refreshed the registry, so the folder is a project now and no longer offered as a discovery.
    expect(reads).toBe(2);
    expect(must(mounted.container.querySelector('[data-project-registered]'), 'the notice').textContent).toContain(
      'Registered — scratch',
    );
    await mounted.unmount();
  });

  it('opens the setup steps at Repos once a discovery is confirmed (B5-19 S11), and not for a folder already held', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: [PROJECT],
        [FERRETS]: [],
        [SUGGESTIONS]: suggested({ suggestions: [used('/home/k/scratch')] }),
        [FOLDER_REPOS]: (call: Call) => ({
          folder: (call.body as { path: string }).path,
          repos: [],
          truncated: false,
          accountsNotAsked: 0,
        }),
        [REGISTER]: ANSWERED,
        'POST /v1/projects/:id/repos/scan': new Error('not scripted for this test'),
      },
      calls,
    );
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelector('[data-project-suggestion] button') !== null, 'the confirm button');
    expect(mounted.container.querySelector('[data-create-project]')).toBeNull();
    await press(must(mounted.container.querySelector('[data-project-suggestion] button'), 'the confirm button'));
    await settled(mounted, c => c.querySelector('[data-create-project="repos"]') !== null, 'the steps at Repos');
    // The project already exists: the steps joined at Repos, never at Where, and no second registration was sent.
    expect(mounted.container.querySelector('[data-create-project="where"]')).toBeNull();
    expect(calls.filter(call => call.route === REGISTER)).toHaveLength(1);
    await press(must(mounted.container.querySelector('[data-create-close]'), 'Close'));
    expect(mounted.container.querySelector('[data-create-project]')).toBeNull();
    await mounted.unmount();
  });

  it('reports that a folder was already registered rather than claiming it created one', async () => {
    const client = scripted({
      [LIST]: [ANSWERED],
      [FERRETS]: [],
      [FOLDERS]: folderListing('/home/k/scratch'),
      [FOLDER_REPOS]: (call: Call) => ({
        folder: (call.body as { path: string }).path,
        repos: [],
        truncated: false,
        accountsNotAsked: 0,
      }),
      [REGISTER]: ANSWERED,
    });
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelector('h3') !== null, 'the registered row');

    await registerByHand(mounted, '/home/k/scratch');
    await settled(mounted, c => c.querySelector('[data-project-registered]') !== null, 'the notice');

    expect(must(mounted.container.querySelector('[data-project-registered]'), 'the notice').textContent).toContain(
      'Already registered',
    );
    await mounted.unmount();
  });

  it('keeps the draft and states the refusal verbatim when the daemon says no', async () => {
    const client = scripted({
      [LIST]: [],
      [FERRETS]: [],
      [FOLDERS]: folderListing('/work/a/b'),
      [FOLDER_REPOS]: (call: Call) => ({
        folder: (call.body as { path: string }).path,
        repos: [],
        truncated: false,
        accountsNotAsked: 0,
      }),
      [REGISTER]: refusal(422, 'ENOENT: no such file or directory', 'project_registration_failed'),
    });
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelector('[data-registered-state="empty"]') !== null, 'the empty registry');

    await registerByHand(mounted, '/work/a/b');
    const alerts = (): string[] =>
      [...mounted.container.querySelectorAll('[role="alert"]')].map(node => node.textContent ?? '');
    await settled(mounted, () => alerts().some(text => text.includes('ENOENT')), 'the refusal');

    // The flow stays on the name step with the choice intact, so nothing has to be picked again.
    expect(mounted.container.querySelector('[data-create-step="name"]')).not.toBeNull();
    expect(mounted.container.textContent).toContain('Your entries are still here');
    await mounted.unmount();
  });

  it('dismisses a settled notice', async () => {
    const client = scripted({
      [LIST]: [],
      [FERRETS]: [],
      [FOLDERS]: folderListing('/home/k/scratch'),
      [FOLDER_REPOS]: (call: Call) => ({
        folder: (call.body as { path: string }).path,
        repos: [],
        truncated: false,
        accountsNotAsked: 0,
      }),
      [REGISTER]: ANSWERED,
    });
    const mounted = await mount(page(client));
    await settled(mounted, c => c.querySelector('[data-registered-state="empty"]') !== null, 'the empty registry');

    await registerByHand(mounted, '/home/k/scratch');
    await settled(mounted, c => c.querySelector('[data-project-registered]') !== null, 'the notice');
    await press(must(mounted.container.querySelector('[data-project-registered] button'), 'the dismiss button'));

    expect(mounted.container.querySelector('[data-project-registered]')).toBeNull();
    await mounted.unmount();
  });

  it('abandons a write that settles after the page moved to another daemon', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const workstation = scripted({
      [LIST]: [PROJECT],
      [FERRETS]: [],
      [FOLDERS]: folderListing('/home/k/scratch'),
      [FOLDER_REPOS]: (call: Call) => ({
        folder: (call.body as { path: string }).path,
        repos: [],
        truncated: false,
        accountsNotAsked: 0,
      }),
      [REGISTER]: async () => {
        await held;
        return ANSWERED;
      },
    });
    const laptop = registry([]);

    const mounted = await mount(page(workstation, 'workstation'));
    await settled(mounted, c => c.querySelector('h3') !== null, 'the workstation registry');
    await registerByHand(mounted, '/home/k/scratch', false);

    // The reader moves to the OTHER daemon while the write is still open.
    await mounted.render(page(laptop, 'laptop'));
    await settled(mounted, c => c.querySelector('[data-registered-state="empty"]') !== null, 'the laptop registry');
    release();
    await settle();

    // Workstation's answer never becomes the laptop's screen, and the laptop's slice is still the laptop's own read.
    expect(mounted.container.querySelector('[data-project-registered]')).toBeNull();
    expect(projectsStoreFor(laptop).projects()).toEqual([]);
    expect(projectsStoreFor(workstation).projects()).toEqual([PROJECT]);
    await mounted.unmount();
  });

  it('abandons a refusal that settles after a re-pair of the SAME daemon id', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const before = scripted({
      [LIST]: [],
      [FERRETS]: [],
      [FOLDERS]: folderListing('/home/k/scratch'),
      [FOLDER_REPOS]: (call: Call) => ({
        folder: (call.body as { path: string }).path,
        repos: [],
        truncated: false,
        accountsNotAsked: 0,
      }),
      [REGISTER]: async () => {
        await held;
        return refusal(401, 'the old credential was revoked');
      },
    });

    const mounted = await mount(page(before, 'workstation'));
    await settled(mounted, c => c.querySelector('[data-registered-state="empty"]') !== null, 'the empty registry');
    await registerByHand(mounted, '/home/k/scratch', false);

    // Same daemon id, a new client: a re-pair, not a different machine. The status must still be dropped, because the
    // refusal belongs to a credential that no longer exists.
    await mounted.render(page(registry([]), 'workstation'));
    await settle();
    release();
    await settle();

    const alerts = [...mounted.container.querySelectorAll('[role="alert"]')].map(node => node.textContent ?? '');
    expect(alerts.some(text => text.includes('the old credential was revoked'))).toBe(false);
    // The draft is kept: "this app can no longer tell you what happened" is not a reason to delete what was chosen.
    expect(chosenFolder(mounted)).toBe('/home/k/scratch');
    await mounted.unmount();
  });

  it('states that suggestions are unknown while the daemon has not answered', async () => {
    let release: (answer: unknown) => void = () => undefined;
    const pending = new Promise<unknown>(resolve => {
      release = resolve;
    });
    const mounted = await mount(page(scripted({ [LIST]: [], [FERRETS]: [], [SUGGESTIONS]: () => pending })));
    await settle();

    expect(mounted.container.querySelector('[data-project-suggestions-state="unread"]')).not.toBeNull();
    release(suggested({ suggestions: [] }));
    await settled(
      mounted,
      c => c.querySelector('[data-project-suggestions-state="unread"]') === null,
      'the settled suggestions',
    );
    // Read and empty is said as empty, with the way to look again (never drawn as nothing at all).
    expect(mounted.container.querySelector('[data-project-suggestions-state="empty"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('names the reason when the suggestions could not be read', async () => {
    const mounted = await mount(
      page(scripted({ [LIST]: [], [FERRETS]: [], [SUGGESTIONS]: new Error('daemon is offline') })),
    );
    await settled(
      mounted,
      c =>
        (c.querySelector('[data-project-suggestions-state="unread"]')?.textContent ?? '').includes('daemon is offline'),
      'the named reason',
    );
    await mounted.unmount();
  });
});

describe('ProjectsPage across machines', () => {
  const shared = (id: string, name: string, remote: string, archivedAt?: string): ProjectInfo =>
    ProjectInfoSchema.parse({
      ...(archivedAt === undefined ? {} : { archivedAt }),
      id,
      name,
      path: `/work/${name}`,
      source: 'existing-folder',
      createdAt: '2026-08-01T10:00:00.000Z',
      repos: [{ path: '.', remote }],
    });
  const HERE_ID = '00000000-0000-4000-8000-0000000000a1';
  const THERE_ID = '00000000-0000-4000-8000-0000000000b2';
  const FAR_ID = '00000000-0000-4000-8000-0000000000c3';

  it('draws the same project on two machines as one row with a chip each, and a project only the box holds with its chip', async () => {
    const harness = deviceViewHarness({ plugin: 'projects', fragments: [] });
    const here = scripted({
      [LIST]: [shared(HERE_ID, 'lantern', 'https://github.com/o/lantern')],
      [FERRETS]: [],
    });
    const there = scripted({
      [LIST]: [
        shared(THERE_ID, 'lantern', 'https://github.com/O/lantern.git'),
        shared(FAR_ID, 'far', 'https://github.com/o/far'),
      ],
    });
    harness.setRows([
      fakeReachRow({ daemon: 'workstation', client: here as never, machine: 'laptop' }),
      fakeReachRow({ daemon: 'box', client: there as never }),
    ]);
    const mounted = await mount(<harness.Harness place="daemon">{page(here, 'workstation')}</harness.Harness>);
    await settled(mounted, c => c.querySelectorAll('[data-project-card]').length === 2, 'two rows, not three');

    const cards = [...mounted.container.querySelectorAll('[data-project-card]')];
    expect(cards.map(card => card.getAttribute('data-project-card'))).toEqual(['lantern', 'far']);
    const chipsOf = (card: Element) =>
      [...card.querySelectorAll('[data-machine-chip]')].map(chip => [
        chip.getAttribute('data-machine-chip'),
        chip.getAttribute('href'),
      ]);
    expect(chipsOf(cards[0] as Element)).toEqual([
      ['laptop', `/d/workstation/projects/${HERE_ID}`],
      ['box', `/d/box/projects/${THERE_ID}`],
    ]);
    // A project only the box holds opens on the box.
    expect(chipsOf(cards[1] as Element)).toEqual([['box', `/d/box/projects/${FAR_ID}`]]);
    expect(
      [...(cards[1] as Element).querySelectorAll('a')].map(link => link.getAttribute('href')).filter(Boolean),
    ).toContain(`/d/box/projects/${FAR_ID}`);
    expect(mounted.container.textContent).toContain('Registered2');
    await mounted.unmount();
  });

  const ARCHIVED_AT = '2026-09-01T10:00:00.000Z';
  const rowsOf = (mounted: { container: HTMLElement }) =>
    [...mounted.container.querySelectorAll('[data-project-card]')].map(card => card.getAttribute('data-project-card'));

  it('hides a row whose copy on this machine is archived, and offers it under Archived even when the box still has it in use', async () => {
    const harness = deviceViewHarness({ plugin: 'projects', fragments: [] });
    const here = scripted({
      [LIST]: [
        shared(HERE_ID, 'lantern', 'https://github.com/o/lantern', ARCHIVED_AT),
        shared(FAR_ID, 'live', 'https://github.com/o/live'),
      ],
      [FERRETS]: [],
    });
    const there = scripted({ [LIST]: [shared(THERE_ID, 'lantern', 'https://github.com/o/lantern')] });
    harness.setRows([
      fakeReachRow({ daemon: 'workstation', client: here as never, machine: 'laptop' }),
      fakeReachRow({ daemon: 'box', client: there as never }),
    ]);
    const mounted = await mount(<harness.Harness place="daemon">{page(here, 'workstation')}</harness.Harness>);
    await settled(mounted, c => c.querySelector('[data-project-card="live"]') !== null, 'the live row');
    expect(rowsOf(mounted)).toEqual(['live']);
    const filter = must(mounted.container.querySelector('[data-projects-filter-archived]'), 'the Archived filter');
    await interact(() => filter.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settled(mounted, c => c.querySelector('[data-project-card="lantern"]') !== null, 'the archived row');
    expect(rowsOf(mounted)).toEqual(['lantern']);
    await mounted.unmount();
  });

  it('keeps a row when only the other machine archived its copy, and greys that chip with "archived"', async () => {
    const harness = deviceViewHarness({ plugin: 'projects', fragments: [] });
    const here = scripted({
      [LIST]: [shared(HERE_ID, 'lantern', 'https://github.com/o/lantern')],
      [FERRETS]: [],
    });
    const there = scripted({ [LIST]: [shared(THERE_ID, 'lantern', 'https://github.com/o/lantern', ARCHIVED_AT)] });
    harness.setRows([
      fakeReachRow({ daemon: 'workstation', client: here as never, machine: 'laptop' }),
      fakeReachRow({ daemon: 'box', client: there as never }),
    ]);
    const mounted = await mount(<harness.Harness place="daemon">{page(here, 'workstation')}</harness.Harness>);
    await settled(mounted, c => c.querySelector('[data-machine-chip="box"]') !== null, 'the box chip');
    expect(rowsOf(mounted)).toEqual(['lantern']);
    const chip = must(mounted.container.querySelector('[data-machine-chip="box"]'), 'the box chip');
    expect(chip.getAttribute('data-archived')).toBe('true');
    expect(chip.textContent).toBe('box · archived');
    expect(mounted.container.querySelector('[data-projects-filter]')).toBeNull();
    await mounted.unmount();
  });
});

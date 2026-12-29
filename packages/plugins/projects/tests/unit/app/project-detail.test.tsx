import { describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import {
  interact,
  type Mounted,
  mount,
  must,
  RouterProvider,
  settleUntil,
  ShellContext,
  WithAppHooks,
} from '@ferretry/app/testing';
import { projectGroup } from '@ferretry/core-ferrets/contract';
import { ExtraRepoSchema, PROJECTS_INSIGHTS_HOOK, ProjectInfoSchema } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import type { FerretRow } from '../../../app/lib/ferrets.ts';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { ANSWERED, type Call, clickEvent, ferret, PROJECT, refusal, SWITCH_OFF, scripted } from './support/client.ts';
import { answerFor, FILES, summaryOf } from './support/finder-fixtures.ts';

const ATTACHED = ExtraRepoSchema.parse({
  path: '/elsewhere/attached',
  commonDirectory: '/elsewhere/attached/.git',
  addedAt: '2026-08-02T10:00:00.000Z',
});
const LIST = 'GET /v1/projects';
const FERRETS = 'GET /v1/ferrets';
const SWITCH = 'GET /v1/board/projects/:projectId/switch';
const PUT_SWITCH = 'PUT /v1/board/projects/:projectId/switch';

/** Puts the address where the app has it before the router first reads it (the DOM exists only once something mounts). */
function At({ url, children }: { readonly url: string; readonly children: ReactNode }) {
  useState(() => window.history.replaceState(null, '', url));
  return children;
}

/** The page at one tab: the address names it (`?tab=`), as it does in the app. Most suites here are about Settings' cards. */
const detail = (
  client: ProjectsClient,
  projectId: string = PROJECT.id,
  daemon = 'workstation',
  tab = 'settings&card=account',
) => (
  <At url={`/d/${daemon}/projects/${projectId}?tab=${tab}`}>
    <RouterProvider>
      <ProjectDetailPage client={client} daemon={daemon} projectId={projectId} />
    </RouterProvider>
  </At>
);

const client = (ferrets: readonly FerretRow[] | Error = [], extra: Record<string, unknown> = {}, calls?: Call[]) =>
  scripted(
    {
      [LIST]: [PROJECT],
      [FERRETS]: ferrets,
      [SWITCH]: SWITCH_OFF,
      // The project's file finder (&F6061 U7) reads the folder, not the ferret list: it answers whatever the ferrets do.
      [FILES]: (call: Call) => answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)),
      ...extra,
    },
    calls,
  );

const settled = async (mounted: Mounted, ready: (container: HTMLElement) => boolean, what: string): Promise<void> => {
  await settleUntil(() => ready(mounted.container), what, interact);
};

const shown = async (mounted: Mounted): Promise<void> =>
  await settled(mounted, c => c.querySelector(`[data-project-detail="${PROJECT.id}"]`) !== null, 'the project page');

const press = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(clickEvent()));
};

const buttonSaying = (mounted: Mounted, text: string): HTMLButtonElement =>
  must(
    [...mounted.container.querySelectorAll<HTMLButtonElement>('button')].find(button =>
      (button.textContent ?? '').includes(text),
    ),
    `the "${text}" button`,
  );

describe('ProjectDetailPage', () => {
  it('draws another plugin’s insights section, with this project’s id, only when one is provided', async () => {
    const seen: unknown[] = [];
    const panel = (props: unknown) => {
      seen.push(props);
      return <p data-insights="">insight body</p>;
    };
    let mounted = await mount(
      <WithAppHooks provided={{ [PROJECTS_INSIGHTS_HOOK]: { title: 'PRs & CI', panel } }}>
        {detail(client(), PROJECT.id, 'workstation', 'prs')}
      </WithAppHooks>,
    );
    await shown(mounted);
    expect(mounted.container.querySelector('[data-project-tabpanel="prs"] [data-insights]')?.textContent).toBe(
      'insight body',
    );
    expect(seen[0]).toEqual({ project: PROJECT.id, daemon: 'workstation' });
    await mounted.unmount();
    // No provider: no section, and nothing else changes.
    mounted = await mount(detail(client(), PROJECT.id, 'workstation', 'prs'));
    await shown(mounted);
    expect(mounted.container.querySelector('[data-project-tab="prs"]')).toBeNull();
    // An address naming a tab this daemon does not draw falls to the first one it does.
    expect(mounted.container.querySelector('[data-project-tabpanel="overview"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('keeps an unread registry visibly loading instead of calling the project missing', async () => {
    let release: () => void = () => undefined;
    const pending = new Promise<readonly unknown[]>(resolve => {
      release = () => resolve([PROJECT]);
    });
    const mounted = await mount(detail(scripted({ [LIST]: () => pending, [FERRETS]: [], [SWITCH]: SWITCH_OFF })));

    expect(mounted.container.textContent).toContain('Loading this daemon’s project registry…');
    expect(mounted.container.querySelector('[data-project-detail="missing"]')).toBeNull();
    release();
    await shown(mounted);
    await mounted.unmount();
  });

  it('names the reason the project registry could not be read', async () => {
    const mounted = await mount(detail(scripted({ [LIST]: new Error('daemon is offline'), [FERRETS]: [] })));
    await settled(mounted, c => c.querySelector('[role="alert"]') !== null, 'the alert');

    expect(must(mounted.container.querySelector('[role="alert"]'), 'the alert').textContent).toContain(
      'Could not read this daemon’s project registry: daemon is offline',
    );
    await mounted.unmount();
  });

  it('keeps a bookmark to a project this daemon no longer holds', async () => {
    const mounted = await mount(detail(client(), '33333333-3333-4333-8333-333333333333'));
    await settled(mounted, c => c.querySelector('[data-project-detail="missing"]') !== null, 'the missing page');

    expect(mounted.container.textContent).toContain('This daemon no longer holds that project');
    await press(buttonSaying(mounted, 'View registered projects'));
    expect(window.location.pathname).toBe('/d/workstation/projects');
    await mounted.unmount();
  });

  it('J1: the head is one line; handle, facts, Settings and Edit lanes wait behind the three dots, all still there and pressable', async () => {
    const mounted = await mount(
      detail(client([], { [LIST]: [{ ...PROJECT, handle: 'ferretry' }] }), PROJECT.id, 'workstation', 'ferrets'),
    );
    await shown(mounted);
    const panel = must(mounted.container.querySelector<HTMLElement>('[data-project-more-panel]'), 'the panel');
    const dots = must(mounted.container.querySelector<HTMLButtonElement>('[data-project-more]'), 'the three dots');
    expect(panel.hidden, 'closed at first').toBe(true);
    expect(dots.getAttribute('aria-expanded')).toBe('false');
    for (const selector of ['[data-project-handle]', '[data-project-facts]', '[data-project-settings-link]'])
      expect(panel.querySelector(selector), `${selector} is in the panel`).not.toBeNull();
    await press(dots);
    expect(panel.hidden, 'the dots open it').toBe(false);
    expect(dots.getAttribute('aria-expanded')).toBe('true');
    await mounted.unmount();
  });

  it('offers "Copy +handle" in the header for a project with a handle, and nothing for one without', async () => {
    const withHandle = await mount(
      detail(client([], { [LIST]: [{ ...PROJECT, handle: 'ferretry' }] }), PROJECT.id, 'workstation', 'ferrets'),
    );
    await shown(withHandle);
    expect(withHandle.container.querySelector('[data-project-handle="ferretry"]')?.textContent).toBe('+ferretry');
    expect(withHandle.container.querySelector('[aria-label="Copy +ferretry"]')).not.toBeNull();
    await withHandle.unmount();
    const without = await mount(detail(client(), PROJECT.id, 'workstation', 'ferrets'));
    await shown(without);
    expect(without.container.querySelector('[aria-label^="Copy +"]')).toBeNull();
    await without.unmount();
  });

  it('draws the header facts, then the tabs; Settings is six cards and the other tabs hold their own sections', async () => {
    const mounted = await mount(
      detail(client([ferret('f-1', '/work/ferretry', { name: 'hayden' })]), PROJECT.id, 'workstation', 'settings'),
    );
    await shown(mounted);
    await settled(mounted, c => c.querySelector('[data-project-board-switch="off"]') !== null, 'the board switch');

    const sections = (): (string | null)[] =>
      [...mounted.container.querySelectorAll('section[aria-label]')].map(node => node.getAttribute('aria-label'));
    expect(must(mounted.container.querySelector('h1'), 'the title').textContent).toBe('ferretry');
    // Without the other plugins' hooks the tabs this daemon can serve are Projects' own.
    expect([...mounted.container.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual([
      'Overview',
      'Files',
      'Ferrets',
    ]);
    expect(sections().slice(0, 4)).toEqual(['Folder', 'Repositories', 'GitHub account', 'Merging']);
    expect(sections()).not.toContain('Provenance');

    await press(must(mounted.container.querySelector('[data-project-tab="ferrets"]'), 'the Ferrets tab'));
    expect(window.location.search).toBe('?tab=ferrets');
    expect(sections()).toEqual(['Active ferrets', 'Branches & worktrees']);
    expect(must(mounted.container.querySelector('[data-project-agents="ready"]'), 'the ferrets').textContent).toContain(
      'Hayden',
    );

    await press(must(mounted.container.querySelector('[data-project-tab="files"]'), 'the Files tab'));
    expect(window.location.search).toBe('?tab=files');
    expect(sections()).toEqual(['Files']);
    await settled(mounted, c => c.querySelector('[data-finder-row]') !== null, 'the finder rows');
    // A file opens in this same tab, so the tab names no ferret.
    expect(mounted.container.querySelector('[data-project-files-ferret]')).toBeNull();
    await mounted.unmount();
  });

  it('states the account, the repositories and the age under the name', async () => {
    const withFacts = {
      ...PROJECT,
      accounts: ['github-harbor'],
      lastActivity: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    };
    const mounted = await mount(detail(client([], { [LIST]: [withFacts] }), PROJECT.id, 'workstation', 'ferrets'));
    await shown(mounted);
    expect(mounted.container.querySelector('[data-project-header-account="@harbor"]')?.textContent).toBe('@harbor');
    expect(mounted.container.querySelector('[data-project-header-repos]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-project-age]')?.textContent).toBe('active 3h ago');
    await mounted.unmount();

    const bare = await mount(detail(client(), PROJECT.id, 'workstation', 'ferrets'));
    await shown(bare);
    expect(bare.container.querySelector('[data-project-header-account="none"]')?.textContent).toBe('No account linked');
    expect(bare.container.querySelector('[data-project-age]')?.textContent).toMatch(/^created /u);
    await bare.unmount();
  });

  it('draws the project’s file finder over the project folder, with or without a ferret there', async () => {
    const calls: Call[] = [];
    const mounted = await mount(detail(client([], {}, calls), PROJECT.id, 'workstation', 'files'));
    await settled(mounted, c => c.querySelector('[data-finder-row]') !== null, 'the finder rows');

    expect(mounted.container.querySelector('[data-project-files-ferret]')).toBeNull();
    const read = must(
      calls.find(call => call.route === FILES),
      'the files read',
    );
    expect(read.params).toEqual({ id: PROJECT.id });
    await mounted.unmount();
  });

  it('the Files link opens a file in the project’s own Files tab, whatever ferrets work here', async () => {
    const mounted = await mount(
      detail(
        client([ferret('nested', '/work/ferretry/packages/plugins/projects', { stateAt: '2026-08-07T10:00:00.000Z' })]),
        PROJECT.id,
        'workstation',
        'files',
      ),
    );
    await settled(mounted, c => c.querySelector('[data-finder-row]') !== null, 'the finder rows');
    const hrefOf = (path: string) =>
      mounted.container.querySelector(`[data-finder-row="${path}"]`)?.getAttribute('href') ?? null;
    expect(hrefOf('packages/plugins/projects/daemon/features/repos/scan.ts')).toBe(
      `/d/workstation/projects/${PROJECT.id}?tab=files&file=packages%2Fplugins%2Fprojects%2Fdaemon%2Ffeatures%2Frepos%2Fscan.ts`,
    );
    expect(hrefOf('README.md')).toBe(`/d/workstation/projects/${PROJECT.id}?tab=files&file=README.md`);
    await mounted.unmount();
  });

  it('does not count a stopped ferret as one still working here', async () => {
    const mounted = await mount(
      detail(client([ferret('done', '/work/ferretry', { state: 'stopped' })]), PROJECT.id, 'workstation', 'ferrets'),
    );
    await settled(mounted, c => c.querySelector('[data-project-agents="empty"]') !== null, 'the empty ferret list');
    await mounted.unmount();
  });

  it('keeps an unread ferret list loading rather than claiming the project is idle; the finder does not wait for it', async () => {
    const pending = new Promise<readonly FerretRow[]>(() => undefined);
    const mounted = await mount(detail(client([], { [FERRETS]: () => pending }), PROJECT.id, 'workstation', 'ferrets'));
    await shown(mounted);

    expect(mounted.container.querySelector('[data-loading="panel"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-project-agents="empty"]')).toBeNull();
    await press(must(mounted.container.querySelector('[data-project-tab="files"]'), 'the Files tab'));
    await settled(mounted, c => c.querySelector('[data-finder-row]') !== null, 'the finder rows');
    // An unread list is not an absent ferret, and not a present one either: no link is offered.
    expect(mounted.container.querySelector('[data-project-files-ferret]')).toBeNull();
    await mounted.unmount();
  });

  it('names a failed ferret read instead of spinning on it forever, and the finder still works', async () => {
    const mounted = await mount(detail(client(new Error('daemon is offline')), PROJECT.id, 'workstation', 'ferrets'));
    await settled(mounted, c => c.querySelector('[data-project-agents="failed"]') !== null, 'the failed read');

    expect(mounted.container.querySelector('[data-project-agents="failed"]')?.textContent).toContain(
      'daemon is offline',
    );
    await press(must(mounted.container.querySelector('[data-project-tab="files"]'), 'the Files tab'));
    await settled(mounted, c => c.querySelector('[data-finder-row]') !== null, 'the finder rows');
    expect(mounted.container.querySelector('[data-project-files-ferret]')).toBeNull();
    await mounted.unmount();
  });

  it('opens a listed ferret on this daemon and no other', async () => {
    const mounted = await mount(
      detail(client([ferret('f-1', '/work/ferretry')]), PROJECT.id, 'workstation', 'ferrets'),
    );
    await settled(mounted, c => c.querySelector('[data-project-agents="ready"] a') !== null, 'the open link');

    await press(must(mounted.container.querySelector('[data-project-agents="ready"] a'), 'the open link'));
    expect(window.location.pathname).toBe('/d/workstation/ferrets/f-1/chat');
    await mounted.unmount();
  });

  it('returns to the registry of the daemon whose project this is', async () => {
    const mounted = await mount(detail(client()));
    await shown(mounted);

    await press(buttonSaying(mounted, 'Back to Projects'));
    expect(window.location.pathname).toBe('/d/workstation/projects');
    await mounted.unmount();
  });

  it('starts a ferret from one fixed-width button that opens New ferret with this folder, and has no start form of its own', async () => {
    const calls: Call[] = [];
    const mounted = await mount(detail(client([], { 'GET /v1/projects/:id/folder': { present: true } }, calls)));
    await settled(
      mounted,
      c => c.querySelector<HTMLButtonElement>('[data-project-start]')?.disabled === false,
      'Start',
    );

    const starts = [...mounted.container.querySelectorAll('button')].filter(button =>
      (button.textContent ?? '').includes('Start a ferret'),
    );
    expect(starts.map(button => button.getAttribute('aria-label'))).toEqual(['Start a ferret here']);
    expect(mounted.container.querySelector('#project-launch-runtime-name')).toBeNull();
    expect(mounted.container.textContent).not.toContain('Top-level interactive');
    // J1: the everyday sentence under the button is gone; a note is drawn only when there is something to warn about.
    expect(mounted.container.textContent).not.toContain('Starts in this project’s folder');
    expect(mounted.container.querySelector('[data-project-start-note]')).toBeNull();

    await press(buttonSaying(mounted, 'Start a ferret here'));
    expect(`${window.location.pathname}${window.location.search}`).toBe(
      `/d/workstation/new?folder=${encodeURIComponent('/work/ferretry')}`,
    );
    // The page never starts a ferret itself: the one start form (and its request id) is New ferret's.
    expect(calls.filter(call => call.route === 'POST /v1/ferrets')).toEqual([]);
    await mounted.unmount();
  });
});

describe('ProjectDetailPage header (follow-ups)', () => {
  const FOLDER = 'GET /v1/projects/:id/folder';
  /** The shell saying whether this daemon offers Board (the work switch), as the tabs and More read it. */
  const inShell = (boardOn: boolean, page: ReactNode) => {
    const board = { id: 'board' };
    const runtime = {
      surfaces: [board],
      listedSurfaces: () => (boardOn ? [board] : []),
      standing: () => ({ state: 'allowed' }),
      subscribe: () => () => undefined,
      version: () => 0,
      appHook: () => undefined,
    };
    return <ShellContext.Provider value={{ runtime } as never}>{page}</ShellContext.Provider>;
  };

  it('offers Edit lanes only when this daemon offers Board', async () => {
    const off = await mount(inShell(false, detail(client())));
    await shown(off);
    expect(off.container.querySelector('[data-project-lanes-link]')).toBeNull();
    await off.unmount();

    const on = await mount(inShell(true, detail(client())));
    await shown(on);
    expect(on.container.querySelector(`[data-project-lanes-link="${PROJECT.id}"]`)).not.toBeNull();
    await on.unmount();
  });

  const startOf = (mounted: Mounted) =>
    must(mounted.container.querySelector<HTMLButtonElement>('[data-project-start]'), 'Start');
  const noteOf = (mounted: Mounted) => mounted.container.querySelector('[data-project-start-note]')?.textContent ?? '';

  it('offers Start only where the folder is CONFIRMED present: missing, pending and failed each keep it off and say why', async () => {
    const gone = await mount(detail(client([], { [FOLDER]: { present: false } })));
    await settled(gone, c => c.querySelector('[data-folder-missing]') !== null, 'Folder not found');
    expect(startOf(gone).disabled).toBe(true);
    expect(noteOf(gone)).toContain('The folder is missing');
    await gone.unmount();

    // The check has not answered yet: not "present", and not the missing notice either.
    const pending = await mount(detail(client([], { [FOLDER]: () => new Promise(() => undefined) })));
    await shown(pending);
    expect(startOf(pending).disabled).toBe(true);
    // No line while it checks (it came and went at every opening); the words are the button's title.
    expect(noteOf(pending)).toBe('');
    expect(startOf(pending).title).toContain('Checking that the folder is there');
    expect(pending.container.querySelector('[data-folder-missing]')).toBeNull();
    await pending.unmount();

    // The check failed: nobody knows, so Start stays off, the missing notice stays away, and the check can be run again.
    let answers: unknown[] = [new Error('no route'), { present: true }];
    const failed = await mount(detail(client([], { [FOLDER]: () => answers.shift() })));
    await settled(failed, c => c.querySelector('[data-project-folder-recheck]') !== null, 'the failed check');
    expect(startOf(failed).disabled).toBe(true);
    expect(noteOf(failed)).toContain('Could not check the folder');
    expect(failed.container.querySelector('[data-folder-missing]')).toBeNull();
    await press(must(failed.container.querySelector('[data-project-folder-recheck]'), 'Check again'));
    await settled(failed, c => c.querySelector<HTMLButtonElement>('[data-project-start]')?.disabled === false, 'Start');
    expect(failed.container.querySelector('[data-project-folder-recheck]')).toBeNull();
    await failed.unmount();
    answers = [];

    const there = await mount(detail(client([], { [FOLDER]: { present: true } })));
    await settled(there, c => c.querySelector<HTMLButtonElement>('[data-project-start]')?.disabled === false, 'Start');
    expect(noteOf(there), 'J1: nothing to warn about, so no sentence').toBe('');
    await there.unmount();
  });

  it('lists the ferrets of an attached repository and a managed worktree folder on the Ferrets tab', async () => {
    const attached = { ...PROJECT, extraRepos: [ATTACHED] };
    const group = projectGroup(PROJECT);
    const mounted = await mount(
      detail(
        client(
          [
            ferret('in-nested', '/work/ferretry/packages/app', { name: 'nested-one' }),
            ferret('in-attached', '/elsewhere/attached', { name: 'attached-one' }),
            ferret('in-worktree', `/home/k/ferretry-worktrees/${group}/feature`, { name: 'worktree-one' }),
            ferret('stranger', '/somewhere/else', { name: 'stranger-one' }),
          ],
          { [LIST]: [attached] },
        ),
        PROJECT.id,
        'workstation',
        'ferrets',
      ),
    );
    await settled(mounted, c => c.querySelector('[data-project-agents="ready"]') !== null, 'the ferret list');
    const text = mounted.container.querySelector('[data-project-agents="ready"]')?.textContent ?? '';
    // A ferret is named by its task, else its folder, with the call name small beside it (Home's rule): the call names are shown too.
    expect(text).toContain('Nested-One');
    expect(text).toContain('Attached-One');
    expect(text).toContain('Worktree-One');
    expect(text).not.toContain('Stranger-One');
    await mounted.unmount();
  });
});

describe('ProjectDetailPage lane editor entry', () => {
  it('opens the lane editor on this project’s own board from the header', async () => {
    const mounted = await mount(detail(client()));
    await shown(mounted);

    const lanes = must(mounted.container.querySelector(`[data-project-lanes-link="${PROJECT.id}"]`), 'the Lanes entry');
    expect(lanes.textContent).toBe('Edit lanes');
    expect(mounted.container.textContent ?? '', 'no registry eyebrow').not.toContain('Workspace registry');
    await press(lanes);

    // Board opens its lane editor only for `?lanes=1`; without it this button would land on the board itself.
    expect(`${window.location.pathname}${window.location.search}`).toBe(`/d/workstation/board/${PROJECT.id}?lanes=1`);
    await mounted.unmount();
  });
});

describe('the project’s board switch', () => {
  it('reads the project’s switch, says who decided, and puts the owner’s change', async () => {
    const calls: Call[] = [];
    const mounted = await mount(
      detail(
        client(
          [],
          { [SWITCH]: { ...SWITCH_OFF, on: true }, [PUT_SWITCH]: { ...SWITCH_OFF, on: false, setBy: 'owner' } },
          calls,
        ),
      ),
    );
    await settled(mounted, c => c.querySelector('[data-project-board-switch="on"]') !== null, 'the switch');
    expect(mounted.container.textContent).toContain('On unless you turn it off.');

    await press(must(mounted.container.querySelector('[role="switch"]'), 'the switch'));
    await settled(mounted, c => c.querySelector('[data-project-board-switch="off"]') !== null, 'the switch off');

    expect(calls.filter(call => call.route === PUT_SWITCH).map(call => [call.params, call.body])).toEqual([
      [{ projectId: PROJECT.id }, { on: false }],
    ]);
    expect(mounted.container.textContent).toContain('You set this.');
    expect(mounted.container.textContent).not.toContain('unless you turn it off');
    await mounted.unmount();
  });

  it('says what a machine from before the default answers: off by default', async () => {
    const mounted = await mount(detail(client()));
    await settled(mounted, c => c.querySelector('[data-project-board-switch="off"]') !== null, 'the switch');
    expect(mounted.container.textContent).toContain('Off by default.');
    await mounted.unmount();
  });

  it('keeps the state and says why when the change is refused', async () => {
    const mounted = await mount(detail(client([], { [PUT_SWITCH]: refusal(403, 'only the owner sets this') })));
    await settled(mounted, c => c.querySelector('[data-project-board-switch="off"]') !== null, 'the switch');

    await press(must(mounted.container.querySelector('[role="switch"]'), 'the switch'));
    await settled(mounted, c => c.querySelector('[data-project-board-switch] [role="alert"]') !== null, 'the refusal');

    expect(mounted.container.querySelector('[data-project-board-switch="off"]')).not.toBeNull();
    expect(mounted.container.textContent).toContain('The switch did not change: only the owner sets this');
    await mounted.unmount();
  });

  it('tells a daemon with Board off from a failed read', async () => {
    const off = await mount(detail(client([], { [SWITCH]: refusal(404, 'no such route') })));
    await settled(off, c => c.querySelector('[data-project-board-switch="missing"]') !== null, 'board off');
    await off.unmount();

    const failed = await mount(detail(client([], { [SWITCH]: refusal(500, 'the board store is unreadable') })));
    await settled(failed, c => c.querySelector('[data-project-board-switch="failed"]') !== null, 'a failed read');
    expect(failed.container.textContent).toContain('the board store is unreadable');
    await failed.unmount();
  });

  it('draws no Board section at all once the shell says this daemon has Board turned off (the work switch)', async () => {
    const calls: Call[] = [];
    const inShell = (boardOn: boolean) => {
      const board = { id: 'board' };
      const runtime = {
        surfaces: [board],
        listedSurfaces: () => (boardOn ? [board] : []),
        standing: () => ({ state: 'allowed' }),
        subscribe: () => () => undefined,
        version: () => 0,
        appHook: () => undefined,
      };
      return (
        <ShellContext.Provider value={{ runtime } as never}>{detail(client([], {}, calls))}</ShellContext.Provider>
      );
    };
    const sectionsOf = (mounted: Mounted) =>
      [...mounted.container.querySelectorAll('section[aria-label]')].map(node => node.getAttribute('aria-label'));

    const off = await mount(inShell(false));
    await shown(off);
    expect(sectionsOf(off)).not.toContain('Board');
    expect(off.container.querySelector('[data-project-board-switch]')).toBeNull();
    // it did not even ask Board for the switch
    expect(calls.some(call => call.route === SWITCH)).toBe(false);
    await off.unmount();

    const on = await mount(inShell(true));
    await shown(on);
    expect(sectionsOf(on)).toContain('Board');
    await on.unmount();
  });

  it('links GitHub accounts to an existing project: sends the ordered list and re-renders the links', async () => {
    const calls: Call[] = [];
    let linked: readonly string[] = [];
    const accounts = [
      { id: 'github-1', login: 'octocat', keys: {} },
      { id: 'github-2', login: 'hubot', keys: {} },
    ];
    const mounted = await mount(
      detail(
        client(
          [],
          {
            'GET /v1/git-accounts': accounts,
            [LIST]: () => [{ ...PROJECT, accounts: linked }],
            'PUT /v1/projects/:id/accounts': (call: Call) => {
              linked = (call.body as { accounts: string[] }).accounts;
              return { ...PROJECT, accounts: linked };
            },
          },
          calls,
        ),
      ),
    );
    await settled(mounted, c => c.querySelector('[data-project-accounts-edit]') !== null, 'the link control');
    expect(mounted.container.querySelector('[data-project-accounts="none"]')).not.toBeNull();

    await press(must(mounted.container.querySelector('[data-project-accounts-edit]'), 'the link control'));
    // Pick the second account, then the first: the order of the picks is the order sent (the first is the default).
    await press(must(mounted.container.querySelector('[data-project-accounts-choice="github-2"] input'), 'hubot'));
    await press(must(mounted.container.querySelector('[data-project-accounts-choice="github-1"] input'), 'octocat'));
    await press(must(mounted.container.querySelector('[data-project-accounts-save]'), 'save'));

    await settled(mounted, c => c.querySelector('[data-project-accounts="ready"]') !== null, 'the linked list');
    expect(
      calls.filter(call => call.route === 'PUT /v1/projects/:id/accounts').map(call => [call.params, call.body]),
    ).toEqual([[{ id: PROJECT.id }, { accounts: ['github-2', 'github-1'] }]]);
    expect([...mounted.container.querySelectorAll('[data-project-account]')].map(row => row.textContent)).toEqual([
      '@hubot',
      '@octocat',
    ]);
    await mounted.unmount();
  });

  it('keeps the editor open and says why when the daemon refuses the accounts', async () => {
    const mounted = await mount(
      detail(
        client([], {
          'GET /v1/git-accounts': [{ id: 'github-1', login: 'octocat', keys: {} }],
          'PUT /v1/projects/:id/accounts': refusal(403, 'only the owner links accounts'),
        }),
      ),
    );
    await settled(mounted, c => c.querySelector('[data-project-accounts-edit]') !== null, 'the link control');
    await press(must(mounted.container.querySelector('[data-project-accounts-edit]'), 'the link control'));
    await press(must(mounted.container.querySelector('[data-project-accounts-choice="github-1"] input'), 'octocat'));
    await press(must(mounted.container.querySelector('[data-project-accounts-save]'), 'save'));
    await settled(mounted, c => c.querySelector('[data-project-accounts-editor] [role="alert"]') !== null, 'refusal');

    expect(mounted.container.textContent).toContain('This daemon refused the link: only the owner links accounts');
    await mounted.unmount();
  });
});

describe('linking accounts to a project (review fixes for PR 2288)', () => {
  const ACCOUNTS = 'GET /v1/git-accounts';
  const PUT_ACCOUNTS = 'PUT /v1/projects/:id/accounts';
  const octocat = { id: 'github-1', login: 'octocat', keys: {} };
  const hubot = { id: 'github-2', login: 'hubot', keys: {} };
  const putsOf = (calls: Call[]) =>
    calls.filter(call => call.route === PUT_ACCOUNTS).map(call => [call.params, call.body]);

  it('lets the owner confirm the passkey and link the FIRST account on a project with no links', async () => {
    const calls: Call[] = [];
    const base = client([], { [LIST]: [PROJECT], [PUT_ACCOUNTS]: { ...PROJECT, accounts: ['github-1'] } }, calls);
    // The account list is protected: a read the page makes on its own is refused; the person's press reads it.
    const guarded = {
      call: <Answer,>(route: string, init?: { readonly quiet?: boolean }) =>
        route === ACCOUNTS
          ? init?.quiet === false
            ? Promise.resolve([octocat] as Answer)
            : Promise.reject(refusal(403, 'passkey first', 'grant_step_up_required'))
          : base.call<Answer>(route, init as never),
    } as ProjectsClient;
    const mounted = await mount(detail(guarded));
    await settled(mounted, c => c.querySelector('[data-confirm-to-see]') !== null, 'the confirm action');
    expect(mounted.container.querySelector('[data-project-accounts="none"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-project-accounts-edit]')).toBeNull();

    await press(must(mounted.container.querySelector('[data-confirm-to-see] button'), 'the press'));
    await settled(mounted, c => c.querySelector('[data-project-accounts-edit]') !== null, 'the link control');
    expect(mounted.container.querySelector('[data-confirm-to-see]')).toBeNull();
    await press(must(mounted.container.querySelector('[data-project-accounts-edit]'), 'the link control'));
    await press(must(mounted.container.querySelector('[data-project-accounts-choice="github-1"] input'), 'octocat'));
    await press(must(mounted.container.querySelector('[data-project-accounts-save]'), 'save'));
    await settled(mounted, () => putsOf(calls).length === 1, 'the save');
    expect(putsOf(calls)).toEqual([[{ id: PROJECT.id }, { accounts: ['github-1'] }]]);
    await mounted.unmount();
  });

  it('drops an open editor draft when the page moves to another project on the same daemon', async () => {
    const calls: Call[] = [];
    const other = { ...ANSWERED, accounts: ['github-1'] };
    const c = client([], { [ACCOUNTS]: [octocat, hubot], [LIST]: [PROJECT, other] }, calls);
    const mounted = await mount(detail(c));
    await settled(mounted, x => x.querySelector('[data-project-accounts-edit]') !== null, 'the link control');
    await press(must(mounted.container.querySelector('[data-project-accounts-edit]'), 'the link control'));
    await press(must(mounted.container.querySelector('[data-project-accounts-choice="github-2"] input'), 'hubot'));

    await mounted.render(detail(c, ANSWERED.id));
    await settled(
      mounted,
      x => x.querySelector(`[data-project-detail="${ANSWERED.id}"]`) !== null,
      'the other project',
    );
    // The first project's draft did not follow the person: no editor is open, and opening one starts from THIS project.
    expect(mounted.container.querySelector('[data-project-accounts-editor]')).toBeNull();
    await settled(mounted, x => x.querySelector('[data-project-accounts-edit]') !== null, 'the link control');
    await press(must(mounted.container.querySelector('[data-project-accounts-edit]'), 'the link control'));
    const checked = (id: string) =>
      (mounted.container.querySelector(`[data-project-accounts-choice="${id}"] input`) as HTMLInputElement).checked;
    expect([checked('github-1'), checked('github-2')]).toEqual([true, false]);
    await press(must(mounted.container.querySelector('[data-project-accounts-save]'), 'save'));
    await settled(mounted, () => putsOf(calls).length === 1, 'the save');
    expect(putsOf(calls)).toEqual([[{ id: ANSWERED.id }, { accounts: ['github-1'] }]]);
    await mounted.unmount();
  });

  const removedDefault = async (calls: Call[]) => {
    const linked = { ...PROJECT, accounts: ['github-9', 'github-1'] };
    const mounted = await mount(
      detail(client([], { [ACCOUNTS]: [octocat, hubot], [LIST]: [linked], [PUT_ACCOUNTS]: linked }, calls)),
    );
    await settled(mounted, x => x.querySelector('[data-project-accounts-edit]') !== null, 'the link control');
    await press(must(mounted.container.querySelector('[data-project-accounts-edit]'), 'the link control'));
    return mounted;
  };

  it('shows a removed default in the editor and lets the owner choose a new default, keeping the other links', async () => {
    const calls: Call[] = [];
    const mounted = await removedDefault(calls);
    const gone = must(mounted.container.querySelector('[data-project-accounts-choice="github-9"]'), 'the removed link');
    expect(gone.textContent).toContain('account removed');
    expect(mounted.container.querySelector('[data-project-accounts-default-gone]')).not.toBeNull();

    await press(must(mounted.container.querySelector('[data-project-accounts-choice="github-2"] input'), 'hubot'));
    await press(
      must(mounted.container.querySelector('[data-project-accounts-make-default="github-2"]'), 'make default'),
    );
    expect(mounted.container.querySelector('[data-project-accounts-default-gone]')).toBeNull();
    await press(must(mounted.container.querySelector('[data-project-accounts-save]'), 'save'));
    await settled(mounted, () => putsOf(calls).length === 1, 'the save');
    expect(putsOf(calls)).toEqual([[{ id: PROJECT.id }, { accounts: ['github-2', 'github-9', 'github-1'] }]]);
    await mounted.unmount();
  });

  it('lets the owner drop the removed link, so the next account becomes the default', async () => {
    const calls: Call[] = [];
    const mounted = await removedDefault(calls);
    await press(
      must(mounted.container.querySelector('[data-project-accounts-choice="github-9"] input'), 'removed link'),
    );
    await press(must(mounted.container.querySelector('[data-project-accounts-save]'), 'save'));
    await settled(mounted, () => putsOf(calls).length === 1, 'the save');
    expect(putsOf(calls)).toEqual([[{ id: PROJECT.id }, { accounts: ['github-1'] }]]);
    await mounted.unmount();
  });
});

describe('ProjectDetailPage setup (B5-19 S11)', () => {
  const FILE = 'GET /v1/config/file';
  /** The project's settings file as the daemon answers it; a harness file is absent. */
  const settingsFile = (text: string | null) => (call: Call) =>
    (call.query?.path ?? '').startsWith('projects/')
      ? { path: call.query?.path, exists: text !== null, text: text ?? '', etag: 'e1' }
      : { path: call.query?.path, exists: false, text: '', etag: 'absent' };

  /** The page has asked for the settings file and drawn what it answered. */
  const afterRead = async (calls: Call[]): Promise<void> => {
    await settleUntil(() => calls.some(call => call.route === FILE), 'the settings read', interact);
    await interact(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
  };

  it('offers to finish setting up a project whose file does not say it was, in one line with one outline button; Settings is in the three dots', async () => {
    const mounted = await mount(detail(client([], { [FILE]: settingsFile(null) })));
    await shown(mounted);
    await settled(mounted, c => c.querySelector('[data-setup-banner]') !== null, 'the banner');
    expect(mounted.container.querySelector('[data-setup-banner]')?.textContent).toContain('Finish setting up ferretry');

    const banner = must(mounted.container.querySelector('[data-setup-banner]'), 'the banner');
    expect(banner.querySelectorAll('button')).toHaveLength(1);
    expect(banner.querySelector('[data-setup-settings]')).toBeNull();
    expect(banner.querySelector('button')?.textContent).toBe('Open the steps');
    expect(banner.querySelector('[data-variant="primary"]')).toBeNull();
    await press(must(mounted.container.querySelector('[data-project-settings-link]'), 'Settings in the dots'));
    expect(window.location.pathname).toBe(`/d/workstation/projects/${PROJECT.id}/settings`);
    await mounted.unmount();
  });

  it('opens the steps at Repos from the banner (not at Where: the project exists)', async () => {
    const mounted = await mount(detail(client([], { [FILE]: settingsFile(null) })));
    await shown(mounted);
    await settled(mounted, c => c.querySelector('[data-setup-banner]') !== null, 'the banner');
    await press(must(mounted.container.querySelector('[data-setup-steps]'), 'Open the steps'));
    expect(mounted.container.querySelector('[data-create-project="repos"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-create-project="where"]')).toBeNull();
    await mounted.unmount();
  });

  it('draws no banner once the file says the setup was finished, and says nothing while the file is unread or unreadable', async () => {
    const finishedCalls: Call[] = [];
    const finished = await mount(
      detail(
        client([], { [FILE]: settingsFile('setup:\n  completedAt: "2026-12-12T10:00:00.000Z"\n') }, finishedCalls),
      ),
    );
    await shown(finished);
    await afterRead(finishedCalls);
    expect(finished.container.querySelector('[data-setup-banner]')).toBeNull();
    await finished.unmount();

    const brokenCalls: Call[] = [];
    const broken = await mount(detail(client([], { [FILE]: new Error('the config is unreadable') }, brokenCalls)));
    await shown(broken);
    await afterRead(brokenCalls);
    expect(broken.container.querySelector('[data-setup-banner]')).toBeNull();
    await broken.unmount();
  });

  it('says the unfinished setup once: while the page asks which repositories belong here the banner is not drawn, and it is when a repository is there', async () => {
    const bare = ProjectInfoSchema.parse({ ...PROJECT, repos: [], extraRepos: [], git: undefined });
    const asked = await mount(
      detail(client([], { [FILE]: settingsFile(null), [LIST]: [bare] }), PROJECT.id, 'workstation', 'overview'),
    );
    await settled(
      asked,
      c => c.querySelector('[data-project-looking], [data-project-question]') !== null,
      'the question',
    );
    expect(asked.container.querySelector('[data-setup-banner]')).toBeNull();
    await asked.unmount();

    const withRepository = ProjectInfoSchema.parse({
      ...PROJECT,
      repos: [{ path: '.', remote: 'https://github.com/fake-org/site.git', provider: 'github' }],
    });
    const settledProject = await mount(
      detail(
        client([], { [FILE]: settingsFile(null), [LIST]: [withRepository] }),
        PROJECT.id,
        'workstation',
        'overview',
      ),
    );
    await settled(settledProject, c => c.querySelector('[data-setup-banner]') !== null, 'the banner');
    expect(settledProject.container.querySelector('[data-project-looking]')).toBeNull();
    await settledProject.unmount();
  });

  it('starts a ferret on the runtime the project names, and on none when it names none', async () => {
    const namedCalls: Call[] = [];
    const named = await mount(
      detail(
        client(
          [],
          {
            [FILE]: settingsFile('defaults:\n  runtime: "codex-default"\n'),
            'GET /v1/projects/:id/folder': { present: true },
          },
          namedCalls,
        ),
      ),
    );
    await shown(named);
    await afterRead(namedCalls);
    await settled(named, c => c.querySelector<HTMLButtonElement>('[data-project-start]')?.disabled === false, 'Start');
    await press(buttonSaying(named, 'Start a ferret here'));
    expect(`${window.location.pathname}${window.location.search}`).toBe(
      `/d/workstation/new?folder=${encodeURIComponent('/work/ferretry')}&agent=codex-default`,
    );
    await named.unmount();
  });

  it('has a Settings button that opens the project’s settings screen', async () => {
    const mounted = await mount(detail(client()));
    await shown(mounted);
    await press(must(mounted.container.querySelector(`[data-project-settings-link="${PROJECT.id}"]`), 'Settings'));
    expect(window.location.pathname).toBe(`/d/workstation/projects/${PROJECT.id}/settings`);
    await mounted.unmount();
  });
});

describe('ProjectDetailPage: the folder was moved', () => {
  const FOLDER = 'GET /v1/projects/:id/folder';
  const MOVE = 'POST /v1/projects/:id/move';

  it('says "Folder not found" when the folder is gone, and not when it is there or the read failed', async () => {
    const gone = await mount(detail(client([], { [FOLDER]: { present: false } })));
    await settled(gone, c => c.querySelector('[data-folder-missing]') !== null, 'Folder not found');
    expect(gone.container.textContent).toContain('Moved it? Point to the new folder');
    await gone.unmount();

    const calls: Call[] = [];
    const there = await mount(detail(client([], { [FOLDER]: { present: true } }, calls)));
    await shown(there);
    await settled(there, () => calls.some(call => call.route === FOLDER), 'the folder read');
    expect(there.container.querySelector('[data-folder-missing]')).toBeNull();
    await there.unmount();

    // A read that failed says nothing about the folder: unknown is not gone.
    const failed = await mount(detail(client([], { [FOLDER]: new Error('no route') }, calls)));
    await shown(failed);
    expect(failed.container.querySelector('[data-folder-missing]')).toBeNull();
    await failed.unmount();
  });

  it('pointing at the new folder moves the project: the registry is read again and the notice goes', async () => {
    const listed: unknown[] = [[PROJECT], [{ ...PROJECT, path: '/work/moved/ferretry' }]];
    let reads = 0;
    const moved = { ...PROJECT, path: '/work/moved/ferretry' };
    const calls: Call[] = [];
    const mounted = await mount(
      detail(
        client(
          [],
          {
            [LIST]: () => listed[Math.min(reads++, 1)],
            // the new folder is there; the old one is not
            [FOLDER]: (call: Call) => ({ present: reads > 1 && call !== undefined }),
            [MOVE]: moved,
            'GET /v1/projects/folders': {
              path: moved.path,
              crumbs: [{ name: 'ferretry', path: moved.path }],
              entries: [],
              truncated: false,
            },
          },
          calls,
        ),
      ),
    );
    await settled(mounted, c => c.querySelector('[data-folder-missing]') !== null, 'Folder not found');
    await press(buttonSaying(mounted, 'Moved it? Point to the new folder'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(buttonSaying(mounted, 'Use this folder'));
    await settled(mounted, c => c.querySelector('[data-folder-missing]') === null, 'the notice gone');
    expect(calls.find(call => call.route === MOVE)).toMatchObject({
      params: { id: PROJECT.id },
      body: { folder: moved.path },
    });
    // The project had no linked worktrees: nothing is said about them.
    expect(mounted.container.querySelector('[data-moved-note]')).toBeNull();
    await mounted.unmount();
  });

  it('says how many linked worktrees git repaired and how many it left, once the project is read at its new folder', async () => {
    const listed: unknown[] = [[PROJECT], [{ ...PROJECT, path: '/work/moved/ferretry' }]];
    let reads = 0;
    const moved = { ...PROJECT, path: '/work/moved/ferretry', worktrees: { repaired: 2, left: 1 } };
    const mounted = await mount(
      detail(
        client([], {
          [LIST]: () => listed[Math.min(reads++, 1)],
          [FOLDER]: () => ({ present: reads > 1 }),
          [MOVE]: moved,
          'GET /v1/projects/folders': {
            path: moved.path,
            crumbs: [{ name: 'ferretry', path: moved.path }],
            entries: [],
            truncated: false,
          },
        }),
      ),
    );
    await settled(mounted, c => c.querySelector('[data-folder-missing]') !== null, 'Folder not found');
    await press(buttonSaying(mounted, 'Moved it? Point to the new folder'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(buttonSaying(mounted, 'Use this folder'));
    await settled(mounted, c => c.querySelector('[data-moved-note]') !== null, 'the note');
    expect(mounted.container.querySelector('[data-moved-note]')?.textContent).toBe(
      'Moved. 2 linked worktrees repaired, 1 left (folder gone, or git could not fix it).',
    );
    await mounted.unmount();
  });
});

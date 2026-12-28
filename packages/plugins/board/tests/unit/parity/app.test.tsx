/**
 * Board's app half, parity with today's Board surfaces (docs/design/rebuild-parity.tsv, owner `board`, kind S).
 *
 * Each surface is proved by drawing it: the half the shell builds is mounted (screens, panels, the settings tab and
 * both renderers, every one lazy behind a Suspense boundary as the shell mounts it) over a scripted daemon client, and
 * the test reads what it drew. The views' own behaviour is in the ported rendering suites under `tests/unit/app/`,
 * whose test names carry the same row ids.
 */
import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import type { PanelProps, PluginClient, RendererProps, ScreenProps, SettingsProps } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent, Suspense } from 'react';
import manifest from '../../../manifest.ts';
import app from '../../../app/index.ts';
import { NO_BOARD_FILTERS, boardFiltersToSearch, parseBoardFilters } from '../../../app/lib/board-model.ts';
import { parseWorkName } from '../../../app/lib/task-name.ts';
import { taskSaid } from '../../../app/lib/task-table.ts';
import { boardPath, taskPagePath } from '../../../app/lib/paths.ts';
import { BoardFilterSheet } from '../../../app/views/board-filters.tsx';
import { TaskName } from '../../../app/views/task-name.tsx';
import { boardTask, COUNTS, PROJECT } from '../app/board-support.ts';

const LEAD = 'mvuc7tsf-0c3d50df';

const TASKS = [
  boardTask('F1', { laneId: 'new', title: 'Fix the scroller' }),
  boardTask('F2', { laneId: 'doing', title: 'Draw the lanes', parent: { id: 'F1' }, dependsOn: [] }),
  boardTask('F3', { laneId: 'built', title: 'Wait on the lanes', blockedBy: [{ id: 'F2' }] }),
];

/** A daemon that answers Board's reads from the tasks above; a route it does not know fails like an old daemon. */
let configText = '# the watch\ngithub:\n  watch: true\n';
const puts: { text: string; etag: string }[] = [];
let putOutcome: 'applied' | 'pending' = 'applied';
const daemon: PluginClient = {
  call: async (
    route: string,
    init?: { readonly params?: Readonly<Record<string, string>>; readonly query?: Readonly<Record<string, string>> },
  ) => {
    switch (route) {
      case 'GET /v1/board/find': {
        const asked = init?.query ?? {};
        if (asked.since !== undefined) return { v: 1, tasks: [], gone: [], reset: false, version: 1 };
        const tasks = TASKS.filter(entry =>
          asked.lane !== undefined
            ? entry.laneId === asked.lane
            : asked.parent !== undefined
              ? entry.parent?.id === asked.parent
              : (asked.ferrets ?? '').split(',').includes(entry.owner),
        );
        return { v: 1, tasks, next: null, version: 1, category: null };
      }
      case 'GET /v1/board/counts':
        return { counts: COUNTS, lanes: {}, version: 1, quarantined: [] };
      case 'GET /v1/board/projects':
        return {
          projects: [{ id: PROJECT, name: 'ferretry', path: '/work/ferretry' }],
          current: null,
        };
      case 'GET /v1/board/ids':
        return { ids: TASKS.map(entry => entry.id) };
      case 'GET /v1/board/tasks/:taskId': {
        const found = TASKS.find(entry => entry.id === init?.params?.taskId);
        if (found === undefined) throw Object.assign(new Error('no such card'), { status: 404 });
        return { card: found };
      }
      case 'GET /v1/ferrets':
        return [{ id: LEAD, name: 'denisha' }];
      case 'GET /v1/health':
        return { version: '5.0.0' };
      case 'GET /v1/config/file':
        return { path: 'board.yaml', exists: true, text: configText, etag: 'etag-1' };
      case 'PUT /v1/config/file':
        puts.push((init as { body: { text: string; etag: string } }).body);
        return { path: 'board.yaml', etag: 'etag-2', outcome: putOutcome };
      default:
        throw new Error(`no route ${route}`);
    }
  },
  subscribe: () => () => undefined,
} as unknown as PluginClient;

const half = app.build?.({ manifest, client: daemon });

/**
 * Every surface is a lazy chunk (`import('./views/surfaces.tsx')`), and `settleUntil` counts event-loop turns, not
 * time: on a loaded runner the first, cold load outlasts the turns and the first draw is empty. Loading the chunk once
 * here, with a real-time budget, makes every draw below wait on a warm module.
 */
beforeAll(async () => {
  await import('../../../app/views/surfaces.tsx');
}, 60_000);

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  globalThis.history?.replaceState({}, '', '/');
});

/** Puts the address bar at `path`. `mount` registers the DOM on first use, so an address set first needs one. */
const at = async (path: string): Promise<void> => {
  if (typeof window === 'undefined') await (await mount(<i />)).unmount();
  window.history.replaceState({}, '', path);
};

/** Mounts one of the half's surfaces as the shell does (inside Suspense), and waits for `ready`. */
const draw = async <Props extends object>(
  component: unknown,
  props: Props,
  ready: (root: HTMLElement) => boolean,
  what: string,
): Promise<HTMLElement> => {
  const element = createElement(
    Suspense,
    { fallback: null },
    createElement(component as FunctionComponent<Props>, props),
  );
  view = await mount(element);
  const root = view.container;
  await settleUntil(
    () => ready(root),
    () => `${what}; drew: ${root.textContent ?? ''}`,
    interact,
  );
  return root;
};

const screen = (id: 'board' | 'task' | 'card', params: ScreenProps['params']) => ({
  component: half?.screens[id],
  params,
});

const drawBoard = async (search = '', params: ScreenProps['params'] = {}): Promise<HTMLElement> => {
  await at(`/d/studio/board${search}`);
  const { component } = screen('board', params);
  return await draw<ScreenProps>(
    component,
    { params },
    root => root.querySelector('[data-task="F1"]') !== null,
    'the board drew F1',
  );
};

describe('the app half the shell builds', () => {
  it('S-0341 PAGE_SLOTS Board: the board and one task are screens (the card screen is the old address), and the board screen draws the board', async () => {
    expect(Object.keys(half?.screens ?? {}).sort()).toEqual(['board', 'card', 'task']);
    expect(manifest.ui?.screens?.find(entry => entry.id === 'board')?.path).toBe('board/:project?');
    const root = await drawBoard();
    expect([...root.querySelectorAll('[data-task]')].map(node => node.getAttribute('data-task'))).toEqual([
      'F1',
      'F2',
      'F3',
    ]);
  });

  it('S-0129 LeanGroupPanel: a ferret’s cards are a panel beside the ferret, drawing that ferret’s cards', async () => {
    expect(Object.keys(half?.panels ?? {}).sort()).toEqual([
      'card-progress',
      'cards-of-ferret',
      'decision-action',
      'ferret-work-mode',
      'item-work',
      'topic-health',
      'topic-tasks',
    ]);
    expect(manifest.ui?.panels?.find(entry => entry.id === 'cards-of-ferret')).toMatchObject({ slot: 'ferret.side' });
    const root = await draw<PanelProps>(
      half?.panels['cards-of-ferret'],
      { subject: LEAD },
      node => node.querySelector('[data-task]') !== null,
      'the panel drew a card of the ferret',
    );
    expect(root.querySelector('[data-task="F1"]')).not.toBeNull();
  });

  it('S-0298 feature board: the settings tab is a switch for the GitHub watch, saved in config/board.yaml', async () => {
    expect(Object.keys(half?.settings ?? {})).toEqual(['board']);
    puts.length = 0;
    configText = '# the watch\ngithub:\n  watch: true\n';
    const root = await draw<SettingsProps>(
      half?.settings.board,
      {},
      node => node.querySelector('[data-settings="board"] [role="switch"]') !== null,
      'the Board settings switch',
    );
    const toggle = root.querySelector<HTMLElement>('[role="switch"]');
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    expect(root.textContent).not.toContain('edit github');
    toggle?.click();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(puts).toHaveLength(1);
    expect(puts[0]?.etag).toBe('etag-1');
    expect(puts[0]?.text).toContain('# the watch');
    expect(puts[0]?.text).toContain('watch: false');
  });

  it('S-0298 feature board: a switch change the daemon holds for the owner is said to be held, not shown as saved', async () => {
    puts.length = 0;
    putOutcome = 'pending';
    configText = 'github:\n  watch: true\n';
    try {
      const root = await draw<SettingsProps>(
        half?.settings.board,
        {},
        node => node.querySelector('[data-settings="board"] [role="switch"]') !== null,
        'the Board settings switch',
      );
      root.querySelector<HTMLElement>('[role="switch"]')?.click();
      await settleUntil(
        () =>
          root.textContent?.includes(
            'Not in effect yet: something in this file waits for you. Look at it in Settings › Files first; confirming puts ALL of it into effect.',
          ) === true,
        () => `the change is said to be held; drew: ${root.textContent ?? ''}`,
        interact,
      );
    } finally {
      putOutcome = 'applied';
    }
  });

  it('S-0298 feature board: a &F12 reference links the card by its title, and the card ask names it with no button', async () => {
    expect(Object.keys(half?.renderers ?? {}).sort()).toEqual(['reference:&', 'reference:&board']);
    const reference = await draw<RendererProps>(
      half?.renderers['reference:&'],
      { value: '&F1' },
      node => node.querySelector('a') !== null,
      'the reference link',
    );
    expect(reference.querySelector('a')?.getAttribute('href')).toBe(taskPagePath('F1'));
    expect(reference.querySelector('a')?.getAttribute('title')).toBe('Fix the scroller');
    // A plain click opens the task in the app (a link with no opener was inert), through the address and the shell's router.
    const before = globalThis.location.pathname;
    (reference.querySelector('a') as HTMLAnchorElement).dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
    );
    expect(globalThis.location.pathname).toBe(taskPagePath('F1'));
    globalThis.history.replaceState(null, '', before);
    await view?.unmount();
  });

  it('S-0298 feature board: a place that names a task gets the link by its title; the code stays where only the code is written', async () => {
    const named = await draw<RendererProps>(
      half?.renderers['reference:&'],
      { value: { id: 'F1', as: 'title' } },
      node => node.querySelector('a') !== null,
      'the link by the title',
    );
    expect(named.textContent).toBe('Fix the scroller');
    expect(named.querySelector('a')?.getAttribute('href')).toBe(taskPagePath('F1'));
    await view?.unmount();

    const coded = await draw<RendererProps>(
      half?.renderers['reference:&'],
      { value: { id: 'F1' } },
      node => node.querySelector('a') !== null,
      'the link by the code',
    );
    expect(coded.textContent).toBe('&F1');
    await view?.unmount();

    // A task this machine does not have: nothing is made up, the code is all there is.
    const unknown = await draw<RendererProps>(
      half?.renderers['reference:&'],
      { value: { id: 'F404', as: 'title' } },
      node => (node.textContent ?? '').includes('F404'),
      'the unknown task as plain text',
    );
    expect(unknown.querySelector('a')).toBeNull();
    expect(unknown.textContent).toBe('&F404');
  });

  it('S-0298 feature board: a list of tasks gets the Table’s own line, and one that is not there says so on its line', async () => {
    const line = await draw<RendererProps>(
      half?.renderers['reference:&'],
      { value: { id: 'F1', as: 'row' } },
      node => node.querySelector('a.fy-table__line') !== null,
      'the line of the task',
    );
    expect(line.querySelector('.fy-table__name')?.textContent).toBe('Fix the scroller');
    expect(line.querySelector('.fy-table__status')?.textContent).toBe(taskSaid(must(TASKS[0], 'F1')).words);
    expect(line.querySelector('a')?.getAttribute('href')).toBe(taskPagePath('F1'));
    await view?.unmount();

    const gone = await draw<RendererProps>(
      half?.renderers['reference:&'],
      { value: { id: 'F404', as: 'row' } },
      node => node.querySelector('[role="note"]') !== null && !(node.textContent ?? '').startsWith('Reading'),
      'the line of a task that is not there',
    );
    expect(gone.querySelector('a')).toBeNull();
    expect(gone.textContent).toContain('&F404');
  });

  it('S-0298 feature board: a card or board block of a chat draws the real card and its lane, named by the ferret', async () => {
    const children = await draw<RendererProps>(
      half?.renderers['reference:&board'],
      { value: { kind: 'children', parent: 'F1' } },
      node => node.querySelector('[data-task="F2"]') !== null,
      'the children of F1 as a mini board',
    );
    expect(children.textContent).toContain('Draw the lanes');
    expect(children.textContent).toContain('Doing');
    expect(children.querySelector('[data-task="F3"]')).toBeNull();
    await view?.unmount();

    const one = await draw<RendererProps>(
      half?.renderers['reference:&board'],
      { value: { kind: 'card', id: 'F1' } },
      node => node.querySelector('[data-embed-card="F1"] a') !== null,
      'the card F1 with its link',
    );
    expect(one.textContent).toContain('Fix the scroller');
    await view?.unmount();

    const nothing = await draw<RendererProps>(
      half?.renderers['reference:&board'],
      { value: 'not a block' },
      node => node.isConnected,
      'a value that names nothing',
    );
    expect(nothing.innerHTML).toBe('');
  });

  it('S-0298 feature board: a &F7 reference links only a card the machine lists, whether or not its read answers', async () => {
    // The machine lists F1 and F7 but refuses to read F7 in full; it has never heard of F404.
    const listing: PluginClient = {
      call: async (route: string, init?: { readonly params?: Readonly<Record<string, string>> }) => {
        if (route === 'GET /v1/board/ids') return { ids: ['F1', 'F7'] };
        if (route === 'GET /v1/board/tasks/:taskId') {
          const found = TASKS.find(entry => entry.id === init?.params?.taskId);
          if (found === undefined) throw Object.assign(new Error('refused'), { status: 403 });
          return { card: found };
        }
        throw new Error(`no route ${route}`);
      },
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    const listed = app.build?.({ manifest, client: listing });

    const proved = await draw<RendererProps>(
      listed?.renderers['reference:&'],
      { value: '&F7' },
      node => node.querySelector('a') !== null,
      'the listed card links although its read was refused',
    );
    expect(proved.querySelector('a')?.getAttribute('href')).toBe(taskPagePath('F7'));
    await view?.unmount();

    const unproved = await draw<RendererProps>(
      listed?.renderers['reference:&'],
      { value: '&F404' },
      node => (node.textContent ?? '').includes('F404'),
      'the unlisted card reads as plain text',
    );
    await settleUntil(
      () => true,
      () => 'settled',
      interact,
    );
    expect(unproved.querySelector('a')).toBeNull();
    expect(unproved.textContent).toBe('&F404');
  });

  it('S-0298 feature board: the task is read-only status, so its page draws no answer surface', async () => {
    const root = await draw<ScreenProps>(
      half?.screens.task,
      { params: { id: 'F1' } },
      node => (node.textContent ?? '').includes('Fix the scroller'),
      'the card page of F1',
    );
    expect(root.querySelector('textarea, form')).toBeNull();
    const buttons = [...root.querySelectorAll('button')].map(button => (button.textContent ?? '').trim());
    for (const answer of ['Done', 'Not good', 'Reopen', 'Approve', 'Answer', 'Send'])
      expect(buttons).not.toContain(answer);
  });
});

describe('the old card address', () => {
  it('O18 /card/<id> shows the task and moves the address to /task/<id>: links in old transcripts keep working', async () => {
    await at('/d/studio/card/F1');
    const Card = half?.screens.card as FunctionComponent<ScreenProps>;
    const root = await draw<ScreenProps>(
      (props: ScreenProps) => (
        <RouterProvider>
          <Card {...props} />
        </RouterProvider>
      ),
      { params: { id: 'F1' } },
      node => (node.textContent ?? '').includes('Fix the scroller'),
      'the task page of F1, reached by its old address',
    );
    expect(root.textContent).toContain('Fix the scroller');
    expect(window.location.pathname).toBe('/d/studio/task/F1');
  });

  it('O18 the manifest names both screens: task/:id, and card/:id kept for the old links', () => {
    expect(manifest.ui?.screens?.map(entry => [entry.id, entry.path])).toEqual([
      ['board', 'board/:project?'],
      ['task', 'task/:id'],
      ['card', 'card/:id'],
    ]);
  });
});

describe('the board page and its views', () => {
  it('S-0038 BoardPage: the board screen draws the page with its view tabs', async () => {
    const root = await drawBoard();
    expect(root.querySelector('h1')).not.toBeNull();
    expect(root.querySelectorAll('[data-view-tab]')).toHaveLength(3);
  });

  it('W-89 BoardPage: the one project is named with its count, and the tab says what the view is', async () => {
    const root = await drawBoard();
    expect(root.querySelector('.fy-board-project__name')).not.toBeNull();
    expect(root.querySelector('.fy-board-project__count')?.textContent).toMatch(/^\d+ tasks?$/);
    expect(root.querySelector('[data-board-hint]')).toBeNull();
    expect(root.querySelector('[data-view-tab="kanban"]')?.getAttribute('title')).toContain('Each project is a row');
    expect(root.querySelector('[data-view-tab="list"]')?.getAttribute('title')).toBe('Every task in one list');
  });

  it('S-0124 KanbanView: the default view is lanes of cards', async () => {
    const root = await drawBoard();
    expect(root.querySelector('.fy-board-lane__name')?.textContent).toBe('Triage');
  });

  it('S-0266 BoardList: ?view=list draws the List, one line a task, grouped by stage', async () => {
    await at('/d/studio/board?view=list');
    const root = await draw<ScreenProps>(
      half?.screens.board,
      { params: {} },
      node => node.querySelector('.fy-board-list__row') !== null,
      'the list rows',
    );
    expect(root.querySelector('.fy-board-list__head')).not.toBeNull();
  });

  it('S-0273 TreeView: ?view=tree indents a child under its lead', async () => {
    const root = await drawBoard('?view=tree');
    expect(root.querySelector('[data-task="F2"]')?.getAttribute('data-depth')).toBe('1');
  });

  it('S-0088 DependenciesView: ?view=dependencies lists what waits on what', async () => {
    await at('/d/studio/board?view=dependencies');
    const root = await draw<ScreenProps>(
      half?.screens.board,
      { params: {} },
      node => node.querySelector('[data-dep]') !== null,
      'the dependency lines',
    );
    expect(root.querySelector('[data-dep="blocked-by"]')?.textContent).toContain('&F2');
  });

  it('S-0032 ArchiveView: ?view=archive offers the archive search', async () => {
    await at('/d/studio/board?view=archive');
    const root = await draw<ScreenProps>(
      half?.screens.board,
      { params: {} },
      node => node.querySelector('input[aria-label="Search the archive"]') !== null,
      'the archive search',
    );
    expect(root.querySelector('input[aria-label="Search the archive"]')).not.toBeNull();
  });

  it('S-0037 BoardFilterSheet: the Filters button opens the sheet of filter fields', async () => {
    view = await mount(
      <BoardFilterSheet
        choices={{ projects: [], machines: [], ferrets: [], lanes: ['Todo'] }}
        filters={NO_BOARD_FILTERS}
        onChange={() => undefined}
      />,
    );
    const toggle = must(view.container.querySelector<HTMLButtonElement>('.fy-board-filters__toggle'), 'Filters');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await interact(() => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('#board-filter-sheet')?.textContent).toContain('Filters');
  });

  it('S-0040 BoardSideTab: the cards-of-ferret panel is the side tab, one card per row', async () => {
    const root = await draw<PanelProps>(
      half?.panels['cards-of-ferret'],
      { subject: LEAD },
      node => node.querySelector('[data-task]') !== null,
      'the side tab drew a card',
    );
    expect(root.querySelector('[data-task="F1"]')?.textContent).toContain('Fix the scroller');
  });

  it('S-0040 BoardSideTab: the panel reads only through its own client, for the ferret it sits beside', async () => {
    const asked: string[] = [];
    const spy = {
      ...daemon,
      call: async (route: string, init?: unknown) => {
        asked.push(route);
        return await (daemon as unknown as { call: (r: string, i?: unknown) => Promise<unknown> }).call(route, init);
      },
    } as unknown as PluginClient;
    const own = app.build?.({ manifest, client: spy });
    await draw<PanelProps>(
      own?.panels['cards-of-ferret'],
      { subject: LEAD },
      node => node.querySelector('[data-task]') !== null,
      'the side tab drew a card',
    );
    expect(asked).toContain('GET /v1/board/find');
    expect(asked).not.toContain('GET /v1/board');
    expect(asked.every(route => route.startsWith('GET /v1/'))).toBe(true);
  });

  it('S-0040 BoardSideTab: fails closed on a refusal — no card is drawn from a board that was not read', async () => {
    const refusing = {
      call: async () => {
        throw Object.assign(new Error('refused'), { status: 403, code: 'forbidden' });
      },
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    const own = app.build?.({ manifest, client: refusing });
    const root = await draw<PanelProps>(
      own?.panels['cards-of-ferret'],
      { subject: LEAD },
      node => (node.textContent ?? '') !== '',
      'the side tab said something',
    );
    expect(root.querySelector('[data-task]')).toBeNull();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('The board could not be read');
  });
});

describe('a board file another version wrote', () => {
  const refusedWith = (message: string): PluginClient =>
    ({
      call: async () => {
        throw Object.assign(new Error(message), { status: 503, code: 'unavailable' });
      },
      subscribe: () => () => undefined,
    }) as unknown as PluginClient;
  const sideTab = async (message: string) => {
    const own = app.build?.({ manifest, client: refusedWith(message) });
    return await draw<PanelProps>(
      own?.panels['cards-of-ferret'],
      { subject: LEAD },
      node => (node.textContent ?? '') !== '',
      'the side tab said something',
    );
  };

  it('BoardSideTab: "changed by another version" words from the daemon are shown as they are, not "could not be read"', async () => {
    const root = await sideTab(NEWER_FILE_WORDS);
    const alert = root.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alert).toContain(NEWER_FILE_WORDS);
    expect(alert).not.toContain('could not be read');
  });

  it('BoardSideTab: any other 503 keeps the old words', async () => {
    const root = await sideTab('the board cannot be reached right now');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('The board could not be read');
  });
});

describe('the lane editor and the board switch', () => {
  it('S-0041 BoardSwitchView: whether a project uses the board is Board’s route, read and put by the Projects app', () => {
    const routes = (manifest.actions?.routes ?? []).map(route => route.key);
    expect(routes).toContain('GET /v1/board/projects/:projectId/switch');
    expect(routes).toContain('PUT /v1/board/projects/:projectId/switch');
  });
});

describe('words and routes', () => {
  it('S-0333 feature tasks: a card’s name is drawn as a teammate prefix and the work', async () => {
    expect(parseWorkName('[Hayden] Fix the scroller')).toEqual({ prefix: 'Hayden', task: 'Fix the scroller' });
    expect(parseWorkName('Fix the scroller')).toEqual({ prefix: null, task: 'Fix the scroller' });
    expect(parseWorkName('fix [Hayden] later').prefix).toBeNull();
    view = await mount(<TaskName name="[Hayden] Fix the scroller" />);
    expect(view.container.textContent).toBe('HaydenFix the scroller');
    expect(view.container.querySelector('[title]')?.getAttribute('title')).toBe('[Hayden] Fix the scroller');
  });

  it('S-0369 daemonBoardPath: the board is /board under the daemon the address is on', async () => {
    expect(boardPath()).toBe('/board');
    await at('/d/studio/board');
    expect(boardPath()).toBe('/d/studio/board');
  });

  it('S-0367 daemonBoardCardPath: a card has a page of its own', () => {
    expect(taskPagePath('F12')).toBe('/task/F12');
  });

  it('S-0367 daemonBoardCardPath: it is per daemon, so under /d/<daemon>/ on a daemon address', async () => {
    await at('/d/studio/board/F1');
    expect(taskPagePath('F12')).toBe('/d/studio/task/F12');
  });

  it('S-0368 daemonBoardForFerretPath: a ferret’s board is the board narrowed by ?ferret=', () => {
    const ferret = 'mvuc7tsf-0c3d50df';
    const search = boardFiltersToSearch({ ...NO_BOARD_FILTERS, ferret }).toString();
    expect(new URLSearchParams(search).get('ferret')).toBe(ferret);
    expect(parseBoardFilters(search).ferret).toBe(ferret);
  });

  it('S-0449 board-for-ferret: the narrowing the "Board for <ferret>" destination opens is the same filter', () => {
    expect(parseBoardFilters('ferret=abc').ferret).toBe('abc');
  });
});

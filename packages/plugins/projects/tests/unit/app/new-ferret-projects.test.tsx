import { afterEach, describe, expect, it } from 'bun:test';
import type { ReactNode } from 'react';
import { interact, type Mounted, mount, must, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import {
  type ProjectsConnectAccountProps,
  ProjectInfoSchema,
  PROJECTS_CONNECT_ACCOUNT_HOOK,
} from '../../../contract/index.ts';
import { deviceOpened } from '../../../app/features/project-switch/opened-store.ts';
import { devicePins } from '../../../app/features/project-switch/pins-store.ts';
import { pinKey } from '../../../app/features/project-switch/switch-model.ts';
import { createNewFerretProjectsPanel } from '../../../app/views/new-ferret-projects.tsx';
import { startFerretHref } from '../../../app/lib/start-href.ts';
import { projectLine } from '../../../app/lib/project-line.ts';
import { type Call, clickEvent, PROJECT, refusal, scripted } from './support/client.ts';

const SECOND = ProjectInfoSchema.parse({
  id: '33333333-3333-4333-8333-333333333333',
  name: 'website',
  path: '/work/website',
  source: 'clone',
  createdAt: '2026-08-02T10:00:00.000Z',
  repos: [{ path: '.', remote: 'https://github.com/acme/website', provider: 'github' }],
});

let open: Mounted | null = null;
afterEach(async () => {
  await open?.unmount();
  open = null;
});

const draw = async (
  projects: unknown,
  value = '',
  onPick: (folder: string) => void = () => undefined,
  recent: readonly string[] = [],
  routes: Readonly<Record<string, unknown>> = {},
  hooks: Readonly<Record<string, unknown>> = {},
  calls: Call[] = [],
) => {
  // A slot panel is handed the slot's props (`value`, `id`, `recent`, `onPick`), which PanelProps does not name.
  const Panel = createNewFerretProjectsPanel(scripted({ 'GET /v1/projects': projects, ...routes }, calls)) as (props: {
    readonly daemon: string;
    readonly value: string;
    readonly id: string;
    readonly recent: readonly string[];
    readonly onPick: (folder: string) => void;
  }) => ReactNode;
  open = await mount(
    <WithAppHooks provided={hooks}>
      <Panel daemon="d" id="fy-where" onPick={onPick} recent={recent} value={value} />
    </WithAppHooks>,
  );
  return open;
};

/** Draws the panel with an `onSettled` the page would hand it, over a registry read the test controls. */
const drawSettling = async (read: () => Promise<unknown>, told: string[]) => {
  const Panel = createNewFerretProjectsPanel(scripted({ 'GET /v1/projects': read }, [])) as (props: {
    readonly daemon: string;
    readonly value: string;
    readonly id: string;
    readonly recent: readonly string[];
    readonly onPick: (folder: string) => void;
    readonly onSettled: () => void;
  }) => ReactNode;
  open = await mount(
    <WithAppHooks provided={{}}>
      <Panel
        daemon="d"
        id="fy-where"
        onPick={() => undefined}
        onSettled={() => told.push('settled')}
        recent={[]}
        value=""
      />
    </WithAppHooks>,
  );
  return open;
};

const q = <T extends Element>(view: Mounted, selector: string): T | null => view.container.querySelector<T>(selector);
/** The quiet link under the picker that says the other way ("Use a folder" / "Use a project"); `data-…-switch` names the way now shown. */
const otherWay = (view: Mounted): HTMLButtonElement =>
  must(q<HTMLButtonElement>(view, '[data-new-ferret-where-switch]'), 'the link to the other way');
/** The dialogs and sheets are portalled to the body, so they are read from the document. */
const surface = (): Element | null => document.body.querySelector('[data-where-surface]');
const folderCalls = (calls: Call[]): Call[] => calls.filter(call => call.route === 'GET /v1/projects/:id/folder');
const rows = (view: Mounted): HTMLElement[] => [...view.container.querySelectorAll<HTMLElement>('[data-switch-row]')];
const rowPick = (row: HTMLElement): HTMLButtonElement =>
  must(row.querySelector<HTMLButtonElement>('button'), 'row pick');
const trigger = (view: Mounted): HTMLButtonElement =>
  must(q<HTMLButtonElement>(view, '[data-where-project-trigger]'), 'trigger');

describe('the New ferret Works in panel', () => {
  it('tells the page once its first read of the registry is over, and not while it is on its way', async () => {
    const told: string[] = [];
    let answer: (projects: unknown) => void = () => undefined;
    const view = await drawSettling(
      () =>
        new Promise(resolve => {
          answer = resolve;
        }),
      told,
    );
    expect(q(view, '[data-new-ferret-where-reading]')).not.toBeNull();
    expect(q(view, '[data-new-ferret-where-switch]'), 'no link to the other way before the first read').toBeNull();
    expect(told).toEqual([]);
    await interact(async () => answer([PROJECT]));
    await settleUntil(() => told.length > 0, 'the registry read', interact);
    expect(told).toEqual(['settled']);
  });

  it('also tells the page when that read failed, so a broken registry never holds the form back', async () => {
    const told: string[] = [];
    const view = await drawSettling(async () => Promise.reject(new Error('registry down')), told);
    await settleUntil(() => told.length > 0, 'the failed read', interact);
    expect(told).toEqual(['settled']);
    expect(q(view, '[data-new-ferret-where-reading]')).toBeNull();
  });

  it('opens on Project when projects exist, and its dropdown lists them and picks the one pressed', async () => {
    const picked: string[] = [];
    const view = await draw([PROJECT, SECOND], '', folder => picked.push(folder));
    await settleUntil(() => q(view, '[data-where-project-trigger]') !== null, 'the project dropdown', interact);
    expect(otherWay(view).dataset.newFerretWhereSwitch).toBe('project');
    expect(otherWay(view).textContent).toBe('Use a folder');
    expect(trigger(view).id).toBe('fy-where');
    expect(rows(view)).toHaveLength(0);

    await interact(() => trigger(view).dispatchEvent(clickEvent()));
    expect(rows(view).map(row => row.querySelector('button')?.textContent)).toEqual([
      'ferretry/work/ferretry',
      'websiteacme/website',
    ]);
    await interact(() => rowPick(rows(view)[1] as HTMLElement).dispatchEvent(clickEvent()));
    expect(picked).toEqual(['/work/website']);
    expect(rows(view)).toHaveLength(0);
  });

  it('does not offer an archived project, and opens on Folder when it was the only one', async () => {
    const archived = { ...SECOND, archivedAt: '2026-12-17T10:00:00.000Z' };
    const view = await draw([PROJECT, archived]);
    await settleUntil(() => q(view, '[data-where-project-trigger]') !== null, 'the project dropdown', interact);
    await interact(() => trigger(view).dispatchEvent(clickEvent()));
    expect(rows(view).map(row => row.querySelector('button')?.textContent)).toEqual(['ferretry/work/ferretry']);
    await open?.unmount();
    open = null;
    const only = await draw([archived]);
    await settleUntil(() => q(only, '[data-new-ferret-where-switch]') !== null, 'the link', interact);
    expect(otherWay(only).dataset.newFerretWhereSwitch).toBe('folder');
    expect(otherWay(only).textContent).toBe('Use a project');
  });

  it('searches the projects by name, folder or repository', async () => {
    const view = await draw([PROJECT, SECOND]);
    await settleUntil(() => q(view, '[data-where-project-trigger]') !== null, 'the project dropdown', interact);
    await interact(() => trigger(view).dispatchEvent(clickEvent()));
    const search = must(q<HTMLInputElement>(view, '[data-switch-search]'), 'search');
    const type = async (text: string): Promise<void> =>
      interact(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        set?.call(search, text);
        search.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type('acme');
    expect(rows(view)).toHaveLength(1);
    await type('zzz');
    expect(rows(view)).toHaveLength(0);
    expect(q(view, '[data-switch-empty]')?.textContent).toBe('No project matches “zzz”.');
  });

  it('shows the picked project on the trigger when the folder in the field is a project', async () => {
    const view = await draw([PROJECT, SECOND], '/work/website');
    await settleUntil(() => q(view, '[data-where-project-trigger]') !== null, 'the project dropdown', interact);
    expect(trigger(view).textContent).toContain('website');
  });

  it('draws the project as a picker like the others: set when a project is picked, empty before, and pressing it opens "Switch project"', async () => {
    const view = await draw([PROJECT, SECOND], '/work/website');
    await settleUntil(() => q(view, '[data-where-project-trigger]') !== null, 'the project chip', interact);
    expect(trigger(view).dataset.whereProjectChip).toBe('set');
    expect(trigger(view).textContent).toContain('acme/website');
    await interact(() => trigger(view).dispatchEvent(clickEvent()));
    expect(q(view, '[data-project-switch]')?.textContent).toContain('Switch project');
    await view.unmount();
    open = null;
    const empty = await draw([PROJECT, SECOND], '');
    await settleUntil(() => q(empty, '[data-where-project-trigger]') !== null, 'the empty chip', interact);
    expect(trigger(empty).dataset.whereProjectChip).toBe('empty');
    expect(trigger(empty).textContent).toContain('Choose a project');
  });

  it('opens on Folder with no projects, or when the folder in the field is not a project', async () => {
    const none = await draw([]);
    await settleUntil(() => q(none, '[data-new-ferret-where-folder]') !== null, 'the folder field', interact);
    expect(otherWay(none).textContent).toBe('Use a project');
    await none.unmount();
    open = null;
    const typed = await draw([PROJECT], '/elsewhere/app');
    await settleUntil(() => q(typed, '[data-new-ferret-where-folder]') !== null, 'the folder field', interact);
    expect(q<HTMLButtonElement>(typed, '#fy-where')?.textContent).toContain('/elsewhere/app');
  });

  it('reserves the room while the registry is unread', async () => {
    const view = await draw(new Promise(() => undefined));
    expect(q(view, '[data-new-ferret-where-reading]')).not.toBeNull();
    expect(q(view, '[data-where-project-trigger]')).toBeNull();
    expect(q(view, '[data-new-ferret-where-folder]')).toBeNull();
  });

  it('Folder: the picker opens a dialog with the recent folders (one-tap) and the finder, and a pick closes it and gives focus back', async () => {
    const picked: string[] = [];
    const view = await draw([PROJECT], '', folder => picked.push(folder), ['/work/a', '/work/b'], {
      'GET /v1/projects/folders': {
        path: '/work',
        parent: '/',
        entries: [{ name: 'x', path: '/work/x', kind: 'folder' }],
      },
    });
    await settleUntil(() => q(view, '[data-where-project-trigger]') !== null, 'the project picker', interact);
    await interact(() => otherWay(view).dispatchEvent(clickEvent()));
    const browse = must(q<HTMLButtonElement>(view, '[data-where-browse]'), 'the folder picker');
    expect(surface(), 'closed, the folder dialog draws nothing').toBeNull();
    browse.focus();
    await interact(() => browse.dispatchEvent(clickEvent()));
    expect(surface()?.getAttribute('data-where-surface')).toBe('dialog');
    // The window's body scrolls inside its own padding: the finder's foot is told how far lower to sit, and to keep 2px of each side clear.
    const host = surface() as HTMLElement;
    expect(host.style.getPropertyValue('--explorer-foot-room')).toBe('var(--pad-panel)');
    expect(host.style.getPropertyValue('--explorer-foot-bleed')).toBe('calc(var(--pad-panel) - 2px)');
    const chips = [...document.body.querySelectorAll<HTMLButtonElement>('[data-where-recent-folder]')];
    expect(chips.map(chip => chip.textContent)).toEqual(['a', 'b']);
    await interact(() => chips[1]?.dispatchEvent(clickEvent()));
    expect(picked).toEqual(['/work/b']);
    expect(surface(), 'a pick closes the dialog').toBeNull();
    expect(document.activeElement, 'focus goes back to the picker').toBe(browse);
  });

  it('uses the shared switch sheet: Pinned leads, a pin made here is the device’s pin, and picking opens nothing', async () => {
    const picked: string[] = [];
    const view = await draw([PROJECT, SECOND], '', folder => picked.push(folder));
    await settleUntil(() => q(view, '[data-where-project-trigger]') !== null, 'the project dropdown', interact);
    const openedBefore = JSON.stringify(deviceOpened.snapshot());
    await interact(() => trigger(view).dispatchEvent(clickEvent()));
    expect(q(view, '[data-project-switch]')).not.toBeNull();
    expect(q(view, '[data-switch-section="pinned"]')).toBeNull();
    const pin = must(q<HTMLButtonElement>(view, '[data-switch-row="website"] [data-switch-pin]'), 'the pin of website');
    try {
      await interact(() => pin.dispatchEvent(clickEvent()));
      expect(
        [...view.container.querySelectorAll('[data-switch-section="pinned"] [data-switch-row]')].map(row =>
          row.getAttribute('data-switch-row'),
        ),
      ).toEqual(['website']);
      expect(picked, 'a pin picks nothing').toEqual([]);
      await interact(() => rowPick(rows(view)[0] as HTMLElement).dispatchEvent(clickEvent()));
      expect(picked).toEqual(['/work/website']);
      expect(JSON.stringify(deviceOpened.snapshot()), 'starting a ferret is not opening a project').toBe(openedBefore);
    } finally {
      await interact(() => devicePins.toggle(pinKey('d', SECOND.id)));
    }
  });

  it('shows the device’s Recent section: a project opened on this device is listed under Recent, so the store wiring is tested', async () => {
    const view = await draw([PROJECT, SECOND], '');
    await settleUntil(() => q(view, '[data-where-project-trigger]') !== null, 'the project dropdown', interact);
    const key = pinKey('d', SECOND.id);
    // Other files in the same run open projects too; the store is one per process, so start from none.
    const before = { ...deviceOpened.snapshot() };
    try {
      await interact(async () => {
        for (const other of Object.keys(before)) deviceOpened.mark(other, 0);
        deviceOpened.mark(key, Date.now());
      });
      await interact(() => trigger(view).dispatchEvent(clickEvent()));
      expect(
        [...view.container.querySelectorAll('[data-switch-section="recent"] [data-switch-row]')].map(row =>
          row.getAttribute('data-switch-row'),
        ),
      ).toEqual(['website']);
      // The other project was never opened: it stays under All.
      expect(q(view, '[data-switch-section="all"] [data-switch-row="ferretry"]')).not.toBeNull();
    } finally {
      await interact(async () => {
        deviceOpened.mark(key, 0);
        for (const [other, at] of Object.entries(before)) deviceOpened.mark(other, at);
      });
    }
  });

  describe('Link GitHub, under the chosen project, opening in a dialog so the form does not move', () => {
    const connectProvider = {
      panel: ({ connected, onConnected }: ProjectsConnectAccountProps) => (
        <button data-fake-connect="" onClick={() => onConnected('acct-9')} type="button">
          {connected === 0 ? 'Connect a GitHub account' : 'Connect another'}
        </button>
      ),
    };
    const link = (view: Mounted) => q<HTMLButtonElement>(view, '[data-where-link-github]');

    it('offers nothing to link before a project is chosen, and opens the account editor in place for the chosen one without picking anything', async () => {
      const picked: string[] = [];
      const none = await draw([PROJECT], '', folder => picked.push(folder), [], { 'GET /v1/git-accounts': [] });
      await settleUntil(() => q(none, '[data-where-project-trigger]') !== null, 'the project chip', interact);
      expect(link(none)).toBeNull();
      await none.unmount();
      open = null;

      const view = await draw([PROJECT], PROJECT.path, folder => picked.push(folder), [], {
        'GET /v1/git-accounts': [{ id: 'acct-1', login: 'octo', provider: 'github', status: 'connected' }],
      });
      await settleUntil(() => link(view) !== null, 'Link GitHub', interact);
      expect(link(view)?.textContent).toBe('Link GitHub');
      expect(document.body.querySelector('[data-where-link-panel]')).toBeNull();
      const opener = must(link(view), 'Link GitHub');
      opener.focus();
      await interact(() => opener.dispatchEvent(clickEvent()));
      expect(document.body.querySelector('[data-where-surface="dialog"] [data-where-link-panel]')).not.toBeNull();
      expect(view.container.querySelector('[data-where-link-panel]'), 'not drawn inside the form').toBeNull();
      expect(picked).toEqual([]);
      await interact(() =>
        must(
          document.body.querySelector<HTMLButtonElement>('button[aria-label^="Close: GitHub accounts"]'),
          'the close button',
        ).dispatchEvent(clickEvent()),
      );
      expect(document.body.querySelector('[data-where-link-panel]')).toBeNull();
      expect(document.activeElement, 'focus goes back to the link').toBe(opener);
    });

    it('links an account from the draft: Git accounts’ own connect card, and a connected account is linked at once', async () => {
      const calls: Call[] = [];
      const view = await draw(
        [PROJECT],
        PROJECT.path,
        () => undefined,
        [],
        {
          'GET /v1/git-accounts': [],
          'PUT /v1/projects/:id/accounts': (call: Call) => ({
            ...PROJECT,
            accounts: (call.body as { accounts: string[] }).accounts,
          }),
        },
        { [PROJECTS_CONNECT_ACCOUNT_HOOK]: connectProvider },
        calls,
      );
      await settleUntil(() => link(view) !== null, 'Link GitHub', interact);
      await interact(() => must(link(view), 'Link GitHub').dispatchEvent(clickEvent()));
      const connect = (): HTMLButtonElement | null =>
        document.body.querySelector<HTMLButtonElement>('[data-fake-connect]');
      await settleUntil(() => connect() !== null, 'the connect card', interact);
      expect(connect()?.textContent).toBe('Connect a GitHub account');
      await interact(() => must(connect(), 'connect').dispatchEvent(clickEvent()));
      await settleUntil(() => calls.some(call => call.route === 'PUT /v1/projects/:id/accounts'), 'the link', interact);
      const put = calls.find(call => call.route === 'PUT /v1/projects/:id/accounts');
      expect(put?.params).toEqual({ id: PROJECT.id });
      expect(put?.body).toMatchObject({ accounts: ['acct-9'] });
    });

    it('says so when Git accounts is off and no account is connected, and names an already linked project’s button differently', async () => {
      const view = await draw([PROJECT], PROJECT.path, () => undefined, [], { 'GET /v1/git-accounts': [] });
      await settleUntil(() => link(view) !== null, 'Link GitHub', interact);
      await interact(() => must(link(view), 'Link GitHub').dispatchEvent(clickEvent()));
      await settleUntil(
        () => document.body.querySelector('[data-connect-account="unavailable"]') !== null,
        'the unavailable line',
        interact,
      );
      await view.unmount();
      open = null;

      const linked = await draw([{ ...PROJECT, accounts: ['acct-1'] }], PROJECT.path, () => undefined, [], {
        'GET /v1/git-accounts': [{ id: 'acct-1', login: 'octo', provider: 'github', status: 'connected' }],
      });
      await settleUntil(() => link(linked) !== null, 'GitHub accounts', interact);
      expect(link(linked)?.textContent).toBe('GitHub accounts');
    });
  });

  it('says so when there are no projects to choose, under Use a project', async () => {
    const view = await draw([]);
    await settleUntil(() => q(view, '[data-new-ferret-where-folder]') !== null, 'the folder field', interact);
    await interact(() => otherWay(view).dispatchEvent(clickEvent()));
    await interact(() => trigger(view).dispatchEvent(clickEvent()));
    expect(q(view, '[data-switch-empty]')?.textContent).toContain('No projects to switch to yet');
  });
});

describe('the Works in field is filled with the likely project', () => {
  const present = { 'GET /v1/projects/:id/folder': { present: true } };
  const alertsIn = (view: Mounted): number => view.container.querySelectorAll('[role="alert"]').length;
  const settle = async (view: Mounted): Promise<void> =>
    settleUntil(() => q(view, '[data-where-project-trigger]') !== null, 'the project picker', interact);

  it('fills it with the project a ferret last worked in, asking once whether its folder is there', async () => {
    const picked: string[] = [];
    const calls: Call[] = [];
    const view = await draw(
      [PROJECT, SECOND],
      '',
      folder => picked.push(folder),
      [SECOND.path, PROJECT.path],
      present,
      {},
      calls,
    );
    await settle(view);
    await settleUntil(() => picked.length > 0, 'the fill', interact);
    expect(picked).toEqual([SECOND.path]);
    expect(folderCalls(calls).map(call => call.params)).toEqual([{ id: SECOND.id }]);
  });

  it('fills it with the only project when no ferret has worked in one', async () => {
    const picked: string[] = [];
    const view = await draw([PROJECT], '', folder => picked.push(folder), ['/elsewhere/app'], present);
    await settle(view);
    await settleUntil(() => picked.length > 0, 'the fill', interact);
    expect(picked).toEqual([PROJECT.path]);
  });

  it('never guesses for a plain folder, or among several projects with no history', async () => {
    const calls: Call[] = [];
    const picked: string[] = [];
    const several = await draw(
      [PROJECT, SECOND],
      '',
      folder => picked.push(folder),
      ['/elsewhere/app'],
      present,
      {},
      calls,
    );
    await settle(several);
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    expect(picked).toEqual([]);
    expect(folderCalls(calls), 'nothing is even asked').toEqual([]);
    await several.unmount();
    open = null;
    // No projects at all: the Folder way, where a guess is never worth making.
    const none = await draw([], '', folder => picked.push(folder), ['/elsewhere/app'], present, {}, calls);
    await settleUntil(() => q(none, '[data-new-ferret-where-folder]') !== null, 'the folder field', interact);
    expect(picked).toEqual([]);
    expect(folderCalls(calls)).toEqual([]);
  });

  it('leaves a field that already holds a folder alone (?folder= or a picked conversation)', async () => {
    const calls: Call[] = [];
    const picked: string[] = [];
    const view = await draw([PROJECT], '/work/elsewhere', folder => picked.push(folder), [], present, {}, calls);
    await settleUntil(() => q(view, '[data-new-ferret-where-folder]') !== null, 'the folder field', interact);
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    expect(picked).toEqual([]);
    expect(folderCalls(calls)).toEqual([]);
  });

  it('drops the answer when the person touched the field while it was on its way', async () => {
    const picked: string[] = [];
    let answer: (status: unknown) => void = () => undefined;
    const view = await draw([PROJECT], '', folder => picked.push(folder), [], {
      'GET /v1/projects/:id/folder': () => new Promise(resolve => (answer = resolve)),
    });
    await settle(view);
    await interact(() => otherWay(view).dispatchEvent(clickEvent()));
    await interact(async () => answer({ present: true }));
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    expect(picked, 'the late answer filled nothing').toEqual([]);
  });

  it('counts recent folders that arrive after the first draw', async () => {
    const picked: string[] = [];
    // One panel (one client, one registry store), drawn first with no recent folders and then with one.
    const Panel = createNewFerretProjectsPanel(
      scripted({ 'GET /v1/projects': [PROJECT, SECOND], ...present }),
    ) as (props: {
      readonly daemon: string;
      readonly value: string;
      readonly id: string;
      readonly recent: readonly string[];
      readonly onPick: (folder: string) => void;
    }) => ReactNode;
    const element = (recent: readonly string[]) => (
      <WithAppHooks provided={{}}>
        <Panel daemon="d" id="fy-where" onPick={folder => picked.push(folder)} recent={recent} value="" />
      </WithAppHooks>
    );
    open = await mount(element([]));
    await settle(open);
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    expect(picked).toEqual([]);
    await open.render(element([SECOND.path]));
    await settleUntil(() => picked.length > 0, 'the fill after the recent folders arrived', interact);
    expect(picked).toEqual([SECOND.path]);
  });

  it('leaves the field empty and says nothing when the folder is gone, the read is refused, or it fails', async () => {
    const cases: readonly (readonly [string, unknown])[] = [
      ['the folder is gone', { present: false }],
      ['the daemon refuses', refusal(403, 'not allowed')],
      ['the read fails', new Error('daemon unreachable')],
    ];
    for (const [why, answer] of cases) {
      const picked: string[] = [];
      const calls: Call[] = [];
      const view = await draw(
        [PROJECT],
        '',
        folder => picked.push(folder),
        [],
        { 'GET /v1/projects/:id/folder': answer },
        {},
        calls,
      );
      await settle(view);
      await settleUntil(() => folderCalls(calls).length > 0, 'the folder read', interact);
      await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
      expect(picked, why).toEqual([]);
      expect(alertsIn(view), why).toBe(0);
      expect(trigger(view).textContent, why).toContain('Choose a project');
      await view.unmount();
      open = null;
    }
  });

  it('leaves it empty when the project a ferret last worked in is gone from the registry or archived', async () => {
    const archived = { ...SECOND, archivedAt: '2026-12-17T10:00:00.000Z' };
    const picked: string[] = [];
    const calls: Call[] = [];
    const view = await draw(
      [PROJECT, archived, { ...PROJECT, id: '44444444-4444-4444-8444-444444444444', name: 'x', path: '/work/x' }],
      '',
      folder => picked.push(folder),
      [archived.path, '/work/deleted'],
      present,
      {},
      calls,
    );
    await settle(view);
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    expect(picked, 'two projects are live and none was last worked in').toEqual([]);
    expect(folderCalls(calls)).toEqual([]);
  });
});

describe('startFerretHref', () => {
  it('opens New ferret on this daemon with the folder encoded', () => {
    expect(startFerretHref('workstation', '/work/my project&x')).toBe(
      '/d/workstation/new?folder=%2Fwork%2Fmy%20project%26x',
    );
  });
});

describe('projectLine', () => {
  it('names the repository, else the folder', () => {
    expect(projectLine(PROJECT)).toBe('/work/ferretry');
    expect(projectLine(SECOND)).toBe('acme/website');
    const two = { ...SECOND, repos: [...(SECOND.repos ?? []), { path: 'api', remote: 'https://github.com/acme/api' }] };
    expect(projectLine(two)).toBe('acme/website + 1 more');
  });

  it('shortens a long folder to its last two names, so like-named projects still differ', () => {
    const at = (path: string) => ({ ...PROJECT, path });
    expect(projectLine(at('/tmp/claude-1000/runA/site'))).toBe('…/runA/site');
    expect(projectLine(at('/tmp/claude-1000/runB/site'))).toBe('…/runB/site');
    expect(projectLine(at('/work/ferretry'))).toBe('/work/ferretry');
  });

  it('names another host with its host, and shows a remote that is not a URL as written', () => {
    const on = (remote: string) => ({ ...SECOND, repos: [{ path: '.', remote }] });
    expect(projectLine(on('https://git.example.com/team/app.git'))).toBe('git.example.com/team/app');
    expect(projectLine(on('git@github.com:acme/site.git'))).toBe('git@github.com:acme/site.git');
  });
});

describe('the panel in a slot it was not built for', () => {
  it('draws nothing for props that are not the New ferret project slot’s', async () => {
    const Panel = createNewFerretProjectsPanel(scripted({ 'GET /v1/projects': [PROJECT] })) as (
      props: object,
    ) => ReactNode;
    open = await mount(<Panel />);
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    expect(open.container.querySelector('[data-new-ferret-projects]')).toBeNull();
  });
});

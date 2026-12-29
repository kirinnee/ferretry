import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, pressKey, settleUntil } from '@ferretry/app/testing';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { foldCrumbs } from '../../../app/features/folder-explorer/folder-bar.tsx';
import { FolderPicker } from '../../../app/features/folder-explorer/folder-picker.tsx';
import { WhereFolder } from '../../../app/views/new-ferret-where-folder.tsx';
import { explorerViewPreference } from '../../../app/features/folder-explorer/explorer-view-preference.ts';
import { BROAD_ROOT_WARNING } from '../../../app/lib/registration-model.ts';
import { type Call, clickEvent, refusal, scripted, typeInto } from './support/client.ts';

const LIST = 'GET /v1/projects/folders';
const MAKE = 'POST /v1/projects/folders';
const at = '2026-08-01T10:00:00.000Z';

const entry = (name: string, kind: 'folder' | 'file' = 'folder', isRepo = false) => ({
  name,
  kind,
  isRepo,
  hidden: name.startsWith('.'),
  modifiedAt: at,
});

/** A fake home: ~ holds work (with a repo) and notes.md; ~/work holds ferretry (a repo) and scratch. */
const TREE: Record<string, readonly ReturnType<typeof entry>[]> = {
  '/home/k': [entry('work'), entry('notes.md', 'file'), entry('.env', 'file'), entry('.config')],
  '/home/k/work': [entry('ferretry', 'folder', true), entry('scratch')],
  '/home/k/work/scratch': [],
};
const CRUMBS: Record<string, readonly { name: string; path: string }[]> = {
  '/home/k': [{ name: '~', path: '/home/k' }],
  '/home/k/work': [
    { name: '~', path: '/home/k' },
    { name: 'work', path: '/home/k/work' },
  ],
  '/home/k/work/scratch': [
    { name: '~', path: '/home/k' },
    { name: 'work', path: '/home/k/work' },
    { name: 'scratch', path: '/home/k/work/scratch' },
  ],
};

const listingFor = (call: Call) => {
  const path = call.query?.path ?? '/home/k';
  const hidden = call.query?.hidden === '1';
  return {
    path,
    crumbs: CRUMBS[path] ?? CRUMBS['/home/k'],
    entries: (TREE[path] ?? []).filter(each => hidden || !each.hidden),
    truncated: false,
  };
};

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  });
};
const settled = (mounted: Mounted, ready: (container: HTMLElement) => boolean, what: string) =>
  settleUntil(() => ready(mounted.container), what, interact);
const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const names = (mounted: Mounted): string[] =>
  [...mounted.container.querySelectorAll('[data-explorer-entry]')].map(
    node => node.getAttribute('data-explorer-entry') ?? '',
  );
const crumbs = (mounted: Mounted): string[] =>
  [...mounted.container.querySelectorAll('[data-explorer-crumb]')].map(
    node => node.getAttribute('data-explorer-crumb') ?? '',
  );
const button = (mounted: Mounted, text: string): Element =>
  must(
    [...mounted.container.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === text),
    `the "${text}" button`,
  );
const listbox = (mounted: Mounted): Element => must(mounted.container.querySelector('[role="listbox"]'), 'the listbox');
const key = (element: Element, name: string) => interact(() => pressKey(element, name));

const open = async (
  calls: Call[] = [],
  extra: Record<string, unknown> = {},
  onChoose: (path: string) => void = () => {},
) => {
  const client = scripted({ [LIST]: listingFor, ...extra }, calls);
  const mounted = await mount(<FolderPicker client={client} onChoose={onChoose} />);
  await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
  return mounted;
};

describe('FolderExplorer', () => {
  it('opens at the home folder with folders only (no files), and a git badge on a repository', async () => {
    explorerViewPreference.write('auto');
    const mounted = await open();
    expect(names(mounted)).toEqual(['work']);
    expect(crumbs(mounted)).toEqual(['/home/k']);
    expect(mounted.container.querySelector('[data-explorer-kind="file"]')).toBeNull();
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-entry="ferretry"]') !== null, 'work opened');
    expect(crumbs(mounted)).toEqual(['/home/k', '/home/k/work']);
    expect(
      must(mounted.container.querySelector('[data-explorer-entry="ferretry"] [data-explorer-git-badge]'), 'the badge')
        .textContent,
    ).toBe('git');
    expect(mounted.container.querySelector('[data-explorer-entry="scratch"] [data-explorer-git-badge]')).toBeNull();
    await mounted.unmount();
  });

  it('a crumb goes back up', async () => {
    const mounted = await open();
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-entry="scratch"]') !== null, 'work');
    await press(must(mounted.container.querySelector('[data-explorer-crumb="/home/k"]'), 'the home crumb'));
    await settled(mounted, c => c.querySelector('[data-explorer-fence]') !== null, 'home again');
    await mounted.unmount();
  });

  it('shows cards or a list, and remembers the choice on this device', async () => {
    explorerViewPreference.write('auto');
    const mounted = await open();
    // A desktop-sized happy-dom window is not a phone: cards.
    expect(listbox(mounted).getAttribute('data-explorer-view')).toBe('card');
    // ONE button that shows the other view.
    const list = must(mounted.container.querySelector('[data-explorer-view-choice="list"]'), 'the list button');
    expect(list.getAttribute('aria-label')).toBe('Show as list');
    await press(list);
    expect(
      must(mounted.container.querySelector('[data-explorer-view-choice]'), 'the view button').getAttribute(
        'aria-label',
      ),
    ).toBe('Show as a grid');
    expect(listbox(mounted).getAttribute('data-explorer-view')).toBe('list');
    expect(explorerViewPreference.read()).toBe('list');
    await mounted.unmount();
    // A new mount reads it back.
    const again = await open();
    expect(listbox(again).getAttribute('data-explorer-view')).toBe('list');
    await again.unmount();
    explorerViewPreference.write('auto');
  });

  it('moves one highlight with the arrows, opens it with Enter and goes up with Backspace', async () => {
    const mounted = await open();
    const box = listbox(mounted);
    await key(box, 'ArrowDown');
    expect(box.getAttribute('aria-activedescendant')).toBe(
      must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work').id,
    );
    expect(mounted.container.querySelectorAll('[data-explorer-highlighted="true"]').length).toBe(1);
    await key(box, 'Enter');
    await settled(mounted, c => c.querySelector('[data-explorer-entry="scratch"]') !== null, 'work opened');
    // The highlight belongs to the folder it was made in.
    expect(mounted.container.querySelectorAll('[data-explorer-highlighted="true"]').length).toBe(0);
    await key(listbox(mounted), 'Backspace');
    await settled(mounted, c => c.querySelector('[data-explorer-fence]') !== null, 'back at home');
    // Backspace at the top stays at the top.
    await key(listbox(mounted), 'Backspace');
    await settle();
    expect(crumbs(mounted)).toEqual(['/home/k']);
    await mounted.unmount();
  });

  it('asks for hidden folders only when told to', async () => {
    const calls: Call[] = [];
    const mounted = await open(calls);
    expect(names(mounted)).not.toContain('.config');
    await press(must(mounted.container.querySelector('[data-explorer-hidden-toggle]'), 'the hidden toggle'));
    await settled(mounted, c => c.querySelector('[data-explorer-entry=".config"]') !== null, 'hidden shown');
    expect(calls.at(-1)?.query).toEqual({ hidden: '1' });
    await mounted.unmount();
  });

  it('chooses the folder that is open', async () => {
    const chosen: string[] = [];
    const mounted = await open([], {}, path => chosen.push(path));
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-entry="scratch"]') !== null, 'work');
    await press(button(mounted, 'Use this folder'));
    expect(chosen).toEqual(['/home/k/work']);
    // The foot is that one button alone, named with the folder for a screen reader; the bar says the path.
    expect(button(mounted, 'Use this folder').getAttribute('aria-label')).toBe('Use this folder, work');
    expect(mounted.container.querySelector('[data-explorer-path]')).toBeNull();
    await mounted.unmount();
  });

  it('makes a folder in a small window, checks the name as you type, opens the new folder, and says a refusal as worded', async () => {
    const calls: Call[] = [];
    const mounted = await open(calls, {
      [MAKE]: (call: Call) => {
        const body = call.body as { parent: string; name: string };
        if (body.name === 'taken') return refusal(422, 'a folder named taken already exists');
        TREE[`${body.parent}/${body.name}`] = [];
        CRUMBS[`${body.parent}/${body.name}`] = [
          ...(CRUMBS[body.parent] ?? []),
          { name: body.name, path: `${body.parent}/${body.name}` },
        ];
        return { path: `${body.parent}/${body.name}` };
      },
    });
    // No field in the page: the window is the app's dialog, drawn in the body.
    expect(mounted.container.querySelector('[data-explorer-new-folder]')).toBeNull();
    await press(button(mounted, 'New folder'));
    const dialog = must(document.querySelector('[role="dialog"]'), 'the New folder window');
    expect(dialog.textContent).toContain('New folder');
    expect(dialog.textContent).toContain('in ~');
    const field = must(dialog.querySelector<HTMLInputElement>('[data-explorer-new-folder] input'), 'the name field');
    const inDialog = (text: string): Element =>
      must(
        [...dialog.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === text),
        `the "${text}" button`,
      );
    await interact(() => typeInto(field, '.nope'));
    expect(must(dialog.querySelector('[data-explorer-new-folder-problem]'), 'the problem').textContent).toContain(
      'dot',
    );
    expect(calls.some(call => call.route === MAKE)).toBe(false);

    await interact(() => typeInto(field, 'taken'));
    await press(inDialog('Create'));
    await settleUntil(
      () =>
        dialog.querySelector('[data-explorer-new-folder-problem]')?.textContent ===
        'a folder named taken already exists',
      'the refusal',
      interact,
    );
    // The window stays and the name stays, so nothing is retyped.
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
    expect(field.value).toBe('taken');

    await interact(() => typeInto(field, 'fresh'));
    await press(inDialog('Create'));
    await settled(mounted, () => crumbs(mounted).at(-1) === '/home/k/fresh', 'the new folder open');
    expect(calls.filter(call => call.route === MAKE).at(-1)?.body).toEqual({ parent: '/home/k', name: 'fresh' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await mounted.unmount();
  });

  it('closes the New folder window with Cancel, and nothing is made', async () => {
    const calls: Call[] = [];
    const mounted = await open(calls);
    await press(button(mounted, 'New folder'));
    const dialog = must(document.querySelector('[role="dialog"]'), 'the window');
    await press(
      must(
        [...dialog.querySelectorAll('button')].find(n => n.textContent === 'Cancel'),
        'Cancel',
      ),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(calls.some(call => call.route === MAKE)).toBe(false);
    await mounted.unmount();
  });

  it('keeps the folder on screen when the next read fails, and says so', async () => {
    let fail = false;
    const client = scripted({
      [LIST]: (call: Call) => (fail ? refusal(403, 'that folder is private') : listingFor(call)),
    });
    const mounted = await mount(<FolderPicker client={client} onChoose={() => {}} />);
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'ready');
    fail = true;
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(
      mounted,
      c => (c.querySelector('[role="alert"]')?.textContent ?? '').includes('that folder is private'),
      'the failure',
    );
    expect(names(mounted)).toEqual(['work']);
    await mounted.unmount();
  });

  it('states a failed first read instead of drawing nothing', async () => {
    const client = scripted({ [LIST]: refusal(403, 'folders are off on this daemon') });
    const mounted = await mount(<FolderPicker client={client} onChoose={() => {}} />);
    await settled(mounted, c => c.querySelector('[data-explorer-state="failed"]') !== null, 'the failure');
    expect(mounted.container.textContent).toContain('folders are off on this daemon');
    await mounted.unmount();
  });

  it('says an empty folder is empty, and a cut-off listing is cut off', async () => {
    const client = scripted({
      [LIST]: (call: Call) =>
        call.query?.path === '/home/k/work/scratch'
          ? { ...listingFor(call), entries: [] }
          : { ...listingFor(call), truncated: true },
    });
    const mounted = await mount(<FolderPicker client={client} startAt="/home/k" onChoose={() => {}} />);
    await settled(mounted, c => c.querySelector('[data-explorer-truncated]') !== null, 'the cut-off sentence');
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-entry="scratch"]') !== null, 'work');
    await press(must(mounted.container.querySelector('[data-explorer-entry="scratch"]'), 'scratch'));
    await settled(mounted, c => c.querySelector('[data-explorer-empty]') !== null, 'empty');
    await mounted.unmount();
  });

  it('at the top of the computer ("/") says so, and does not talk of "Outside /"', async () => {
    explorerViewPreference.write('auto');
    const client = scripted(
      {
        [LIST]: () => ({
          path: '/',
          crumbs: [{ name: '/', path: '/' }],
          entries: [entry('home'), entry('srv')],
          truncated: false,
        }),
      },
      [],
    );
    const mounted = await mount(<FolderPicker client={client} onChoose={() => {}} />);
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the top');
    expect(must(mounted.container.querySelector('[data-explorer-fence]'), 'the line').textContent).toBe(
      'This is the top of this computer: no folder is above it.',
    );
    await mounted.unmount();
  });

  it('says it cannot go above the home folder instead of drawing a dead Up, and goes up and down below it', async () => {
    explorerViewPreference.write('auto');
    const mounted = await open();
    expect(mounted.container.querySelector('[data-explorer-up]')).toBeNull();
    expect(must(mounted.container.querySelector('[data-explorer-fence]'), 'the fence line').textContent).toBe(
      'Outside /home/k a device needs the right to change files here.',
    );

    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-entry="scratch"]') !== null, 'work');
    // Below the home the fence line is gone and Up goes to the parent.
    expect(mounted.container.querySelector('[data-explorer-fence]')).toBeNull();
    const up = must(mounted.container.querySelector('[data-explorer-up]'), 'the Up button');
    expect(up.getAttribute('data-explorer-up')).toBe('/home/k');
    await press(up);
    await settled(mounted, c => c.querySelector('[data-explorer-fence]') !== null, 'the home');
    expect(names(mounted)).toEqual(['work']);
    await mounted.unmount();
  });

  it('shows dotfolders only with the Show hidden folders switch on, and reads again when it flips', async () => {
    explorerViewPreference.write('auto');
    const calls: Call[] = [];
    const mounted = await open(calls);
    const toggle = must(mounted.container.querySelector('[data-explorer-hidden-toggle]'), 'the hidden folders button');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(names(mounted)).not.toContain('.config');
    await press(toggle);
    await settled(mounted, c => c.querySelector('[data-explorer-entry=".config"]') !== null, 'the dotfolder');
    // The daemon lists hidden FILES too with the switch on; the picker is folders only.
    expect(names(mounted)).toEqual(['work', '.config']);
    expect(calls.some(call => call.query?.hidden === '1')).toBe(true);
    await mounted.unmount();
  });

  it('reports the open folder to a caller that owns the choosing button', async () => {
    const opened: string[] = [];
    const client = scripted({ [LIST]: listingFor });
    const mounted = await mount(<FolderPicker client={client} onOpened={path => opened.push(path)} />);
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    expect(opened.at(-1)).toBe('/home/k');
    expect(mounted.container.querySelector('[data-explorer-path]')).toBeNull();
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, () => opened.at(-1) === '/home/k/work', 'the next folder');
    await mounted.unmount();
  });
});

describe('FolderExplorer bar', () => {
  const pathInput = (mounted: Mounted): HTMLInputElement =>
    must(mounted.container.querySelector<HTMLInputElement>('[data-explorer-bar] input'), 'the path field');
  const pencil = (mounted: Mounted): Element =>
    must(mounted.container.querySelector('[data-explorer-bar-switch]'), 'the pencil');
  const type = (mounted: Mounted, value: string) => interact(() => typeInto(pathInput(mounted), value));
  const toText = async (mounted: Mounted) => {
    await press(pencil(mounted));
  };
  const sentence = 'that folder is not there, or cannot be read';
  const refusing = {
    [LIST]: (call: Call) => {
      if (call.query?.path === '/etc') throw refusal(403, sentence, 'folder_refused');
      return listingFor(call);
    },
  };

  it('is one bar at rest: crumbs and no field, no Go button', async () => {
    const mounted = await open();
    expect(mounted.container.querySelectorAll('[data-explorer-bar]').length).toBe(1);
    expect(mounted.container.querySelector('[data-explorer-bar] input')).toBeNull();
    expect([...mounted.container.querySelectorAll('button')].some(node => node.textContent === 'Go')).toBe(false);
    await mounted.unmount();
  });

  it('the pencil makes the same bar a field holding the whole path as ~, all of it selected', async () => {
    const mounted = await open();
    const bar = must(mounted.container.querySelector('[data-explorer-bar-mode]'), 'the bar');
    expect(bar.getAttribute('data-explorer-bar-mode')).toBe('crumbs');
    expect(pencil(mounted).getAttribute('aria-label')).toBe('Type a path');
    await toText(mounted);
    expect(bar.getAttribute('data-explorer-bar-mode')).toBe('text');
    expect(pathInput(mounted).value).toBe('~');
    // The pencil became a tick.
    expect(pencil(mounted).getAttribute('aria-label')).toBe('Go to this path');
    await mounted.unmount();
  });

  it('types a path through to the daemon (Enter) and follows the listing back to crumbs', async () => {
    const calls: Call[] = [];
    // Like the daemon, expand `~` to the home folder.
    const mounted = await open(calls, {
      [LIST]: (call: Call) =>
        call.query?.path === undefined
          ? listingFor(call)
          : listingFor({ ...call, query: { ...call.query, path: call.query.path.replace(/^~/, '/home/k') } }),
    });
    await toText(mounted);
    await type(mounted, '~/work');
    await key(pathInput(mounted), 'Enter');
    await settled(mounted, c => c.querySelector('[data-explorer-entry="scratch"]') !== null, 'work opened');
    expect(calls.some(call => call.query?.path === '~/work')).toBe(true);
    expect(crumbs(mounted)).toEqual(['/home/k', '/home/k/work']);
    expect(mounted.container.querySelector('[data-explorer-bar] input')).toBeNull();
    await mounted.unmount();
  });

  it('the tick sends the typed path too, and a press on it is not swallowed by leaving the field', async () => {
    const calls: Call[] = [];
    const mounted = await open(calls);
    await toText(mounted);
    await type(mounted, '/home/k/work');
    await press(pencil(mounted));
    await settled(mounted, c => c.querySelector('[data-explorer-entry="scratch"]') !== null, 'work opened');
    expect(calls.at(-1)?.query?.path).toBe('/home/k/work');
    await mounted.unmount();
  });

  it('leaving the field with UNCHANGED words goes back to the crumbs with the old path', async () => {
    const mounted = await open();
    await toText(mounted);
    await interact(() => pathInput(mounted).blur());
    expect(mounted.container.querySelector('[data-explorer-bar] input')).toBeNull();
    expect(crumbs(mounted)).toEqual(['/home/k']);
    await toText(mounted);
    expect(pathInput(mounted).value).toBe('~');
    await mounted.unmount();
  });

  it("states the daemon's refusal under the bar, keeps the old listing and the typed text, also when the field is left; Escape goes back", async () => {
    const mounted = await open([], refusing);
    await toText(mounted);
    await type(mounted, '/etc');
    await key(pathInput(mounted), 'Enter');
    await settled(mounted, c => c.querySelector('[data-explorer-path-error]') !== null, 'the refusal');
    expect(mounted.container.querySelector('[data-explorer-path-error]')?.textContent).toBe(
      'That folder is not there, or cannot be read',
    );
    expect(names(mounted)).toEqual(['work']);
    expect(crumbs(mounted)).toEqual([]);
    expect(pathInput(mounted).value).toBe('/etc');
    // Leaving the field does not throw the refused words away.
    await interact(() => pathInput(mounted).blur());
    expect(pathInput(mounted).value).toBe('/etc');
    await key(pathInput(mounted), 'Escape');
    await settled(mounted, c => c.querySelector('[data-explorer-path-error]') === null, 'the refusal cleared');
    expect(mounted.container.querySelector('[data-explorer-bar] input')).toBeNull();
    expect(crumbs(mounted)).toEqual(['/home/k']);
    await mounted.unmount();
  });

  it('leaving the WINDOW (the field stays the active element) keeps the typed words', async () => {
    const mounted = await open();
    await toText(mounted);
    await type(mounted, '/home/k/work');
    await interact(() => pathInput(mounted).dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(pathInput(mounted).value).toBe('/home/k/work');
    await mounted.unmount();
  });

  it('the last crumb is where you stand: plain text, no button', async () => {
    const mounted = await open();
    const here = must(mounted.container.querySelector('[data-explorer-crumb]'), 'the last crumb');
    expect(here.tagName).toBe('SPAN');
    expect(here.getAttribute('aria-current')).toBe('page');
    await mounted.unmount();
  });

  it('Ctrl+L does nothing while the New folder window lies over the explorer', async () => {
    const mounted = await open();
    await press(button(mounted, 'New folder'));
    await interact(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(mounted.container.querySelector('[data-explorer-bar] input')).toBeNull();
    await mounted.unmount();
  });

  it('Enter in New folder never presses a form around the explorer', async () => {
    let outer = 0;
    const client = scripted({ [LIST]: listingFor, [MAKE]: () => ({ path: '/home/k/fresh2' }) });
    const mounted = await mount(
      <form
        onSubmit={event => {
          event.preventDefault();
          outer += 1;
        }}
      >
        <FolderPicker client={client} />
      </form>,
    );
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(button(mounted, 'New folder'));
    const form = must(document.querySelector('[data-explorer-new-folder]'), 'the window form');
    await interact(() => typeInto(must(form.querySelector<HTMLInputElement>('input'), 'the field'), 'fresh2'));
    await interact(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(outer).toBe(0);
    await mounted.unmount();
  });

  it('says the whole path as a title on the free part of the bar and on every crumb', async () => {
    const mounted = await open();
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-entry="scratch"]') !== null, 'work');
    expect(
      must(mounted.container.querySelector('nav[aria-label="Folder path"]'), 'the bar').getAttribute('title'),
    ).toBe('~/work');
    const titles = [...mounted.container.querySelectorAll('[data-explorer-crumb]')].map(node =>
      node.getAttribute('title'),
    );
    expect(titles).toEqual(['~', '~/work']);
    await mounted.unmount();
  });

  it('compact: only the last folder stands and everything above it is in the menu', () => {
    const crumbsOf = (names: readonly string[]) =>
      names.map((name, index) => ({ name, path: `/${names.slice(0, index + 1).join('/')}` }));
    const squeezed = foldCrumbs(crumbsOf(['~', 'work', 'final-reports']), true);
    expect(squeezed.folded.map(c => c.name)).toEqual(['~', 'work']);
    expect(squeezed.tail.map(c => c.name)).toEqual(['final-reports']);
    expect(foldCrumbs(crumbsOf(['~']), true).tail.length).toBe(1);
  });

  it('says the folded front as folders above', () => {
    const crumbsOf = (names: readonly string[]) =>
      names.map((name, index) => ({ name, path: `/${names.slice(0, index + 1).join('/')}` }));
    expect(foldCrumbs(crumbsOf(['~', 'a', 'b', 'c', 'd'])).folded.length).toBe(3);
  });

  const expanding = {
    [LIST]: (call: Call) =>
      call.query?.path === undefined
        ? listingFor(call)
        : listingFor({ ...call, query: { ...call.query, path: call.query.path.replace(/^~/, '/home/k') } }),
  };

  it('changed words stay when the field is left, and nothing opens by itself', async () => {
    const calls: Call[] = [];
    const mounted = await open(calls, expanding);
    const before = calls.length;
    await toText(mounted);
    await type(mounted, '~/work');
    await interact(() => pathInput(mounted).blur());
    expect(pathInput(mounted).value).toBe('~/work');
    expect(calls.length).toBe(before);
    expect(names(mounted)).toEqual(['work']);
    await mounted.unmount();
  });

  it('Use this folder opens the typed path first: found = that folder is used in the same press', async () => {
    const chosen: string[] = [];
    const calls: Call[] = [];
    const mounted = await open(calls, expanding, path => chosen.push(path));
    await toText(mounted);
    await type(mounted, '~/work');
    await interact(() => pathInput(mounted).blur());
    await press(button(mounted, 'Use this folder'));
    await settled(mounted, () => chosen.length === 1, 'the choice');
    expect(chosen).toEqual(['/home/k/work']);
    expect(calls.some(call => call.query?.path === '~/work')).toBe(true);
    await mounted.unmount();
  });

  it('Use this folder with a refused typed path chooses nothing, says why, and keeps the words', async () => {
    const chosen: string[] = [];
    const mounted = await open([], refusing, path => chosen.push(path));
    await toText(mounted);
    await type(mounted, '/etc');
    await press(button(mounted, 'Use this folder'));
    await settled(mounted, c => c.querySelector('[data-explorer-path-error]') !== null, 'the refusal');
    const said = mounted.container.querySelector('[data-explorer-path-error]')?.textContent ?? '';
    expect(said.toLowerCase()).toContain(sentence);
    expect(said).toContain('Nothing was chosen');
    expect(chosen).toEqual([]);
    expect(pathInput(mounted).value).toBe('/etc');
    // Escape puts the old path back and the sentence goes.
    await key(pathInput(mounted), 'Escape');
    await settled(mounted, c => c.querySelector('[data-explorer-path-error]') === null, 'the sentence gone');
    expect(crumbs(mounted)).toEqual(['/home/k']);
    await mounted.unmount();
  });

  it('unchanged words are nothing: Use this folder takes the open folder, and "~/work/" in ~/work closes the field', async () => {
    const chosen: string[] = [];
    const calls: Call[] = [];
    const mounted = await open(calls, expanding, path => chosen.push(path));
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-entry="scratch"]') !== null, 'work');
    const before = calls.length;
    await toText(mounted);
    await type(mounted, '~/work/');
    await key(pathInput(mounted), 'Enter');
    expect(mounted.container.querySelector('[data-explorer-bar] input')).toBeNull();
    expect(calls.length).toBe(before);
    await press(button(mounted, 'Use this folder'));
    await settled(mounted, () => chosen.length === 1, 'the choice');
    expect(chosen).toEqual(['/home/k/work']);
    await mounted.unmount();
  });

  it('Ctrl+L while typing changes nothing', async () => {
    const mounted = await open();
    await toText(mounted);
    await type(mounted, '/home/k/wor');
    await interact(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(pathInput(mounted).value).toBe('/home/k/wor');
    await mounted.unmount();
  });

  /** A read that stays open until `release`, for the paths named. */
  const slowFor = (slow: ReadonlySet<string>) => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    return {
      release: () => release(),
      extra: {
        [LIST]: async (call: Call) => {
          const path = call.query?.path;
          if (path !== undefined && slow.has(path)) await gate;
          return listingFor(
            path === undefined ? call : { ...call, query: { ...call.query, path: path.replace(/^~/, '/home/k') } },
          );
        },
      },
    };
  };

  it('two quick presses on Use this folder are ONE, while the typed path is read and with no typed path at all', async () => {
    const slow = slowFor(new Set(['~/work']));
    const chosen: string[] = [];
    const mounted = await open([], slow.extra, path => chosen.push(path));
    await toText(mounted);
    await type(mounted, '~/work');
    await press(button(mounted, 'Use this folder'));
    await press(button(mounted, 'Use this folder'));
    await interact(async () => slow.release());
    await settled(mounted, () => chosen.length === 1, 'the choice');
    await settle();
    expect(chosen).toEqual(['/home/k/work']);
    // No typed path: the same two presses, still one.
    const plain: string[] = [];
    const again = await open([], {}, path => plain.push(path));
    await press(button(again, 'Use this folder'));
    await press(button(again, 'Use this folder'));
    await settle();
    expect(plain).toEqual(['/home/k']);
    await again.unmount();
    await mounted.unmount();
  });

  it('the foot has the sheet ground over the whole width, so no row shows beside or under the button', async () => {
    const mounted = await open([], {}, () => {});
    await toText(mounted);
    const foot = must(mounted.container.querySelector('[data-explorer-foot]'), 'the foot');
    expect(foot.className).toContain('bg-surface');
    expect(foot.className).toContain('sticky');
    await mounted.unmount();
  });

  it('the tapped folder keeps its pressed ground while its list is read', async () => {
    const slow = slowFor(new Set(['/home/k/work']));
    const mounted = await open([], slow.extra);
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settle();
    expect(
      mounted.container.querySelector('[data-explorer-entry="work"]')?.getAttribute('data-explorer-highlighted'),
    ).toBe('true');
    await interact(async () => slow.release());
    await settled(mounted, c => c.querySelector('[data-explorer-crumb="/home/k/work"]') !== null, 'the folder');
    await mounted.unmount();
  });

  it('Use this folder never takes the old folder while the next one is still loading', async () => {
    const slow = slowFor(new Set(['/home/k/work']));
    const chosen: string[] = [];
    const mounted = await open([], slow.extra, path => chosen.push(path));
    await toText(mounted);
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await press(button(mounted, 'Use this folder'));
    await settle();
    expect(chosen).toEqual([]);
    await interact(async () => slow.release());
    await settled(mounted, c => c.querySelector('[data-explorer-crumb="/home/k/work"]') !== null, 'the folder');
    await settle();
    await press(button(mounted, 'Use this folder'));
    await settle();
    expect(chosen).toEqual(['/home/k/work']);
    await mounted.unmount();
  });

  it('a typed broad folder (the whole home) opens and stays with its warning; the second press goes on', async () => {
    const chosen: string[] = [];
    const mounted = await open(
      [],
      {
        [LIST]: (call: Call) => {
          const home = call.query?.path === '~' || call.query?.path === '/home/k';
          const read = listingFor(home ? { ...call, query: { ...call.query, path: '/home/k' } } : call);
          return home ? { ...read, broad: true } : read;
        },
      },
      path => chosen.push(path),
    );
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-crumb="/home/k/work"]') !== null, 'inside work');
    await toText(mounted);
    await type(mounted, '~');
    await press(button(mounted, 'Use this folder'));
    await settle();
    await settle();
    expect(chosen).toEqual([]);
    expect(mounted.container.querySelector('[data-explorer-broad]')).not.toBeNull();
    // The press right after the opening is held (a double click); the next one, a moment later, goes on.
    const realNow = Date.now;
    Date.now = () => realNow() + 1_000;
    try {
      await press(button(mounted, 'Use this folder'));
    } finally {
      Date.now = realNow;
    }
    await settle();
    expect(chosen.length).toBe(1);
    await mounted.unmount();
  });

  it('a double click with the whole home typed does not go past the warning', async () => {
    const chosen: string[] = [];
    const mounted = await open(
      [],
      {
        [LIST]: (call: Call) => {
          const home = call.query?.path === '~' || call.query?.path === '/home/k';
          const read = listingFor(home ? { ...call, query: { ...call.query, path: '/home/k' } } : call);
          return home ? { ...read, broad: true } : read;
        },
      },
      path => chosen.push(path),
    );
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-crumb="/home/k/work"]') !== null, 'inside work');
    await toText(mounted);
    await type(mounted, '~');
    await press(button(mounted, 'Use this folder'));
    await press(button(mounted, 'Use this folder'));
    await settle();
    await settle();
    expect(chosen).toEqual([]);
    await mounted.unmount();
  });

  it('Use this folder takes nothing while an Enter-typed folder is still read, and the folder after it', async () => {
    const slow = slowFor(new Set(['~/work', '/home/k/work']));
    const chosen: string[] = [];
    const mounted = await open([], slow.extra, path => chosen.push(path));
    await toText(mounted);
    await type(mounted, '~/work');
    await key(pathInput(mounted), 'Enter');
    await press(button(mounted, 'Use this folder'));
    await settle();
    expect(chosen).toEqual([]);
    await interact(async () => slow.release());
    await settled(mounted, c => c.querySelector('[data-explorer-crumb="/home/k/work"]') !== null, 'the folder');
    await settle();
    await press(button(mounted, 'Use this folder'));
    await settle();
    expect(chosen).toEqual(['/home/k/work']);
    await mounted.unmount();
  });

  it('Use this folder takes nothing while the folder above (Up) is still read', async () => {
    let armed = false;
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const chosen: string[] = [];
    const mounted = await open(
      [],
      {
        [LIST]: async (call: Call) => {
          if (armed && call.query?.path === '/home/k') await gate;
          return listingFor(call);
        },
      },
      path => chosen.push(path),
    );
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-up="/home/k"]') !== null, 'inside work');
    armed = true;
    await press(must(mounted.container.querySelector('[data-explorer-up]'), 'up'));
    await press(button(mounted, 'Use this folder'));
    await settle();
    expect(chosen).toEqual([]);
    await interact(async () => release());
    await settled(mounted, c => c.querySelector('[data-explorer-up]') === null, 'home again');
    await settle();
    await press(button(mounted, 'Use this folder'));
    await settle();
    expect(chosen).toEqual(['/home/k']);
    await mounted.unmount();
  });

  it('another name of the open broad folder warns on the first press too (nothing was shown before it), then goes on', async () => {
    const chosen: string[] = [];
    const mounted = await open(
      [],
      {
        [LIST]: (call: Call) =>
          call.query?.path === '/links/home'
            ? { ...listingFor({ ...call, query: { ...call.query, path: '/home/k' } }), broad: true }
            : { ...listingFor(call), ...(listingFor(call).path === '/home/k' ? { broad: true } : {}) },
      },
      path => chosen.push(path),
    );
    await toText(mounted);
    await type(mounted, '/links/home');
    await press(button(mounted, 'Use this folder'));
    await settle();
    await settle();
    expect(chosen).toEqual([]);
    expect(mounted.container.querySelector('[data-explorer-broad]')).not.toBeNull();
    const realNow = Date.now;
    Date.now = () => realNow() + 1_000;
    try {
      await press(button(mounted, 'Use this folder'));
    } finally {
      Date.now = realNow;
    }
    await settle();
    await settle();
    expect(chosen).toEqual(['/home/k']);
    await mounted.unmount();
  });

  it('typing that began while a folder was read ends at its arrival: a folder tapped by hand drops the words', async () => {
    const slow = slowFor(new Set(['/home/k/work']));
    const mounted = await open([], slow.extra);
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await toText(mounted);
    await type(mounted, '~/other');
    await interact(async () => slow.release());
    await settled(mounted, c => c.querySelector('[data-explorer-up="/home/k"]') !== null, 'the folder');
    expect(pathInput(mounted).value).toBe('~/other');
    await press(must(mounted.container.querySelector('[data-explorer-up]'), 'up'));
    await settled(mounted, c => c.querySelector('[data-explorer-bar] input') === null, 'the field gone');
    await mounted.unmount();
  });

  it('words typed while a folder is still read stay when it arrives', async () => {
    const slow = slowFor(new Set(['/home/k/work']));
    const mounted = await open([], slow.extra);
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await toText(mounted);
    await type(mounted, '~/other');
    await interact(async () => slow.release());
    await settled(mounted, c => c.querySelector('[data-explorer-up="/home/k"]') !== null, 'the folder');
    expect(pathInput(mounted).value).toBe('~/other');
    await mounted.unmount();
  });

  it('a late answer does nothing: another folder opened, typing on, Back or Escape while it was read', async () => {
    for (const change of ['open', 'type', 'back', 'escape'] as const) {
      const slow = slowFor(new Set(['~/work']));
      const chosen: string[] = [];
      const mounted = await open([], slow.extra, path => chosen.push(path));
      await toText(mounted);
      await type(mounted, '~/work');
      await press(button(mounted, 'Use this folder'));
      if (change === 'open') await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
      else if (change === 'type') await type(mounted, '~/wor');
      else if (change === 'back')
        await press(must(mounted.container.querySelector('[data-explorer-bar-back]'), 'the x'));
      else await key(pathInput(mounted), 'Escape');
      await interact(async () => slow.release());
      await settle();
      await settle();
      expect(chosen, change).toEqual([]);
      await mounted.unmount();
    }
  });

  it('a phone has no Escape: a small x beside the tick, "Back to ~", only while words are changed or refused', async () => {
    const mounted = await open([], refusing);
    await toText(mounted);
    expect(mounted.container.querySelector('[data-explorer-bar-back]')).toBeNull();
    await type(mounted, '/etc');
    const back = must(mounted.container.querySelector('[data-explorer-bar-back]'), 'the x');
    expect(back.getAttribute('aria-label')).toBe('Back to ~');
    await key(pathInput(mounted), 'Enter');
    await settled(mounted, c => c.querySelector('[data-explorer-path-error]') !== null, 'the refusal');
    await press(must(mounted.container.querySelector('[data-explorer-bar-back]'), 'the x'));
    expect(mounted.container.querySelector('[data-explorer-bar] input')).toBeNull();
    expect(mounted.container.querySelector('[data-explorer-path-error]')).toBeNull();
    expect(crumbs(mounted)).toEqual(['/home/k']);
    await mounted.unmount();
  });

  it('Enter again after a refusal reads again; a path that is another name of the open folder closes the field', async () => {
    let attempts = 0;
    const calls: Call[] = [];
    const mounted = await open(calls, {
      [LIST]: (call: Call) => {
        if (call.query?.path === '/etc') {
          attempts += 1;
          if (attempts === 1) throw refusal(503, 'the network fell over for a moment');
          return { ...listingFor(call), path: '/home/k' };
        }
        if (call.query?.path === '/links/home') return { ...listingFor(call), path: '/home/k' };
        return listingFor(call);
      },
    });
    await toText(mounted);
    await type(mounted, '/etc');
    await key(pathInput(mounted), 'Enter');
    await settled(mounted, c => c.querySelector('[data-explorer-path-error]') !== null, 'the first refusal');
    await key(pathInput(mounted), 'Enter');
    await settled(mounted, c => c.querySelector('[data-explorer-bar] input') === null, 'the field closed');
    expect(attempts).toBe(2);
    // A link to the open folder: the answer is the folder that is open already, and the field closes anyway.
    await toText(mounted);
    await type(mounted, '/links/home');
    await key(pathInput(mounted), 'Enter');
    await settled(mounted, c => c.querySelector('[data-explorer-bar] input') === null, 'the field closed for a link');
    await mounted.unmount();
  });

  it('Ctrl+L types the path, as the browser address bar key would', async () => {
    const mounted = await open();
    await interact(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(pathInput(mounted).value).toBe('~');
    await mounted.unmount();
  });

  it('folds the FRONT of a long path into "...", and the last two always stand', () => {
    const crumbsOf = (names: readonly string[]) =>
      names.map((name, index) => ({ name, path: `/${names.slice(0, index + 1).join('/')}` }));
    const short = foldCrumbs(crumbsOf(['~', 'a', 'b', 'c']));
    expect(short.folded).toEqual([]);
    expect(short.tail.map(c => c.name)).toEqual(['~', 'a', 'b', 'c']);
    const long = foldCrumbs(crumbsOf(['~', 'a', 'b', 'c', 'd', 'e']));
    expect(long.folded.map(c => c.name)).toEqual(['~', 'a', 'b', 'c']);
    expect(long.tail.map(c => c.name)).toEqual(['d', 'e']);
  });
});

describe('FolderExplorer: the broad-root warning (F6061 U4)', () => {
  const broadListing = (call: Call) => ({ ...listingFor(call), broad: true as const });

  it('warns when a broad root is CHOSEN (not on arrival), with the one shared sentence, and not for an ordinary folder', async () => {
    explorerViewPreference.write('auto');
    const chosen: string[] = [];
    const mounted = await open(
      [],
      {
        [LIST]: (call: Call) => ((call.query?.path ?? '/home/k') === '/home/k' ? broadListing(call) : listingFor(call)),
      },
      path => chosen.push(path),
    );
    // The window opens on the home folder, where everybody starts: no amber warning before anything was chosen.
    expect(mounted.container.querySelector('[data-explorer-broad]')).toBeNull();
    await press(button(mounted, 'Use this folder'));
    await settle();
    await settle();
    expect(chosen, 'the first press only warns').toEqual([]);
    expect(must(mounted.container.querySelector('[data-explorer-broad]'), 'the warning').textContent).toContain(
      BROAD_ROOT_WARNING,
    );
    expect(mounted.container.querySelector('[data-explorer-broad]')?.getAttribute('role')).toBe('alert');
    await press(must(mounted.container.querySelector('[data-explorer-entry="work"]'), 'work'));
    await settled(mounted, c => c.querySelector('[data-explorer-entry="scratch"]') !== null, 'work opened');
    expect(mounted.container.querySelector('[data-explorer-broad]')).toBeNull();
    await mounted.unmount();
  });

  it('asks the warning INTO VIEW when it comes (the list may be scrolled far below it); the press goes on only after that', async () => {
    explorerViewPreference.write('auto');
    const asked: string[] = [];
    const putBack = rememberOwn(HTMLElement.prototype, 'scrollIntoView');
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      asked.push(this.getAttribute('data-explorer-broad') === null ? 'other' : 'warning');
    };
    try {
      const chosen: string[] = [];
      const mounted = await open([], { [LIST]: broadListing }, path => chosen.push(path));
      expect(asked).toEqual([]);
      await press(button(mounted, 'Use this folder'));
      await settle();
      await settle();
      expect(asked, 'the warning was asked into view').toEqual(['warning']);
      expect(mounted.container.querySelector('[data-explorer-broad]')?.getAttribute('role')).toBe('alert');
      expect(chosen).toEqual([]);
      await mounted.unmount();
    } finally {
      putBack();
    }
  });

  it('says nothing when the caller is not registering the folder (warnBroad off)', async () => {
    explorerViewPreference.write('auto');
    const client = scripted({ [LIST]: broadListing });
    const mounted = await mount(<FolderPicker client={client} onChoose={() => {}} warnBroad={false} />);
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    expect(mounted.container.querySelector('[data-explorer-broad]')).toBeNull();
    await mounted.unmount();
  });
});

describe('New ferret: the folder window', () => {
  it('Use this folder opens a typed path first and picks that folder', async () => {
    const picks: string[] = [];
    const client = scripted({
      [LIST]: (call: Call) =>
        listingFor({
          ...call,
          query: {
            ...call.query,
            ...(call.query?.path === undefined ? {} : { path: call.query.path.replace(/^~/, '/home/k') }),
          },
        }),
    });
    const mounted = await mount(
      <WhereFolder client={client} id="where" value="" recent={[]} onPick={path => picks.push(path)} other={null} />,
    );
    await press(must(mounted.container.querySelector('[data-where-browse]'), 'the folder control'));
    await settleUntil(() => document.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer', interact);
    await press(must(document.querySelector('[data-explorer-bar-switch]'), 'the pencil'));
    await interact(() =>
      typeInto(must(document.querySelector<HTMLInputElement>('[data-explorer-bar] input'), 'the field'), '~/work'),
    );
    const choose = must(
      [...document.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === 'Use this folder'),
      'Use this folder',
    );
    await press(choose);
    await settleUntil(() => picks.length === 1, 'the pick', interact);
    expect(picks).toEqual(['/home/k/work']);
    await mounted.unmount();
  });
});

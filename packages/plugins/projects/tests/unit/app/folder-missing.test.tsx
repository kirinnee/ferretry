import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { MoveProjectAnswer } from '../../../contract/index.ts';
import { FolderMissing } from '../../../app/features/move-folder/folder-missing.tsx';
import { type Call, clickEvent, PROJECT, refusal, scripted, typeInto } from './support/client.ts';

const LIST = 'GET /v1/projects/folders';
const MOVE = 'POST /v1/projects/:id/move';
const NEW_FOLDER = '/work/moved/ferretry';
const listing = { path: NEW_FOLDER, crumbs: [{ name: 'ferretry', path: NEW_FOLDER }], entries: [], truncated: false };

const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const find = (mounted: Mounted, selector: string): Element => must(mounted.container.querySelector(selector), selector);
const button = (mounted: Mounted, text: string): HTMLButtonElement =>
  must(
    [...mounted.container.querySelectorAll<HTMLButtonElement>('button')].find(
      node => (node.textContent ?? '').trim() === text,
    ),
    `the "${text}" button`,
  );

const opened = async (client: ReturnType<typeof scripted>, onMoved: (answer: MoveProjectAnswer) => void = () => {}) => {
  const mounted = await mount(<FolderMissing client={client} project={PROJECT} onMoved={onMoved} />);
  await press(find(mounted, '[data-folder-missing-move]'));
  await settleUntil(
    () => mounted.container.querySelector('[data-explorer-state="ready"]') !== null,
    'the explorer',
    interact,
  );
  return mounted;
};

describe('FolderMissing (Folder not found)', () => {
  it('says the folder is not found, answer first, with the one way out', async () => {
    const mounted = await mount(<FolderMissing client={scripted({})} project={PROJECT} onMoved={() => {}} />);
    const text = find(mounted, '[data-folder-missing]').textContent ?? '';
    expect(text).toContain('Folder not found');
    expect(text).toContain(PROJECT.path);
    expect(text).toContain('Moved it? Point to the new folder');
    await mounted.unmount();
  });

  it('opens the folder picker, and choosing a folder sends the move and tells the page', async () => {
    const calls: Call[] = [];
    let moved = 0;
    const client = scripted({ [LIST]: listing, [MOVE]: { ...PROJECT, path: NEW_FOLDER } }, calls);
    const mounted = await opened(client, () => (moved += 1));
    await press(button(mounted, 'Use this folder'));
    await settleUntil(() => moved === 1, 'the page told', interact);
    expect(calls.find(call => call.route === MOVE)).toMatchObject({
      params: { id: PROJECT.id },
      body: { folder: NEW_FOLDER },
    });
    expect(mounted.container.querySelector('[data-folder-missing-picker]')).toBeNull();
    await mounted.unmount();
  });

  it('a typed path is opened first: Use this folder moves the project to it', async () => {
    const calls: Call[] = [];
    let moved = 0;
    const TYPED = '/work/typed';
    const client = scripted(
      {
        [LIST]: (call: Call) =>
          call.query?.path === TYPED
            ? { path: TYPED, crumbs: [{ name: 'typed', path: TYPED }], entries: [], truncated: false }
            : listing,
        [MOVE]: { ...PROJECT, path: TYPED },
      },
      calls,
    );
    const mounted = await opened(client, () => (moved += 1));
    await press(find(mounted, '[data-explorer-bar-switch]'));
    await interact(() => typeInto(find(mounted, '[data-explorer-bar] input') as HTMLInputElement, TYPED));
    await press(button(mounted, 'Use this folder'));
    await settleUntil(() => moved === 1, 'the page told', interact);
    expect(calls.find(call => call.route === MOVE)).toMatchObject({ body: { folder: TYPED } });
    await mounted.unmount();
  });

  it('Cancel closes the picker without sending anything', async () => {
    const calls: Call[] = [];
    const mounted = await opened(scripted({ [LIST]: listing }, calls));
    await press(button(mounted, 'Cancel'));
    expect(mounted.container.querySelector('[data-folder-missing-picker]')).toBeNull();
    expect(calls.some(call => call.route === MOVE)).toBe(false);
    await mounted.unmount();
  });

  it('quotes the daemon’s refusal in its own words and keeps the picker open', async () => {
    const client = scripted({
      [LIST]: listing,
      [MOVE]: refusal(422, 'ferretry is inside Other, which is already a project.', 'inside_project'),
    });
    const mounted = await opened(client);
    await press(button(mounted, 'Use this folder'));
    await settleUntil(
      () => mounted.container.querySelector('[data-folder-missing-refusal]') !== null,
      'the refusal',
      interact,
    );
    expect(find(mounted, '[data-folder-missing-refusal]').textContent).toContain('is inside Other');
    expect(mounted.container.querySelector('[data-folder-missing-picker]')).not.toBeNull();
    await mounted.unmount();
  });

  it('asks about the home folder with its two choices; "use it anyway" sends the person’s yes', async () => {
    const calls: Call[] = [];
    let moved = 0;
    let attempts = 0;
    const client = scripted(
      {
        [LIST]: listing,
        [MOVE]: () => {
          attempts += 1;
          return attempts === 1
            ? refusal(422, 'This is your whole home folder.', 'home_folder')
            : { ...PROJECT, path: NEW_FOLDER };
        },
      },
      calls,
    );
    const mounted = await opened(client, () => (moved += 1));
    await press(button(mounted, 'Use this folder'));
    await settleUntil(
      () => mounted.container.querySelector('[data-home-folder-warning]') !== null,
      'the home-folder question',
      interact,
    );
    await press(find(mounted, '[data-home-use-anyway]'));
    await settleUntil(() => moved === 1, 'the page told', interact);
    expect(calls.filter(call => call.route === MOVE).map(call => call.body)).toEqual([
      { folder: NEW_FOLDER },
      { folder: NEW_FOLDER, confirmHome: true },
    ]);
    await mounted.unmount();
  });

  const DIFFERENT = "This folder's repo is github.com/o/lib; the project's was github.com/o/app. Move anyway?";

  it('keeps both confirmations for the same folder across the home and repository questions', async () => {
    const calls: Call[] = [];
    let moved = false;
    const client = scripted(
      {
        [LIST]: listing,
        [MOVE]: (call: Call) => {
          const request = call.body as { confirmHome?: boolean; confirmDifferent?: boolean };
          if (!request.confirmHome) return refusal(422, 'This is your whole home folder.', 'home_folder');
          if (!request.confirmDifferent) return refusal(422, DIFFERENT, 'different_repo');
          return { ...PROJECT, path: NEW_FOLDER };
        },
      },
      calls,
    );
    const mounted = await opened(client, () => {
      moved = true;
    });
    await press(button(mounted, 'Use this folder'));
    await settleUntil(
      () => mounted.container.querySelector('[data-home-use-anyway]') !== null,
      'home confirmation',
      interact,
    );
    await press(find(mounted, '[data-home-use-anyway]'));
    await settleUntil(
      () => mounted.container.querySelector('[data-folder-different-anyway]') !== null,
      'repository confirmation',
      interact,
    );
    await press(find(mounted, '[data-folder-different-anyway]'));
    await settleUntil(() => moved, 'move completed', interact);
    expect(calls.filter(call => call.route === MOVE).map(call => call.body)).toEqual([
      { folder: NEW_FOLDER },
      { folder: NEW_FOLDER, confirmHome: true },
      { folder: NEW_FOLDER, confirmHome: true, confirmDifferent: true },
    ]);
    await mounted.unmount();
  });

  it('asks "Move anyway?" for a folder with another repository, in the daemon’s sentence; yes sends the person’s yes and tells the page what git repaired', async () => {
    const calls: Call[] = [];
    const told: unknown[] = [];
    let attempts = 0;
    const client = scripted(
      {
        [LIST]: listing,
        [MOVE]: () => {
          attempts += 1;
          return attempts === 1
            ? refusal(422, DIFFERENT, 'different_repo')
            : { ...PROJECT, path: NEW_FOLDER, worktrees: { repaired: 2, left: 1 } };
        },
      },
      calls,
    );
    const mounted = await opened(client, answer => told.push(answer));
    await press(button(mounted, 'Use this folder'));
    await settleUntil(
      () => mounted.container.querySelector('[data-folder-different-repo]') !== null,
      'the different-repository question',
      interact,
    );
    expect(find(mounted, '[data-folder-different-repo]').textContent).toContain(DIFFERENT);
    expect(mounted.container.querySelector('[data-folder-missing-refusal]')).toBeNull();
    await press(find(mounted, '[data-folder-different-anyway]'));
    await settleUntil(() => told.length === 1, 'the page told', interact);
    expect(calls.filter(call => call.route === MOVE).map(call => call.body)).toEqual([
      { folder: NEW_FOLDER },
      { folder: NEW_FOLDER, confirmDifferent: true },
    ]);
    expect(told[0]).toMatchObject({ worktrees: { repaired: 2, left: 1 } });
    await mounted.unmount();
  });

  it('"Pick another folder" drops the question, sends nothing more, and keeps the picker', async () => {
    const calls: Call[] = [];
    const client = scripted({ [LIST]: listing, [MOVE]: refusal(422, DIFFERENT, 'different_repo') }, calls);
    const mounted = await opened(client);
    await press(button(mounted, 'Use this folder'));
    await settleUntil(
      () => mounted.container.querySelector('[data-folder-different-repo]') !== null,
      'the different-repository question',
      interact,
    );
    await press(find(mounted, '[data-folder-different-pick]'));
    expect(mounted.container.querySelector('[data-folder-different-repo]')).toBeNull();
    expect(mounted.container.querySelector('[data-folder-missing-picker]')).not.toBeNull();
    expect(calls.filter(call => call.route === MOVE)).toHaveLength(1);
    await mounted.unmount();
  });

  it('"Pick a folder inside" drops the question and keeps the picker', async () => {
    const client = scripted({
      [LIST]: listing,
      [MOVE]: refusal(422, 'This is your whole home folder.', 'home_folder'),
    });
    const mounted = await opened(client);
    await press(button(mounted, 'Use this folder'));
    await settleUntil(
      () => mounted.container.querySelector('[data-home-folder-warning]') !== null,
      'the home-folder question',
      interact,
    );
    await press(find(mounted, '[data-home-pick-inside]'));
    expect(mounted.container.querySelector('[data-home-folder-warning]')).toBeNull();
    expect(mounted.container.querySelector('[data-folder-missing-picker]')).not.toBeNull();
    await mounted.unmount();
  });
});

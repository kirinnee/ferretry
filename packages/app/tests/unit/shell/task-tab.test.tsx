/**
 * A TASK PRESSED BESIDE A CHAT gets a tab of its own in the side column; a phone, a page that is no chat and a machine without Board send the
 * reader to the task's own page.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp, type PanelProps } from '@ferretry/kernel/manifest';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
import { ownTabOf, showTaskHere, taskBesideAddress } from '../../../src/shell/panel-reveal.ts';
import { sidePaneOpen } from '../../../src/shell/side-pane-open.ts';
import { requestSidePanel } from '../../../src/shell/side-panel-request.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

const page = manifestOf('ferretpage', {
  ui: { screens: ['page', 'list'].map(id => ({ id, path: id, nav: { label: id, order: 1 } })) },
});
const board = manifestOf('board', {
  ui: { panels: [{ id: 'cards-of-ferret', slot: 'ferret.side', order: 1 }] },
});
const surfaces = [
  entryOf(
    page,
    implementApp(page, {
      build: () => ({
        screens: {
          page: () => <FerretWorkspace chat={<p>the chat</p>} daemon="d1" subject="zoe" />,
          list: () => <p>a list</p>,
        },
      }),
    } as never),
  ),
  entryOf(
    board,
    implementApp(board, {
      build: () => ({
        panels: {
          'cards-of-ferret': ({ intent }: PanelProps) => (
            <p data-asked={intent && `${intent.action} ${intent.target}`} data-drawn="tasks">
              tasks
            </p>
          ),
        },
      }),
    } as never),
  ),
];

let view: Mounted | null = null;
const width = window.innerWidth;
const setWidth = (to: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }).happyDOM.setViewport({ width: to });
afterEach(async () => {
  await view?.unmount();
  view = null;
  setWidth(width);
  sidePaneOpen.set(false);
});
const open = async (path = '/d/d1/page', off: readonly string[] = [], wide = 1280) => {
  setWidth(wide);
  const app = await bootApp({ surfaces, machines: ['d1'], path, off: { d1: [...off] } });
  view = app.view;
  await settle();
  return app.view.container as HTMLElement;
};
const press = async (): Promise<boolean> => {
  let taken = false;
  await interact(() => {
    taken = showTaskHere({ daemon: 'd1', task: 'F12' });
  });
  await settle();
  return taken;
};
const asked = (root: ParentNode) => root.querySelector('[data-drawn="tasks"]')?.getAttribute('data-asked');

describe('a task pressed beside a chat', () => {
  test('opens the closed column on that task, without the list’s own tab', async () => {
    const root = await open();
    expect(await press()).toBe(true);
    expect(sidePaneOpen.get()).toBe(true);
    expect(asked(root)).toBe('show-task F12');
    expect([...root.querySelectorAll('[data-phone-chip]')].map(chip => chip.getAttribute('data-phone-chip'))).toEqual([
      'chat',
    ]);
  });

  test('opens on the tab of it that was asked for, and it is the task’s one tab', async () => {
    const root = await open();
    await interact(() => void showTaskHere({ daemon: 'd1', task: 'F12', tab: 'spec' }));
    await settle();
    expect(asked(root)).toBe('show-task F12/spec');
    const panel = { plugin: 'board', id: 'cards-of-ferret' } as Parameters<typeof ownTabOf>[0];
    expect(ownTabOf(panel, { action: 'show-task', target: 'F12/spec' })).toBe('board.cards-of-ferret:F12');
    const pulls = { plugin: 'pulls', id: 'project-side' } as Parameters<typeof ownTabOf>[0];
    expect(ownTabOf(pulls, { action: 'show-pull', target: 'a/b#1' })).toBe('pulls.project-side:a/b#1');
  });

  test('is not shown here on a phone, on a page that is no chat, on another machine or without Board', async () => {
    await open('/d/d1/page', [], 390);
    expect(await press()).toBe(false);
    await view?.unmount();
    await open('/d/d1/list');
    expect(await press()).toBe(false);
    await view?.unmount();
    await open('/d/d1/page', ['board']);
    expect(await press()).toBe(false);
    expect(showTaskHere({ daemon: 'd2', task: 'F12' })).toBe(false);
  });
});

describe('Back from a task’s own page on a phone', () => {
  const go = async (path: string, state: unknown = null): Promise<void> => {
    window.history.pushState(state, '', path);
    await interact(() => window.dispatchEvent(new PopStateEvent('popstate')));
    await settle();
  };
  const tab = (root: ParentNode) => root.querySelector('[data-phone-tab]')?.getAttribute('data-phone-tab');
  const askTasks = async (): Promise<void> => {
    await interact(() => requestSidePanel({ ferret: 'zoe', panelId: 'cards-of-ferret' }));
    await settle();
  };

  test('is the tab it was pressed in; a new visit starts on the chat', async () => {
    const root = await open('/d/d1/page', [], 390);
    expect(tab(root)).toBe('chat');
    await askTasks();
    expect(tab(root)).toBe('board.cards-of-ferret');
    const visit = window.history.state;
    await go('/d/d1/list');
    expect(tab(root)).toBeUndefined();
    await go('/d/d1/page', visit);
    expect(tab(root)).toBe('board.cards-of-ferret');
    await go('/d/d1/page');
    await go('/d/d1/list');
    await go('/d/d1/page');
    expect(tab(root)).toBe('chat');
  });

  test('is the chat when the reader had gone back to it', async () => {
    const root = await open('/d/d1/page', [], 390);
    await askTasks();
    await interact(() => requestSidePanel({ ferret: 'zoe', panelId: 'chat' }));
    const visit = window.history.state;
    await go('/d/d1/list');
    await go('/d/d1/page', visit);
    expect(tab(root)).toBe('chat');
  });
});

describe('an address that names a task', () => {
  test('is the chat of its ferret', () => {
    expect(taskBesideAddress({ daemon: 'my box', ferret: 'zoe', task: 'F12' })).toBe(
      '/d/my%20box/ferrets/zoe/chat?task=F12',
    );
  });

  test('opens the task beside the chat, once', async () => {
    const root = await open('/d/d1/page?task=F12');
    expect(asked(root)).toBe('show-task F12');
    expect(window.location.search).toBe('?task=F12');
  });

  test('on a phone, and where Board is off, is the task’s own page', async () => {
    await open('/d/d1/page?task=F12', [], 390);
    expect(window.location.pathname).toBe('/d/d1/task/F12');
    await view?.unmount();
    await open('/d/d1/page?task=F12', ['board']);
    expect(window.location.pathname).toBe('/d/d1/task/F12');
  });

  test('that is no task’s number asks for nothing', async () => {
    const root = await open('/d/d1/page?task=../x');
    expect(asked(root) ?? null).toBeNull();
  });
});

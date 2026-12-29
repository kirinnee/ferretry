/** A PULL REQUEST, A CI RUN, AN ISSUE OR A LOOP PRESSED BESIDE A CHAT is asked of its panel by its own name, as a task is of Board's. */
import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp, type PanelProps } from '@ferretry/kernel/manifest';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
import { showLoopHere, showPullHere } from '../../../src/shell/panel-reveal.ts';
import { sidePaneOpen } from '../../../src/shell/side-pane-open.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

const page = manifestOf('ferretpage', { ui: { screens: [{ id: 'page', path: 'page' }] } });
const pulls = manifestOf('pulls', { ui: { panels: [{ id: 'project-side', slot: 'ferret.side', order: 1 }] } });
const loops = manifestOf('rounds', { ui: { panels: [{ id: 'loops', slot: 'ferret.side', order: 2 }] } });
const surfaces = [
  entryOf(
    page,
    implementApp(page, {
      build: () => ({
        screens: { page: () => <FerretWorkspace chat={<p>the chat</p>} daemon="d1" subject="zoe" /> },
      }),
    } as never),
  ),
  entryOf(
    pulls,
    implementApp(pulls, {
      build: () => ({
        panels: {
          'project-side': ({ intent }: PanelProps) => (
            <p data-asked={intent && `${intent.action} ${intent.target}`}>project</p>
          ),
        },
      }),
    } as never),
  ),
  entryOf(
    loops,
    implementApp(loops, {
      build: () => ({
        panels: {
          loops: ({ intent }: PanelProps) => <p data-loop={intent && `${intent.action} ${intent.target}`}>loops</p>,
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
const open = async (wide: number): Promise<HTMLElement> => {
  setWidth(wide);
  const app = await bootApp({ surfaces, machines: ['d1'], path: '/d/d1/page' });
  view = app.view;
  await settle();
  return app.view.container as HTMLElement;
};
const press = async (daemon = 'd1'): Promise<boolean> => {
  let taken = false;
  await interact(() => {
    taken = showPullHere({ daemon, target: 'pull:9' });
  });
  await settle();
  return taken;
};

describe('a pull request pressed beside a chat', () => {
  test('opens the column on it, and asks the project’s panel for it', async () => {
    const root = await open(1280);
    expect(await press()).toBe(true);
    expect(sidePaneOpen.get()).toBe(true);
    expect(root.querySelector('[data-asked]')?.getAttribute('data-asked')).toBe('show-pull pull:9');
  });

  test('a loop is asked of the loops’ own panel', async () => {
    const root = await open(1280);
    let taken = false;
    await interact(() => {
      taken = showLoopHere({ daemon: 'd1', loop: 'L4' });
    });
    await settle();
    expect(taken).toBe(true);
    expect(root.querySelector('[data-loop]')?.getAttribute('data-loop')).toBe('show-loop L4');
  });

  test('is not shown here on a phone or for another machine', async () => {
    await open(390);
    expect(await press()).toBe(false);
    await view?.unmount();
    await open(1280);
    expect(await press('d2')).toBe(false);
  });
});

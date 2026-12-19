import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp, type PanelProps } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
import { SidePaneToggle } from '../../../src/shell/side-pane-toggle.tsx';
import type { AgentProcessFacts } from '../../../src/shell/ferret-workspace-model.ts';
import { panelWidths } from '../../../src/shell/panel-widths.ts';
import { sidePaneOpen } from '../../../src/shell/side-pane-open.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * A FERRET WITH NO PANE (dsh, on the ACP runner) HAS NO CONSOLE TO SHOW AND NO PROCESSES TO LIST: the side column drops
 * Processes, the Console tab is the Agent process card (named so) and gets the facts the chat read, and a tmux ferret's column
 * is exactly what it was. Never a blank terminal pane.
 */

const FACTS: AgentProcessFacts = {
  state: 'idle',
  startedAt: '2026-12-02T10:00:00.000Z',
  lastTurnAt: '2026-12-02T10:05:00.000Z',
  interrupted: 'the daemon restarted while this turn was running; it was not finished',
};

/** The Console panel's own face: the facts it was handed, or the pane. */
function Console({ agentProcess }: PanelProps & { readonly agentProcess?: AgentProcessFacts }) {
  return agentProcess === undefined ? (
    <p data-testid="pane">the pane</p>
  ) : (
    <p data-testid="card">{agentProcess.interrupted}</p>
  );
}
const Processes = () => <p data-testid="processes">processes</p>;

const manifest = manifestOf('panelesspage', {
  ui: {
    screens: [
      { id: 'tmux', path: 'tmux', nav: { label: 'Tmux', order: 1 } },
      { id: 'acp', path: 'acp', nav: { label: 'Acp', order: 2 } },
    ],
    panels: [
      { id: 'console', slot: 'ferret.side', order: 10 },
      { id: 'processes', slot: 'ferret.side', order: 20 },
    ],
  },
});
const plugin = entryOf(
  manifest,
  provideToShell(
    implementApp(manifest, {
      build: () => ({
        screens: {
          tmux: () => <FerretWorkspace chat={<SidePaneToggle daemon="d1" subject="zoe" />} daemon="d1" subject="zoe" />,
          acp: () => (
            <FerretWorkspace
              agentProcess={FACTS}
              chat={<SidePaneToggle daemon="d1" paneless subject="kai" />}
              daemon="d1"
              paneless
              subject="kai"
            />
          ),
        },
        panels: { console: Console as never, processes: Processes },
      }),
    }),
    {},
  ),
);

const layout = () => {
  const storage = memoryStore();
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      nav: { style: 'list', items: ['tmux', 'acp'] },
      side: { holds: 'panels' },
      phone: { nav: { side: 'bottom', items: ['tmux'] } },
      panels: { 'ferret.side': ['console', 'processes'] },
      'composer.tools': [],
    }),
  );
  return storage;
};

/** happy-dom's own viewport switch: assigning `window.innerWidth` would break `setViewport` for every later file in the process. */
const setViewport = (width: number, height: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport(
    {
      width,
      height,
    },
  );

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  setViewport(1024, 768);
  sidePaneOpen.set(false);
  panelWidths.forget();
});

const openColumn = async (path: string): Promise<HTMLElement> => {
  const app = await bootApp({ surfaces: [plugin], machines: ['d1'], path, storage: layout() });
  view = app.view;
  const page = app.view.container;
  await interact(() => page.querySelector<HTMLButtonElement>('[data-side-toggle]')?.click());
  await settle();
  return page;
};
const tabLabels = (page: HTMLElement): string[] =>
  [...page.querySelectorAll('[data-ferret-side] [data-phone-chip]')].map(chip => chip.textContent?.trim() ?? '');

describe('the side column of a ferret with no pane', () => {
  test('offers the Agent process card and no Processes, and hands the card what the chat read', async () => {
    const page = await openColumn('/d/d1/acp');
    expect(tabLabels(page)).toEqual(['Chat', 'Agent process']);
    expect(page.querySelector('[data-testid="card"]')?.textContent).toBe(FACTS.interrupted);
    expect(page.querySelector('[data-testid="processes"]')).toBeNull();
    expect(page.querySelector('[data-testid="pane"]')).toBeNull();
  });

  test('leaves a tmux ferret’s Console and Processes as they were', async () => {
    const page = await openColumn('/d/d1/tmux');
    expect(tabLabels(page)).toEqual(['Chat', 'Console']);
    expect(page.querySelector('[data-testid="pane"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="processes"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="card"]')).toBeNull();
  });
});

describe('the phone page of a ferret with no pane', () => {
  const openPhone = async (path: string): Promise<HTMLElement> => {
    setViewport(390, 844);
    const app = await bootApp({ surfaces: [plugin], machines: ['d1'], path, storage: layout(), viewport: 'phone' });
    view = app.view;
    return app.view.container;
  };
  const chips = (page: HTMLElement): string[] =>
    [...page.querySelectorAll('[data-phone-chip]')].map(chip => chip.textContent?.trim() ?? '');

  test('has the Agent process chip and no Processes, and its card is handed the facts', async () => {
    const page = await openPhone('/d/d1/acp');
    expect(chips(page)).toEqual(['Chat']);
    await interact(() => page.querySelector<HTMLButtonElement>('[data-phone-new-tab]')?.click());
    await interact(() =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find(item => item.textContent?.includes('More panels'))
        ?.click(),
    );
    await interact(() =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find(item => item.textContent?.includes('Agent process'))
        ?.click(),
    );
    await settle();
    await interact(() => page.querySelector<HTMLButtonElement>('[data-phone-chip="panelesspage.console"]')?.click());
    await settle();
    expect(page.querySelector('[data-testid="card"]')?.textContent).toBe(FACTS.interrupted);
    expect(page.querySelector('[data-testid="processes"]')).toBeNull();
  });

  test('a tmux ferret keeps Console and Processes', async () => {
    const page = await openPhone('/d/d1/tmux');
    expect(chips(page)).toEqual(['Chat']);
  });
});

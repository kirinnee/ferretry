import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp, type PanelProps } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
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
          tmux: () => <FerretWorkspace chat={<p>chat</p>} daemon="d1" subject="zoe" />,
          acp: () => <FerretWorkspace agentProcess={FACTS} chat={<p>chat</p>} daemon="d1" paneless subject="kai" />,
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

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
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
    expect(tabLabels(page)).toEqual(['Agent process']);
    expect(page.querySelector('[data-testid="card"]')?.textContent).toBe(FACTS.interrupted);
    expect(page.querySelector('[data-testid="processes"]')).toBeNull();
    expect(page.querySelector('[data-testid="pane"]')).toBeNull();
  });

  test('leaves a tmux ferret’s Console and Processes as they were', async () => {
    const page = await openColumn('/d/d1/tmux');
    expect(tabLabels(page)).toEqual(['Console', 'Processes']);
    expect(page.querySelector('[data-testid="pane"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="processes"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="card"]')).toBeNull();
  });
});

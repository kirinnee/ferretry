import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
import { panelWidths } from '../../../src/shell/panel-widths.ts';
import { sideExpand } from '../../../src/shell/side-expand.ts';
import { sidePaneOpen } from '../../../src/shell/side-pane-open.ts';
import { requestSidePanel } from '../../../src/shell/side-panel-request.ts';
import { SidePaneToggle } from '../../../src/shell/side-pane-toggle.tsx';
import { forgetSideTabs } from '../../../src/shell/side-tab-row.tsx';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * THE SIDE COLUMN'S EXPAND BUTTON (a shell feature of every side tab): the column takes the whole row, the chat stays mounted but
 * hidden so its draft and its place survive, and Esc, the same button, or "Open chat" for this ferret goes back. Never kept.
 */

function Chat({ subject }: { readonly subject: string }) {
  return (
    <div data-testid="chat-header-bar">
      <SidePaneToggle daemon="d1" subject={subject} />
      <textarea data-testid="draft" defaultValue="" />
      <p data-testid="chat">chat of {subject}</p>
    </div>
  );
}

const manifest = manifestOf('ferretpage', {
  ui: {
    screens: [
      { id: 'page', path: 'page', nav: { label: 'Page', order: 1 } },
      { id: 'other', path: 'other', nav: { label: 'Other', order: 2 } },
    ],
    panels: [{ id: 'note', slot: 'ferret.side', order: 10 }],
  },
});
const plugin = entryOf(
  manifest,
  provideToShell(
    implementApp(manifest, {
      build: () => ({
        screens: {
          page: () => <FerretWorkspace chat={<Chat subject="zoe" />} daemon="d1" subject="zoe" />,
          other: () => <FerretWorkspace chat={<Chat subject="kai" />} daemon="d1" subject="kai" />,
        },
        panels: { note: () => <input data-testid="side-field" /> },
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
      nav: { style: 'list', items: ['page', 'other'] },
      side: { holds: 'panels' },
      phone: { nav: { side: 'bottom', items: ['page'] } },
      panels: { 'ferret.side': ['note'] },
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
  sideExpand.set(false);
  forgetSideTabs();
  panelWidths.forget();
});

const open = async (): Promise<HTMLElement> => {
  const app = await bootApp({ surfaces: [plugin], machines: ['d1'], path: '/d/d1/page', storage: layout() });
  view = app.view;
  return app.view.container;
};
const button = (page: HTMLElement): HTMLButtonElement | null => page.querySelector('[data-side-expand]');
const row = (page: HTMLElement): HTMLElement | null => page.querySelector('.fy-ferret-row');
const expanded = (page: HTMLElement): boolean => row(page)?.hasAttribute('data-side-expanded') ?? false;
/** The column open on a real side tab: with none there is only the Chat tab, and nothing to expand. */
const opened = async (): Promise<HTMLElement> => {
  const page = await open();
  await interact(() => requestSidePanel({ daemon: 'd1', ferret: 'zoe', panelId: 'note' }));
  await settle();
  return page;
};

describe('Expand / Back to chat', () => {
  test('is offered beside a side tab, says Expand, and is not there while the column is shut or holds no side tab', async () => {
    const page = await open();
    expect(button(page)).toBeNull();
    await interact(() => page.querySelector<HTMLButtonElement>('[data-side-toggle]')?.click());
    await settle();
    expect(button(page)).toBeNull();
    await interact(() => requestSidePanel({ daemon: 'd1', ferret: 'zoe', panelId: 'note' }));
    await settle();
    expect(button(page)?.getAttribute('aria-label')).toBe('Expand');
    expect(expanded(page)).toBe(false);
  });

  test('takes the whole row, keeps the chat mounted with its draft, and goes back with the same button', async () => {
    const page = await opened();
    const draft = page.querySelector<HTMLTextAreaElement>('[data-testid="draft"]');
    if (draft === null) throw new Error('no draft');
    draft.value = 'half a sentence';
    await interact(() => button(page)?.click());
    await settle();
    expect(expanded(page)).toBe(true);
    expect(button(page)?.getAttribute('aria-label')).toBe('Back to chat');
    expect(page.querySelector('[data-testid="draft"]')).toBe(draft);
    expect(draft.value).toBe('half a sentence');
    await interact(() => button(page)?.click());
    await settle();
    expect(expanded(page)).toBe(false);
    expect(page.querySelector<HTMLTextAreaElement>('[data-testid="draft"]')?.value).toBe('half a sentence');
  });

  test('goes back on Esc, but not when Esc belongs to a field or was already used', async () => {
    const page = await opened();
    await interact(() => button(page)?.click());
    await settle();
    const field = page.querySelector<HTMLElement>('[data-testid="side-field"]');
    await interact(() => field?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(expanded(page)).toBe(true);
    await interact(() => document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', bubbles: true })));
    expect(expanded(page)).toBe(true);
    await interact(() =>
      document.body.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
    );
    await settle();
    expect(expanded(page)).toBe(false);
    // Esc with nothing expanded does nothing: no listener is left behind.
    await interact(() =>
      document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(expanded(page)).toBe(false);
  });

  test('goes back when "Open chat" or "Reply" asks for the chat of this same ferret, and not for another’s', async () => {
    const page = await opened();
    await interact(() => button(page)?.click());
    await settle();
    await interact(() => requestSidePanel({ daemon: 'd1', ferret: 'someone-else', panelId: 'chat' }));
    expect(expanded(page)).toBe(true);
    await interact(() => requestSidePanel({ daemon: 'd1', ferret: 'zoe', panelId: 'chat' }));
    await settle();
    expect(expanded(page)).toBe(false);
  });

  const tab = (page: HTMLElement, label: string): HTMLButtonElement => {
    const found = [...page.querySelectorAll<HTMLButtonElement>('.fy-ferret-side [role="tab"]')].find(
      candidate => candidate.textContent === label,
    );
    if (found === undefined) throw new Error(`no ${label} tab`);
    return found;
  };

  test('choosing the Chat tab goes back to the chat, and the next side tab opens beside it', async () => {
    const page = await opened();
    const draft = page.querySelector('[data-testid="draft"]');
    const side = page.querySelector<HTMLButtonElement>('.fy-ferret-side [role="tab"][aria-selected="true"]');
    await interact(() => button(page)?.click());
    await settle();
    expect(expanded(page)).toBe(true);
    await interact(() => tab(page, 'Chat').click());
    await settle();
    expect(expanded(page)).toBe(false);
    expect(page.querySelector('[data-testid="draft"]')).toBe(draft);
    expect(button(page)).toBeNull();
    await interact(() => side?.click());
    await settle();
    expect(expanded(page)).toBe(false);
    expect(button(page)?.getAttribute('aria-label')).toBe('Expand');
  });

  test('reaching the Chat tab with the arrow keys goes back to the chat too', async () => {
    const page = await opened();
    await interact(() => button(page)?.click());
    await settle();
    const side = page.querySelector<HTMLButtonElement>('.fy-ferret-side [role="tab"][aria-selected="true"]');
    await interact(() => side?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    await settle();
    expect(tab(page, 'Chat').getAttribute('aria-selected')).toBe('true');
    expect(expanded(page)).toBe(false);
  });

  test('closing the last side tab goes back to the chat', async () => {
    const page = await opened();
    await interact(() => button(page)?.click());
    await settle();
    expect(expanded(page)).toBe(true);
    await interact(() => page.querySelector<HTMLButtonElement>('.fy-ferret-side [data-close-instance]')?.click());
    await settle();
    expect(page.querySelector('.fy-ferret-side [data-close-instance]')).toBeNull();
    expect(expanded(page)).toBe(false);
  });

  test('is not remembered: another ferret’s page starts with its chat', async () => {
    const page = await opened();
    await interact(() => button(page)?.click());
    await settle();
    expect(expanded(page)).toBe(true);
    await interact(() => page.querySelector<HTMLAnchorElement>('a[href="/d/d1/other"]')?.click());
    await settle();
    expect(page.querySelector('[data-testid="chat"]')?.textContent).toBe('chat of kai');
    expect(expanded(page)).toBe(false);
  });
});

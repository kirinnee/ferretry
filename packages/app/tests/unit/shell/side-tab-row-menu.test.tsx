import { describe, expect, it } from 'bun:test';
import type { PhoneTab } from '../../../src/shell/ferret-workspace-model.ts';
import { SideTabRow } from '../../../src/shell/side-tab-row.tsx';
import { interact, mount, must, pressKey } from '../../support/dom.ts';

const TABS: readonly PhoneTab[] = [
  { key: 'chat', label: 'Chat' },
  { key: 'x:a', label: 'dev', inUse: true },
  { key: 'x:b', label: 'bash' },
  { key: 'x:c', label: 'logs' },
];
const row = (calls: unknown[], extra: { orientation?: 'vertical' } = {}) => (
  <SideTabRow
    rowId="r"
    tabs={TABS}
    active="chat"
    onSelect={() => {}}
    onClose={async key => void calls.push(['one', key])}
    onCloseMany={async (keys, asked) => {
      calls.push([keys, [...asked]]);
      return [];
    }}
    choices={[]}
    onChoose={() => {}}
    {...extra}
  />
);
const chip = (container: HTMLElement, key: string) =>
  must(container.querySelector<HTMLElement>(`[data-phone-chip="${key}"]`), key);
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const rowNamed = (name: string) =>
  must(
    rows().find(item => item.textContent?.startsWith(name)),
    name,
  );

describe('the tab close menu', () => {
  it('opens on right click and Shift+F10, with Chat having no Close but the bulk rows', async () => {
    const calls: unknown[] = [];
    const view = await mount(row(calls));
    try {
      await interact(() =>
        chip(view.container, 'x:b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
      );
      expect(rows().map(item => item.textContent)).toEqual([
        'Close',
        'Close others',
        'Close to the left',
        'Close to the right',
        'Close all',
      ]);
      await interact(() => rowNamed('Close to the right').click());
      expect(calls).toEqual([[['x:c'], []]]);
      await interact(() => pressKey(chip(view.container, 'chat'), 'F10', { shiftKey: true }));
      expect(rows().map(item => [item.textContent, (item as HTMLButtonElement).disabled])).toEqual([
        ['Close others', false],
        ['Close to the left', true],
        ['Close to the right', false],
        ['Close all', false],
      ]);
    } finally {
      await view.unmount();
    }
  });
  it('asks once for the whole act, names the tab in use, and closes only the idle ones on request', async () => {
    const calls: unknown[] = [];
    const view = await mount(row(calls));
    try {
      await interact(() =>
        chip(view.container, 'x:b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
      );
      await interact(() => rowNamed('Close all').click());
      expect(document.querySelector('[data-close-many-words]')?.textContent).toContain(
        '1 of these 3 tabs is still working: dev',
      );
      await interact(() => must(document.querySelector<HTMLElement>('[data-close-many="all"]'), 'all').click());
      expect(calls).toEqual([[['x:a', 'x:b', 'x:c'], ['x:a']]]);
      await interact(() =>
        chip(view.container, 'x:b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
      );
      await interact(() => rowNamed('Close others').click());
      await interact(() => must(document.querySelector<HTMLElement>('[data-close-many="quiet"]'), 'quiet').click());
      expect(calls.at(-1)).toEqual([['x:c'], []]);
    } finally {
      await view.unmount();
    }
  });
  it('says above and below on the vertical rail, and draws no edge arrows on a row that fits', async () => {
    const view = await mount(row([], { orientation: 'vertical' }));
    try {
      await interact(() =>
        chip(view.container, 'x:b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
      );
      expect(rows().map(item => item.textContent)).toContain('Close above');
      expect(rows().map(item => item.textContent)).toContain('Close below');
      expect(view.container.querySelector('[data-tab-scroll]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

import { describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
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

const rightClick = (target: HTMLElement, pointerType?: string) => {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  if (pointerType !== undefined) Object.defineProperty(event, 'pointerType', { value: pointerType });
  target.dispatchEvent(event);
};
describe('the tab close menu', () => {
  it('reveals the active tab again when the tab keys change, and keeps focus on the tab after Cancel', async () => {
    const reveals: string[] = [];
    const putScrollBack = rememberOwn(Element.prototype, 'scrollIntoView');
    Element.prototype.scrollIntoView = function (this: Element) {
      reveals.push((this as HTMLElement).dataset.instancePill ?? '');
    };
    const view = await mount(row([]));
    try {
      const before = reveals.length;
      await view.render(
        <SideTabRow
          rowId="r"
          tabs={[...TABS, { key: 'x:z', label: 'new' }]}
          active="chat"
          onSelect={() => {}}
          onClose={async () => {}}
          choices={[]}
          onChoose={() => {}}
        />,
      );
      expect(reveals.length).toBeGreaterThan(before);
      await view.render(row([]));
      await interact(() => rightClick(chip(view.container, 'x:b')));
      await interact(() => rowNamed('Close all').click());
      await interact(() => must(document.querySelector<HTMLElement>('[data-close-many="cancel"]'), 'cancel').click());
      expect(document.activeElement).toBe(chip(view.container, 'x:b'));
    } finally {
      putScrollBack();
      await view.unmount();
    }
  });
  it('leaves focus alone when that tab goes away long after a cancelled bulk close', async () => {
    const view = await mount(row([]));
    const box = document.createElement('textarea');
    document.body.appendChild(box);
    try {
      await interact(() => rightClick(chip(view.container, 'x:b')));
      await interact(() => rowNamed('Close all').click());
      await interact(() => must(document.querySelector<HTMLElement>('[data-close-many="cancel"]'), 'cancel').click());
      box.focus();
      await view.render(
        <SideTabRow
          rowId="r"
          tabs={TABS.filter(tab => tab.key !== 'x:b')}
          active="chat"
          onSelect={() => {}}
          onClose={async () => {}}
          choices={[]}
          onChoose={() => {}}
        />,
      );
      expect(document.activeElement).toBe(box);
    } finally {
      box.remove();
      await view.unmount();
    }
  });
  it('does not press the row under a finger that lifts from the press that opened the menu', async () => {
    const calls: unknown[] = [];
    const view = await mount(row(calls));
    try {
      await interact(() => rightClick(chip(view.container, 'x:b'), 'touch'));
      await interact(() => rowNamed('Close others').click());
      expect(document.querySelector('[data-close-many-words]'), 'the lift is swallowed').toBeNull();
      await interact(() => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      await interact(() => rowNamed('Close others').click());
      expect(document.querySelector('[data-close-many-words]'), 'a deliberate tap works').not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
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
  it('names a file with unsaved changes in the same one question, in its own sentence', async () => {
    const calls: unknown[] = [];
    const tabs: readonly PhoneTab[] = [...TABS, { key: 'x:d', label: 'a.ts', status: 'unsaved' }];
    const view = await mount(
      <SideTabRow
        rowId="r"
        tabs={tabs}
        active="chat"
        onSelect={() => {}}
        onClose={async () => {}}
        onCloseMany={async (keys, asked) => {
          calls.push([keys, [...asked]]);
          return [];
        }}
        choices={[]}
        onChoose={() => {}}
      />,
    );
    try {
      await interact(() =>
        chip(view.container, 'x:b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
      );
      await interact(() => rowNamed('Close all').click());
      expect(document.querySelector('[data-close-many-unsaved]')?.textContent).toContain(
        'This tab has unsaved changes: a.ts',
      );
      expect(document.querySelector('[data-close-many-words]')?.textContent).toContain(
        '1 of these 4 tabs is still working: dev',
      );
      await interact(() => must(document.querySelector<HTMLElement>('[data-close-many="all"]'), 'all').click());
      // The one yes covers the unsaved tab too, so its own panel does not ask again.
      expect(calls).toEqual([
        [
          ['x:a', 'x:d', 'x:b', 'x:c'],
          ['x:a', 'x:d'],
        ],
      ]);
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

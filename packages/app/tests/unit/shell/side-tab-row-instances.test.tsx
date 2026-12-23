import { describe, expect, it } from 'bun:test';
import { SideTabRow } from '../../../src/shell/side-tab-row.tsx';
import type { PhoneTab } from '../../../src/shell/ferret-workspace-model.ts';
import { interact, mount, must } from '../../support/dom.ts';

const TABS: readonly PhoneTab[] = [
  { key: 'chat', label: 'Chat' },
  { key: 'terminals.terminals:a', label: 'dev', opener: 'Kit', inUse: true },
  { key: 'terminals.terminals:b', label: 'build', state: 'ended' },
];
const row = (closed: string[], extra: { grid?: boolean } = {}) => (
  <SideTabRow
    rowId="r"
    tabs={TABS}
    active="chat"
    onSelect={() => {}}
    onClose={async key => {
      closed.push(key);
    }}
    choices={[]}
    onChoose={() => {}}
    {...extra}
  />
);
describe('instance tabs in the tab row', () => {
  it('says who opened a tab, that it is in use and that it ended', async () => {
    // Arrange
    const view = await mount(row([]));
    try {
      // Act
      const used = must(view.container.querySelector('[data-phone-chip="terminals.terminals:a"]'), 'used tab');
      const ended = must(view.container.querySelector('[data-phone-chip="terminals.terminals:b"]'), 'ended tab');
      // Assert
      expect(used.getAttribute('title')).toBe('dev · Working · Opened by Kit · in use');
      expect(used.querySelector('[data-tab-status="working"]')?.getAttribute('data-status-word')).toBe('Working');
      expect(used.getAttribute('aria-description')).toBe('Working · Opened by Kit · in use');
      expect(ended.getAttribute('title')).toBe('build · Ended · ended');
      expect(ended.querySelector('[data-tab-status="ended"]')?.getAttribute('data-status-word')).toBe('Ended');
    } finally {
      await view.unmount();
    }
  });
  it('✕ calls the close handler once, even when pressed twice before it finishes', async () => {
    // Arrange
    const closed: string[] = [];
    const view = await mount(row(closed));
    try {
      const button = must(
        view.container.querySelector<HTMLButtonElement>('[data-close-instance="terminals.terminals:a"]'),
        'close button',
      );
      // Act
      await interact(() => {
        button.click();
        button.click();
      });
      // Assert
      expect(closed).toEqual(['terminals.terminals:a']);
    } finally {
      await view.unmount();
    }
  });
  it('offers no tab grid on a desktop row, and never a ✕ on Chat', async () => {
    // Arrange / Act
    const view = await mount(row([]));
    try {
      // Assert
      expect(view.container.querySelector('[data-instance-grid-open]')).toBeNull();
      expect(view.container.querySelector('[data-close-instance="chat"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
describe('a tab a ferret just opened ("new"), on the phone, where the row may be scrolled away from it', () => {
  const FRESH: readonly PhoneTab[] = [
    { key: 'chat', label: 'Chat' },
    { key: 'browsers.browser:a', label: 'a page', status: 'new' },
    { key: 'browsers.browser:b', label: 'b page', status: 'new' },
  ];
  it('the grid button, always in view, says in words and with a dot how many are new; the row itself is never moved', async () => {
    // Arrange: nothing may scroll anything by itself
    const scrolled: string[] = [];
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Element.prototype.scrollIntoView = function (this: Element): void {
      scrolled.push(this.getAttribute('data-instance-pill') ?? '(other)');
    };
    const view = await mount(
      <SideTabRow rowId="r" tabs={FRESH} active="chat" onSelect={() => {}} choices={[]} onChoose={() => {}} grid />,
    );
    try {
      // Assert
      const button = must(view.container.querySelector('[data-instance-grid-open]'), 'grid button');
      expect(button.getAttribute('aria-label')).toBe('Show all 3 tabs, 2 new');
      expect(button.querySelector('[data-grid-new]')).not.toBeNull();
      expect(
        scrolled.every(key => key === 'chat'),
        'only the selected tab is kept in view; a new tab is never scrolled to',
      ).toBe(true);
    } finally {
      if (original === undefined) delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      else Object.defineProperty(Element.prototype, 'scrollIntoView', original);
      await view.unmount();
    }
  });
});

describe('the phone tab grid', () => {
  const open = async (closed: string[]) => {
    const view = await mount(row(closed, { grid: true }));
    const button = must(view.container.querySelector<HTMLButtonElement>('[data-instance-grid-open]'), 'grid button');
    await interact(() => button.click());
    return view;
  };
  it('counts the tabs on its button and lists one card per tab with its note', async () => {
    // Arrange / Act
    const view = await open([]);
    try {
      // Assert
      const button = must(view.container.querySelector('[data-instance-grid-open]'), 'grid button');
      expect(button.getAttribute('aria-label')).toBe('Show all 3 tabs');
      const cards = [...document.querySelectorAll('[data-instance-card]')];
      expect(cards.map(card => card.getAttribute('data-instance-card'))).toEqual(TABS.map(tab => tab.key));
      expect(cards[1]?.textContent).toContain('Opened by Kit');
      expect(cards[1]?.querySelector('[data-instance-status]')?.textContent).toBe('in use');
      expect(cards[2]?.hasAttribute('data-ended')).toBe(true);
    } finally {
      await view.unmount();
    }
  });
  it('a card ✕ closes that tab once; Chat has none', async () => {
    // Arrange
    const closed: string[] = [];
    const view = await open(closed);
    try {
      const close = must(
        document.querySelector<HTMLButtonElement>('[data-grid-close="terminals.terminals:b"]'),
        'card close',
      );
      // Act
      await interact(() => {
        close.click();
        close.click();
      });
      // Assert
      expect(closed).toEqual(['terminals.terminals:b']);
      expect(document.querySelector('[data-grid-close="chat"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
describe('the card tap and a refused close', () => {
  it('tapping a card selects that tab and puts the grid away', async () => {
    // Arrange
    const picked: string[] = [];
    const view = await mount(
      <SideTabRow
        rowId="r"
        tabs={TABS}
        active="chat"
        onSelect={key => picked.push(key)}
        choices={[]}
        onChoose={() => {}}
        grid
      />,
    );
    try {
      await interact(() =>
        must(view.container.querySelector<HTMLButtonElement>('[data-instance-grid-open]'), 'grid button').click(),
      );
      const card = must(document.querySelector('[data-instance-card="terminals.terminals:a"] button'), 'card');
      // Act
      await interact(() => (card as HTMLButtonElement).click());
      // Assert
      expect(picked).toEqual(['terminals.terminals:a']);
      expect(document.querySelector('[data-bottom-sheet="instance-tab-grid"]')?.getAttribute('aria-hidden')).toBe(
        'true',
      );
    } finally {
      await view.unmount();
    }
  });
  it('says why a ✕ was refused and keeps the tab', async () => {
    // Arrange
    const view = await mount(
      <SideTabRow
        rowId="r"
        tabs={TABS}
        active="chat"
        onSelect={() => {}}
        onClose={async () => {
          throw new Error('Kit is still using it');
        }}
        choices={[]}
        onChoose={() => {}}
      />,
    );
    try {
      // Act
      await interact(() =>
        must(
          view.container.querySelector<HTMLButtonElement>('[data-close-instance="terminals.terminals:a"]'),
          'close button',
        ).click(),
      );
      // Assert
      expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('Kit is still using it');
      expect(view.container.querySelector('[data-phone-chip="terminals.terminals:a"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

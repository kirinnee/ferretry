import { afterEach, describe, expect, test } from 'bun:test';
import { useEffect, useState } from 'react';
import { defineEvent } from '@ferretry/kernel/contract';
import { implementApp, type PanelIntent, type PanelProps } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { type BackgroundViewProps, provideToShell } from '../../../src/connect/provides.ts';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
import { useWorkspaceInstanceList } from '../../../src/shell/workspace-instances-context.tsx';
import { SidePaneToggle } from '../../../src/shell/side-pane-toggle.tsx';
import {
  announcePanelReveal,
  CARD_MODAL_ATTRIBUTE,
  revealDecision,
  usePanelRevealMark,
} from '../../../src/shell/panel-reveal.ts';
import { sidePaneOpen } from '../../../src/shell/side-pane-open.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * A PAGE THE AGENT OPENS SHOWS AT ONCE: the plugin's app-wide listener (`shell.background`) hears its event and announces it
 * (`announcePanelReveal`). The ferret page's workspace on screen switches to that panel with a `show-page` intent for the
 * page; any other ferret, a page with no workspace at all, and a phone with a sign-in card modal open, only get a mark.
 */

const PageChanged = defineEvent(
  'ferretpage.page-changed',
  z.strictObject({
    ferret: z.string(),
    page: z.string(),
    change: z.enum(['opened', 'closed', 'driving']),
  }),
);

/** The intents the stand-in Browser panel was handed, newest last. */
const intents: PanelIntent[] = [];

/** The pages the daemon has open, as the stand-in Browser panel reads them (the real one lists them from its own route). */
let openPages: readonly string[] = [];
const pageListeners = new Set<() => void>();
const openPage = (page: string): void => {
  if (openPages.includes(page)) return;
  openPages = [...openPages, page];
  for (const listener of pageListeners) listener();
};

/** Whether the stand-in listener announces quietly (a page a FERRET opened) or loudly (an ask on open). */
let quiet = false;

/** The plugin's listener: runs for the machine on every page, whatever is drawn. */
function Listener({ daemon, client }: BackgroundViewProps) {
  useEffect(
    () =>
      client.subscribe(PageChanged, event => {
        if (event.change === 'opened') {
          openPage(event.page);
          announcePanelReveal({
            daemon,
            ferret: event.ferret,
            panel: 'ferretpage.browser',
            page: event.page,
            ...(quiet ? { quiet: true } : {}),
          });
        }
      }),
    [daemon, client],
  );
  return null;
}

/** The Browser panel publishes each open page as an instance tab, as the real one does. */
function Browser({ intent }: PanelProps) {
  if (intent !== undefined && !intents.some(seen => seen.id === intent.id)) intents.push(intent);
  const [pages, setPages] = useState(openPages);
  useEffect(() => {
    const update = (): void => setPages(openPages);
    pageListeners.add(update);
    return () => {
      pageListeners.delete(update);
    };
  }, []);
  useWorkspaceInstanceList(
    'ferretpage.browser',
    pages.map(id => ({ id, label: id })),
    { select: () => {}, close: () => {} },
  );
  return <p data-testid="browser">browser</p>;
}

function Mark({ ferret }: { readonly ferret: string }) {
  return usePanelRevealMark('d1', ferret) ? <i data-testid={`mark-${ferret}`} /> : null;
}

/** The chat is drawn on every tab, so the marks (normally on the list's rows) are read from it. */
function Chat() {
  return (
    <div data-testid="chat">
      <SidePaneToggle daemon="d1" subject="zoe" />
      <Mark ferret="zoe" />
      <Mark ferret="kai" />
    </div>
  );
}

const manifest = manifestOf('ferretpage', {
  ui: {
    screens: [
      { id: 'page', path: 'page', nav: { label: 'Page', order: 1 } },
      { id: 'list', path: 'list', nav: { label: 'List', order: 2 } },
    ],
    panels: [
      { id: 'terminals', slot: 'ferret.side', order: 10 },
      { id: 'browser', slot: 'ferret.side', order: 20 },
    ],
  },
  data: { publishes: [PageChanged] },
});
const plugin = entryOf(
  manifest,
  provideToShell(
    implementApp(manifest, {
      build: () => ({
        screens: {
          page: () => <FerretWorkspace chat={<Chat />} daemon="d1" subject="zoe" />,
          // A page with no ferret workspace on it (the ferrets list): the rows are all there is.
          list: () => <Chat />,
        },
        panels: { terminals: () => <p data-testid="note">note</p>, browser: Browser },
      }),
    }),
    {
      background: { 'page-opened': Listener },
    },
  ),
);

const layout = () => {
  const storage = memoryStore();
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      nav: { style: 'list', items: ['page'] },
      side: { holds: 'panels' },
      phone: { nav: { side: 'bottom', items: ['page'] } },
      panels: { 'ferret.side': ['terminals', 'browser'] },
      'composer.tools': [],
    }),
  );
  return storage;
};

let view: Mounted | null = null;
/** happy-dom's own viewport switch: assigning `window.innerWidth` would break `setViewport` for every later file in the process. */
const setViewport = (width: number, height: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport(
    {
      width,
      height,
    },
  );
const wide = { width: window.innerWidth, height: window.innerHeight };
afterEach(async () => {
  setViewport(wide.width, wide.height);
  await view?.unmount();
  view = null;
  sidePaneOpen.set(false);
  document.documentElement.removeAttribute(CARD_MODAL_ATTRIBUTE);
  intents.length = 0;
  openPages = [];
  quiet = false;
});

const boot = async (viewport?: 'phone') => {
  // The workspace picks the phone's chips from the window's width, not from the shell's media query.
  if (viewport === 'phone') setViewport(390, 844);
  const app = await bootApp({
    surfaces: [plugin],
    machines: ['d1'],
    path: '/d/d1/page',
    storage: layout(),
    ...(viewport === undefined ? {} : { viewport }),
  });
  view = app.view;
  return app;
};
const hear = async (
  app: Awaited<ReturnType<typeof boot>>,
  ferret: string,
  page: string,
  change = 'opened',
): Promise<void> => {
  await interact(() => app.machine('d1').transport.emit({ name: PageChanged.name, payload: { ferret, page, change } }));
  await settle();
};
const onShow = (page: HTMLElement): string[] =>
  [...page.querySelectorAll('[data-ferret-side] [data-panel][data-phone-shown]')].map(
    node => node.getAttribute('data-panel') ?? '',
  );
const toggle = (page: HTMLElement): HTMLButtonElement => {
  const button = page.querySelector<HTMLButtonElement>('[data-side-toggle]');
  if (button === null) throw new Error('no side toggle');
  return button;
};

describe('the decision', () => {
  test('is show for the ferret on screen, mark for any other, mark on a phone while a card modal is open', () => {
    const base = { ferret: 'zoe', subject: 'zoe', phone: false, modalOpen: false };
    expect(revealDecision(base)).toBe('show');
    expect(revealDecision({ ...base, ferret: 'kai' })).toBe('mark');
    expect(revealDecision({ ...base, phone: true })).toBe('show');
    expect(revealDecision({ ...base, phone: true, modalOpen: true })).toBe('mark');
    expect(revealDecision({ ...base, modalOpen: true }), 'a wide screen keeps the modal beside the panel').toBe('show');
  });
});

describe('a page the agent opens', () => {
  test('on the ferret on screen: the column opens on the Browser panel, which is handed that page', async () => {
    const app = await boot();
    const page = app.view.container;
    await interact(() => toggle(page).click());
    await settle();
    expect(onShow(page), 'nothing is open yet, so the column shows none').toEqual([]);
    await hear(app, 'zoe', 'p7');
    expect(onShow(page)).toEqual(['ferretpage.browser']);
    expect(intents.at(-1)).toMatchObject({ action: 'show-page', target: 'p7' });
    expect(
      page.querySelector('[data-phone-chip="ferretpage.browser:p7"]')?.getAttribute('aria-selected'),
      'the opened page is the selected instance tab',
    ).toBe('true');
    expect(page.querySelector('[data-testid="mark-zoe"]')).toBeNull();
  });

  test('on a closed column: it opens', async () => {
    const app = await boot();
    const page = app.view.container;
    expect(page.querySelector('[data-ferret-side]')).toBeNull();
    await hear(app, 'zoe', 'p7');
    expect(onShow(page)).toEqual(['ferretpage.browser']);
  });

  test('a second page is a second request, so the panel selects it too', async () => {
    const app = await boot();
    await hear(app, 'zoe', 'p7');
    await hear(app, 'zoe', 'p8');
    expect(intents.map(each => each.target)).toEqual(['p7', 'p8']);
    expect(intents.at(-1)?.target).toBe('p8');
  });

  test('on another ferret: nothing switches, and that ferret is marked', async () => {
    const app = await boot();
    const page = app.view.container;
    await interact(() => toggle(page).click());
    await settle();
    await hear(app, 'kai', 'p1');
    expect(onShow(page), 'nothing is open yet, so the column shows none').toEqual([]);
    expect(intents).toEqual([]);
    expect(page.querySelector('[data-testid="mark-kai"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="mark-zoe"]')).toBeNull();
  });

  test('another kind of change does not ask for the panel', async () => {
    const app = await boot();
    await hear(app, 'zoe', 'p7', 'driving');
    expect(app.view.container.querySelector('[data-ferret-side]')).toBeNull();
  });
});

describe('on the phone', () => {
  test('the Browser chip comes on screen', async () => {
    const app = await boot('phone');
    const page = app.view.container;
    expect(page.querySelector('[data-phone-workspace]')?.getAttribute('data-phone-tab')).toBe('chat');
    await hear(app, 'zoe', 'p7');
    expect(page.querySelector('[data-phone-workspace]')?.getAttribute('data-phone-tab')).toBe('ferretpage.browser');
    expect(intents.at(-1)).toMatchObject({ action: 'show-page', target: 'p7' });
  });

  test('with a sign-in card modal open it does not move: the ferret is marked instead, and the mark clears once the panel is seen', async () => {
    const app = await boot('phone');
    const page = app.view.container;
    document.documentElement.setAttribute(CARD_MODAL_ATTRIBUTE, 'open');
    await hear(app, 'zoe', 'p7');
    expect(page.querySelector('[data-phone-workspace]')?.getAttribute('data-phone-tab')).toBe('chat');
    expect(intents).toEqual([]);
    expect(page.querySelector('[data-testid="mark-zoe"]')).not.toBeNull();
    document.documentElement.removeAttribute(CARD_MODAL_ATTRIBUTE);
    await interact(() => page.querySelector<HTMLButtonElement>('[data-phone-chip="ferretpage.browser:p7"]')?.click());
    await settle();
    expect(page.querySelector('[data-testid="mark-zoe"]')).toBeNull();
  });
});

describe('on a page with no ferret workspace (the ferrets list)', () => {
  const bootList = async () => {
    const app = await bootApp({
      surfaces: [plugin],
      machines: ['d1'],
      path: '/d/d1/list',
      storage: layout(),
    });
    view = app.view;
    return app;
  };

  test('a page the agent opens still gives its ferret the dot, with no chat open to hear it', async () => {
    const app = await bootList();
    const page = app.view.container;
    expect(page.querySelector('[data-ferret-side]')).toBeNull();
    expect(page.querySelector('[data-testid="mark-zoe"]')).toBeNull();
    await hear(app, 'zoe', 'p7');
    expect(page.querySelector('[data-testid="mark-zoe"]')).not.toBeNull();
    expect(intents).toEqual([]);
  });
});

describe('a page a ferret opens (quiet): it stays behind', () => {
  const activeLabel = (): string => (document.activeElement as HTMLElement | null)?.getAttribute('aria-label') ?? '';

  test('on the ferret on screen with the column open on another panel: nothing switches, nothing takes the focus, the row is marked', async () => {
    quiet = true;
    const app = await boot();
    const page = app.view.container;
    await interact(() => toggle(page).click());
    await settle();
    const before = { shown: onShow(page), focus: document.activeElement };
    await hear(app, 'zoe', 'p7');
    expect(onShow(page)).toEqual(before.shown);
    expect(document.activeElement).toBe(before.focus);
    expect(intents).toEqual([]);
    expect(page.querySelector('[data-testid="mark-zoe"]')).not.toBeNull();
  });

  test('on a closed column: it stays closed, and the toggle says in words that a ferret opened a page', async () => {
    quiet = true;
    const app = await boot();
    const page = app.view.container;
    expect(page.querySelector('[data-ferret-side]')).toBeNull();
    await hear(app, 'zoe', 'p7');
    expect(page.querySelector('[data-ferret-side]')).toBeNull();
    expect(intents).toEqual([]);
    expect(toggle(page).getAttribute('aria-label')).toBe('Show side panels, a ferret opened a page');
    expect(page.querySelector('[data-side-toggle-new]')?.textContent).toBe('New');
    expect(activeLabel()).not.toBe('Show side panels, a ferret opened a page');
  });

  test('on a phone: the chip row stays on the chat, and the chat is not switched away from', async () => {
    quiet = true;
    const app = await boot('phone');
    const page = app.view.container;
    await hear(app, 'zoe', 'p7');
    expect(page.querySelector('[data-phone-workspace]')?.getAttribute('data-phone-tab')).toBe('chat');
    expect(intents).toEqual([]);
    expect(page.querySelector('[data-testid="mark-zoe"]')).not.toBeNull();
  });

  test('another ferret is marked as before, and the Browser panel on screen needs no mark', async () => {
    quiet = true;
    const app = await boot();
    const page = app.view.container;
    await hear(app, 'kai', 'p1');
    expect(page.querySelector('[data-testid="mark-kai"]')).not.toBeNull();
    // The person opens the column on the Browser panel (a page tab is its instance), then another page opens.
    await hear(app, 'zoe', 'p7');
    await interact(() => toggle(page).click());
    await settle();
    await interact(() => page.querySelector<HTMLButtonElement>('[data-phone-chip="ferretpage.browser:p7"]')?.click());
    await settle();
    expect(page.querySelector('[data-testid="mark-zoe"]'), 'looking at the panel clears the dot').toBeNull();
    await hear(app, 'zoe', 'p8');
    expect(page.querySelector('[data-testid="mark-zoe"]'), 'the panel is on screen: nothing to mark').toBeNull();
    expect(
      intents.map(each => each.target),
      'and never asked to select the new page',
    ).toEqual([]);
  });

  test('a question asked on open is not quiet: the page comes to the front as it did', async () => {
    quiet = false;
    const app = await boot();
    const page = app.view.container;
    await hear(app, 'zoe', 'p7');
    expect(onShow(page)).toEqual(['ferretpage.browser']);
    expect(intents.at(-1)).toMatchObject({ action: 'show-page', target: 'p7' });
  });
});

describe('a quiet mark that has nothing left to point at', () => {
  test('is taken back by a clear, and a clear shows, switches and marks nothing', async () => {
    quiet = true;
    const app = await boot();
    const page = app.view.container;
    await hear(app, 'kai', 'p1');
    expect(page.querySelector('[data-testid="mark-kai"]')).not.toBeNull();
    await interact(() =>
      announcePanelReveal({ daemon: 'd1', ferret: 'kai', panel: 'ferretpage.browser', clear: true }),
    );
    await settle();
    expect(page.querySelector('[data-testid="mark-kai"]')).toBeNull();
    expect(intents).toEqual([]);
  });

  test('the closed column’s pill goes with it', async () => {
    quiet = true;
    const app = await boot();
    const page = app.view.container;
    await hear(app, 'zoe', 'p7');
    expect(page.querySelector('[data-side-toggle-new]')).not.toBeNull();
    await interact(() =>
      announcePanelReveal({ daemon: 'd1', ferret: 'zoe', panel: 'ferretpage.browser', clear: true }),
    );
    await settle();
    expect(page.querySelector('[data-side-toggle-new]')).toBeNull();
    expect(page.querySelector('[data-testid="mark-zoe"]')).toBeNull();
  });
});

describe('the one key that sets a quiet mark and clears it', () => {
  test('on the wide page: choosing the page’s own tab (its key is `<panel>:<page>`) takes the row mark and the closed-column pill away', async () => {
    quiet = true;
    const app = await boot();
    const page = app.view.container;
    await interact(() => toggle(page).click());
    await settle();
    await hear(app, 'zoe', 'p7');
    expect(page.querySelector('[data-testid="mark-zoe"]'), 'set under the panel key').not.toBeNull();
    await interact(() => page.querySelector<HTMLButtonElement>('[data-phone-chip="ferretpage.browser:p7"]')?.click());
    await settle();
    expect(
      page.querySelector('[data-testid="mark-zoe"]'),
      'cleared by the same key, read off the page’s own tab',
    ).toBeNull();
  });
});

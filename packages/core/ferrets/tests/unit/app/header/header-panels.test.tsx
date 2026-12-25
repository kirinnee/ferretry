import { afterEach, describe, expect, it } from 'bun:test';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ComponentType } from 'react';
import { forgetPageLines, pageSays, RouterProvider, ShellContext } from '@ferretry/app/testing';
import { pageLines } from '@ferretry/app/ui';
import { ActionsPanel } from '../../../../app/features/header/actions-panel.tsx';
import { FerretLifecycle, FerretStatus } from '../../../../app/features/header/status-panel.tsx';
import { movePath } from '../../../../app/features/header/header-paths.ts';
import { createActionsPanel, createNamePanel, createStatusPanel } from '../../../../app/views/header.tsx';
import type { LiveFerretsClient } from '../../../../app/lib/client.ts';
import type { FerretSummary } from '../../../../contract/index.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { ferretSummary } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetPageLines();
});

class Refused extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

interface Harness {
  readonly client: LiveFerretsClient;
  readonly calls: Array<{ route: string; body: unknown }>;
  ferret: FerretSummary;
  /** Routes that refuse, by key. */
  readonly refuse: Map<string, Error>;
  /** What `GET /v1/grants` answers; none: the ferret (which is no grants view, so the grant reads as unreadable and every button stays). */
  grants: unknown;
  /** Fires `ferrets.changed` for a ferret. */
  readonly announce: (ferret: string) => void;
}

const harness = (ferret: FerretSummary): Harness => {
  const listeners: Array<(payload: { ferret: string }) => void> = [];
  const state: Harness = {
    calls: [],
    ferret,
    grants: undefined,
    refuse: new Map(),
    announce: id => {
      for (const listener of listeners) listener({ ferret: id });
    },
    client: {
      call: async <Answer = unknown>(route: string, init?: { body?: unknown }): Promise<Answer> => {
        state.calls.push({ route, body: init?.body });
        const refusal = state.refuse.get(route);
        if (refusal !== undefined) throw refusal;
        if (route === 'GET /v1/grants' && state.grants !== undefined) return state.grants as Answer;
        return state.ferret as Answer;
      },
      subscribe: ((_event: unknown, listener: (payload: { ferret: string }) => void) => {
        listeners.push(listener);
        return () => undefined;
      }) as never,
    },
  };
  return state;
};

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const click = async (root: ParentNode, selector: string): Promise<void> => {
  await interact(() => must(root.querySelector<HTMLElement>(selector), selector).click());
  await settle();
};

const GET = 'GET /v1/ferrets/:ferretId';

describe('the name and status panels', () => {
  it('draw the task alone (the callsign is in Info and the tooltip) and the state as a shape and a word', async () => {
    const h = harness(ferretSummary('a1', { name: 'hadi', title: 'Fix the sign-in', state: 'working' }));
    const Name = createNamePanel(h.client) as ComponentType<PanelProps>;
    const Status = createStatusPanel(h.client) as ComponentType<PanelProps>;
    mounted = await mount(
      <>
        <Name subject="a1" />
        <Status subject="a1" />
      </>,
    );
    await settle();
    const root = mounted.container;
    expect(root.querySelector('h1')?.textContent).toBe('Fix the sign-in');
    expect(root.querySelector('[data-ferret-callsign]')).toBeNull();
    expect(root.querySelector('[data-ferret-name]')?.textContent).toBe('Fix the sign-in');
    expect(root.querySelector('[data-ferret-name]')?.getAttribute('title')).toBe('Fix the sign-in — Hadi');
    expect(root.querySelector('.fy-ferret-status__word')?.textContent).toBe('working');
    expect(root.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('active — working');
    expect(h.calls.every(call => call.route === GET || call.route === 'GET /v1/grants')).toBe(true);
  });

  it('on a phone draw the "Your turn" word once, and leave every other word to screen readers', async () => {
    const wordOf = (root: ParentNode): Element | null => root.querySelector('[data-ferret-status] > span:last-child');
    const idle = harness(ferretSummary('a1', { state: 'idle' }));
    mounted = await mount(<FerretStatus compact={true} ferret={idle.ferret} />);
    expect(wordOf(mounted.container)?.textContent).toBe('your turn');
    expect(wordOf(mounted.container)?.className).toBe('fy-ferret-status__word');
    expect(mounted.container.textContent?.match(/your turn/g)).toHaveLength(1);
    await mounted.unmount();
    const working = harness(ferretSummary('a1', { state: 'working' }));
    mounted = await mount(<FerretStatus compact={true} ferret={working.ferret} />);
    expect(wordOf(mounted.container)?.className).toBe('sr-only');
    await mounted.unmount();
    mounted = await mount(<FerretStatus compact={false} ferret={working.ferret} />);
    expect(wordOf(mounted.container)?.className).toBe('fy-ferret-status__word');
  });

  it('say how to start and stop beside the state: Resume when stopped, Stop (asked twice) when running', async () => {
    const h = harness(ferretSummary('a1', { state: 'stopped' }));
    const Status = createStatusPanel(h.client) as ComponentType<PanelProps>;
    mounted = await mount(<Status subject="a1" />);
    await settle();
    const root = mounted.container;
    expect(root.querySelector('[data-ferret-stop]')).toBeNull();
    await click(root, '[data-ferret-start]');
    expect(h.calls.map(call => call.route)).toContain('POST /v1/ferrets/:ferretId/resume');
    h.ferret = ferretSummary('a1', { state: 'working' });
    h.announce('a1');
    await settle();
    expect(root.querySelector('[data-ferret-start]')).toBeNull();
    await click(root, '[data-ferret-stop]');
    expect(h.calls.map(call => call.route)).not.toContain('POST /v1/ferrets/:ferretId/stop');
    await click(root, '[data-ferret-stop-confirm]');
    expect(h.calls.map(call => call.route)).toContain('POST /v1/ferrets/:ferretId/stop');
  });

  it('offer neither Resume nor Stop to a LIMITED device (it reads and chats), and keep both for a full one', async () => {
    const grants = (configure: boolean) => ({
      capabilities: [
        { capability: 'fleet', configure, configureRefusal: configure ? 'granted' : 'device-not-granted' },
      ],
    });
    for (const configure of [false, true]) {
      for (const [state, selector] of [
        ['stopped', '[data-ferret-start]'],
        ['working', '[data-ferret-stop]'],
      ] as const) {
        const h = harness(ferretSummary('a1', { state }));
        h.grants = grants(configure);
        const Status = createStatusPanel(h.client) as ComponentType<PanelProps>;
        mounted = await mount(<Status subject="a1" />);
        await settle();
        expect(mounted.container.querySelector(selector) === null).toBe(!configure);
        await mounted.unmount();
        mounted = undefined;
      }
    }
  });

  it('on a phone keep Resume but leave Stop to the menu (one toolbar line has no room for two buttons)', async () => {
    const stopped = harness(ferretSummary('a1', { state: 'stopped' }));
    mounted = await mount(
      <FerretLifecycle client={stopped.client} compact={true} ferret={stopped.ferret} reload={async () => undefined} />,
    );
    expect(mounted.container.querySelector('[data-ferret-start]')).not.toBeNull();
    await mounted.unmount();
    const running = harness(ferretSummary('a1', { state: 'working' }));
    mounted = await mount(
      <FerretLifecycle client={running.client} compact={true} ferret={running.ferret} reload={async () => undefined} />,
    );
    expect(mounted.container.querySelector('[data-ferret-lifecycle]')).toBeNull();
  });

  it('say a refused Resume in words, on the page', async () => {
    const h = harness(ferretSummary('a1', { state: 'stopped' }));
    h.refuse.set('POST /v1/ferrets/:ferretId/resume', new Refused('not now', 409, 'conflict'));
    const Status = createStatusPanel(h.client) as ComponentType<PanelProps>;
    mounted = await mount(<Status subject="a1" />);
    await settle();
    await click(mounted.container, '[data-ferret-start]');
    expect(pageSays('refused')).toEqual([expect.stringMatching(/ was not resumed: not now$/u)]);

    // The next try takes the old refusal back, whichever of the two places it was said from.
    h.refuse.clear();
    await click(mounted.container, '[data-ferret-start]');
    expect(pageSays('refused')).toEqual([]);
  });

  it('draw nothing when the ferret cannot be read, and read again when the daemon says it changed', async () => {
    const h = harness(ferretSummary('a1', { title: 'Before' }));
    h.refuse.set(GET, new Refused('no such ferret', 404, 'not-found'));
    const Name = createNamePanel(h.client) as ComponentType<PanelProps>;
    mounted = await mount(<Name subject="a1" />);
    await settle();
    expect(mounted.container.querySelector('h1')).toBeNull();
    h.refuse.delete(GET);
    h.ferret = ferretSummary('a1', { title: 'After' });
    h.announce('somebody-else');
    await settle();
    expect(mounted.container.querySelector('h1')).toBeNull();
    h.announce('a1');
    await settle();
    expect(mounted.container.querySelector('h1')?.textContent).toBe('After');
  });
});

describe('the actions panel', () => {
  const open = async (h: Harness, props: Partial<Parameters<typeof ActionsPanel>[0]> = {}): Promise<HTMLElement> => {
    mounted = await mount(
      <RouterProvider>
        <ActionsPanel client={h.client} subject="a1" {...props} />
      </RouterProvider>,
    );
    await settle();
    // The rows are in the ferret's one menu already: there is no button of the panel's own to open.
    return mounted.container;
  };
  const writes = (h: Harness): string[] =>
    h.calls.filter(call => call.route !== GET && call.route !== 'GET /v1/grants').map(call => call.route);

  it('stops a ferret only after the in-menu confirm, then reads the ferret again', async () => {
    const h = harness(ferretSummary('a1', { name: 'hadi' }));
    const root = await open(h);
    await click(root, '[data-ferret-action-item="stop"]');
    expect(writes(h)).toEqual([]);
    expect(root.textContent).toContain('Stop Hadi?');
    const before = h.calls.length;
    await click(root, '[data-menu-confirm-yes]');
    expect(writes(h)).toEqual(['POST /v1/ferrets/:ferretId/stop']);
    expect(h.calls.slice(before).some(call => call.route === GET)).toBe(true);
  });

  it('says a refusal in words and changes nothing, so a device that may not stop a ferret is told so', async () => {
    const h = harness(ferretSummary('a1', { name: 'hadi' }));
    h.refuse.set('POST /v1/ferrets/:ferretId/stop', new Refused('only the owner may stop a ferret', 403, 'forbidden'));
    const root = await open(h);
    await click(root, '[data-ferret-action-item="stop"]');
    await click(root, '[data-menu-confirm-yes]');
    expect(pageSays('refused')).toEqual(['Hadi was not stopped: only the owner may stop a ferret']);
  });

  it('offers Resume on a stopped ferret, in the list and as the action, and not Stop or Restart', async () => {
    const h = harness(ferretSummary('a1', { state: 'stopped' }));
    const root = await open(h);
    expect(root.querySelector('[data-ferret-resume]')).not.toBeNull();
    expect(root.querySelector('[data-ferret-action-item="resume"]')).not.toBeNull();
    expect(root.querySelector('[data-ferret-action-item="stop"]')).toBeNull();
    expect(root.querySelector('[data-ferret-action-item="restart"]')).toBeNull();
    await click(root, '[data-ferret-resume]');
    expect(writes(h)).toEqual(['POST /v1/ferrets/:ferretId/resume']);
  });

  it('offers a read-only connection nothing but Copy ferret id', async () => {
    const h = harness(ferretSummary('a1', { state: 'stopped' }));
    const root = await open(h, { canControl: false });
    const rows = [...root.querySelectorAll('[data-ferret-action-item]')].map(row =>
      row.getAttribute('data-ferret-action-item'),
    );
    expect(rows).toEqual(['copy-id']);
    expect(root.querySelector('[data-ferret-resume]')).toBeNull();
  });

  it('renames through the form with only what changed', async () => {
    const h = harness(ferretSummary('a1', { name: 'hadi', title: 'Fix the gate' }));
    const root = await open(h);
    await click(root, '[data-ferret-action-item="rename"]');
    const inputs = [...root.querySelectorAll<HTMLInputElement>('.fy-action-form__field input')];
    await interact(() => {
      const field = must(inputs[1], 'the task input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'Fix the other gate');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() =>
      must(root.querySelector('form'), 'the form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    );
    await settle();
    const rename = h.calls.find(call => call.route === 'POST /v1/ferrets/:ferretId/rename');
    expect(rename?.body).toEqual({ title: 'Fix the other gate' });
  });

  it('holds a restart the daemon paused, and Start fresh is a separate deliberate press', async () => {
    const h = harness(ferretSummary('a1', { name: 'hadi', runtime: 'nero' }));
    h.refuse.set(
      'POST /v1/ferrets/:ferretId/move',
      new Refused('There is no recorded conversation to resume.', 409, 'conversation_unresumable'),
    );
    const root = await open(h);
    await click(root, '[data-ferret-action-item="restart"]');
    await click(root, '[data-menu-confirm-yes]');
    expect(root.querySelector('[data-restart-unresumable]')).not.toBeNull();
    expect(root.textContent).toContain('There is no recorded conversation to resume.');
    expect(h.calls.filter(call => call.route.endsWith('/move'))).toHaveLength(1);
    h.refuse.clear();
    await click(root, '[data-restart-refusal-anyway]');
    const moves = h.calls.filter(call => call.route.endsWith('/move'));
    expect(moves).toHaveLength(2);
    expect((moves[1]?.body as { conversation?: string } | undefined)?.conversation).toBe('fresh');
    expect(root.querySelector('[data-restart-unresumable]')).toBeNull();
  });

  it('opens the move page of this daemon for Move to another login', async () => {
    const h = harness(ferretSummary('a1', { runtime: 'nero' }));
    window.history.pushState(null, '', '/d/dm1');
    const root = await open(h);
    await click(root, '[data-ferret-action-item="move-login"]');
    expect(window.location.pathname).toBe('/d/dm1/ferrets/a1/move');
    expect(movePath('dm1', 'a b')).toBe('/d/dm1/ferrets/a%20b/move');
  });

  it('says so, instead of going nowhere, when the page has no daemon', async () => {
    const h = harness(ferretSummary('a1', { runtime: 'nero' }));
    window.history.pushState(null, '', '/');
    const root = await open(h);
    await click(root, '[data-ferret-action-item="move-login"]');
    expect(window.location.pathname).toBe('/');
    expect(pageSays('refused').join()).toContain('no daemon');
  });
});

describe('the actions panel as the ferret menu mounts it', () => {
  // The panel keeps the rows other plugins offered (each `run` closes over the ferret it was offered for) and the open
  // form in one state, and a slot hands the same mounted panel a new `subject` when the ferret changes: keying the panel
  // by the ferret is what drops all of it. What the last ferret answered is the page's, and names it.
  it('starts afresh on another ferret, so nothing opened or offered for the last one stays', async () => {
    const h = harness(ferretSummary('a1', { name: 'hadi' }));
    const Panel = createActionsPanel(h.client) as ComponentType<PanelProps>;
    const view = (subject: string) => (
      <RouterProvider>
        <Panel subject={subject} />
      </RouterProvider>
    );
    mounted = await mount(view('a1'));
    await settle();
    const root = mounted.container;
    await click(root, '[data-ferret-action-item="rename"]');
    expect(document.body.textContent).toContain('Rename Hadi');

    h.ferret = ferretSummary('a2', { name: 'nero' });
    await mounted.render(view('a2'));
    await settle();
    expect(document.body.textContent).not.toContain('Rename Hadi');
    expect(root.querySelector('[data-ferret-actions-menu]')).not.toBeNull();
    expect(root.querySelector('[data-ferret-actions-trigger]')).toBeNull();
  });
});

describe('rows a plugin adds to a ferret’s menu (menu target "ferret")', () => {
  const plugin = (on: 'ferret' | 'task') => ({
    entry: { id: 'notes', state: 'running', version: '1', origin: 'built-in' },
    resolution: { kind: 'fetched', hash: 'h', code: 'x', from: 'daemon' },
    described: { title: 'notes', panels: [], hooks: { contextMenus: [{ id: 'mark', on, label: 'Mark this ferret' }] } },
  });
  const shellFor = (on: 'ferret' | 'task', selected: unknown[]) =>
    ({
      runtime: {
        hooks: {
          available: () => true,
          select: (...args: unknown[]) => void selected.push(args),
          subscribe: () => () => undefined,
          version: () => 0,
        },
        loading: {
          subscribe: () => () => undefined,
          version: () => 0,
          plugins: () => [plugin(on)],
          slotOpen: () => false,
        },
        appHook: () => undefined,
        surfaces: [],
        subscribe: () => () => undefined,
        linkProvision: () => undefined,
      },
      plan: { panels: () => [] },
      views: { screens: new Map() },
    }) as never;
  const openWith = async (on: 'ferret' | 'task', selected: unknown[]): Promise<HTMLElement> => {
    window.history.pushState(null, '', '/d/dm1');
    const h = harness(ferretSummary('a1', { name: 'hadi' }));
    mounted = await mount(
      <ShellContext.Provider value={shellFor(on, selected)}>
        <RouterProvider>
          <ActionsPanel client={h.client} subject="a1" />
        </RouterProvider>
      </ShellContext.Provider>,
    );
    await settle();
    return mounted.container;
  };

  it('draws them under the app’s own "From plugins" heading, with the plugin on the row, and a click names only the ferret', async () => {
    const selected: unknown[] = [];
    const root = await openWith('ferret', selected);
    const row = must(
      root.querySelector<HTMLElement>('[data-ferret-action-item="plugin:notes:mark"]'),
      'the plugin row',
    );
    expect(row.textContent).toContain('Mark this ferret');
    expect(row.textContent).toContain('notes');
    expect(root.textContent).toContain('From plugins');
    await click(root, '[data-ferret-action-item="plugin:notes:mark"]');
    expect(selected).toEqual([['dm1', 'notes', 'mark', 'a1']]);
  });

  it('a row meant for another menu (task) is not drawn here', async () => {
    const root = await openWith('task', []);
    expect(root.querySelector('[data-ferret-action-item^="plugin:"]')).toBeNull();
    expect(root.textContent).not.toContain('From plugins');
  });
});

describe('the actions panel while the ferret cannot be read again', () => {
  it('keeps an open form with the words typed in it, and says a refusal that comes after the form was put away', async () => {
    const h = harness(ferretSummary('a1', { name: 'hadi', title: 'Paint the fence' }));
    let changed: (change: unknown) => void = () => undefined;
    let refuse: (reason: Error) => void = () => undefined;
    const call = h.client.call.bind(h.client) as (route: string, init?: unknown) => Promise<unknown>;
    const client = {
      ...h.client,
      call: (route: string, init?: unknown) =>
        route.endsWith('/rename') ? new Promise((_, reject) => (refuse = reject)) : call(route, init),
      subscribe: (_event: unknown, listener: (change: unknown) => void) => {
        changed = listener;
        return () => undefined;
      },
    } as unknown as typeof h.client;
    const Panel = createActionsPanel(client) as ComponentType<PanelProps>;
    const open = async () => {
      mounted = await mount(
        <RouterProvider>
          <Panel subject="a1" />
        </RouterProvider>,
      );
      await settle();
      await click(mounted.container, '[data-ferret-action-item="rename"]');
    };
    const field = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('input[maxlength="120"]');
    const type = () =>
      interact(() => {
        const input = must(field(), 'the task field');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Paint the gate');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    const submit = () =>
      interact(() =>
        must(field()?.closest('form') ?? null, 'the form').dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        ),
      );
    await open();
    await type();
    h.refuse.set(GET, new Refused('no answer', 503, 'unavailable'));
    await interact(() => changed({ ferret: 'a1' }));
    await settle();
    expect(field()?.value).toBe('Paint the gate');

    await submit();
    await mounted?.unmount();
    mounted = undefined;
    refuse(new Error('the daemon said no'));
    await settle();
    expect(pageSays('refused')).toEqual(['Hadi was not renamed: the daemon said no']);

    // Tried again, the old refusal is no longer true.
    h.refuse.clear();
    await open();
    await type();
    await submit();
    expect(pageSays('refused')).toEqual([]);
  });

  it('names a ferret for the controls that know only its id', async () => {
    const h = harness(ferretSummary('a1', { name: 'hadi', title: 'Paint the fence' }));
    const Name = createNamePanel(h.client) as ComponentType<PanelProps>;
    mounted = await mount(<Name subject="a1" />);
    await settle();
    pageLines.say(
      { daemon: undefined, ferret: 'a1', act: 'pack-mode' },
      { kind: 'answer', says: ': Pack mode is off.' },
    );
    expect(pageSays()).toEqual(['Hadi: Pack mode is off.']);
  });
});

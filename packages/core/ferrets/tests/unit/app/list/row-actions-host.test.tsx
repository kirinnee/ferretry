import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { PanelSlot } from '@ferretry/app';
import { forgetPageLines, pageSays, RouterProvider } from '@ferretry/app/testing';
import { pageLines } from '@ferretry/app/ui';
import { ACTIONS_ROW_SLOT, type ActionsRowOffer, type ActionsRowSlotProps } from '@ferretry/core-ferrets/contract';
import type { ReactElement } from 'react';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { ActionsPanel } from '../../../../app/features/header/actions-panel.tsx';
import { DetailedFailure } from '../../../../app/features/header/ferret-operations.ts';
import { ContextActionsMenu } from '../../../../app/features/list/context-actions-menu.tsx';
import {
  FerretRowActionsHost,
  type FerretRowActionsHostProps,
} from '../../../../app/features/list/row-actions-host.tsx';
import type { LiveFerretsClient } from '../../../../app/lib/client.ts';
import type { FerretSummary } from '../../../../contract/index.ts';
import { ferretSummary } from '../header/support.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { render, run, runAsync } from '../support/react.ts';

let mounted: Mounted | undefined;
let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  renderer = undefined;
  forgetPageLines();
});
beforeEach(() => window.history.pushState(null, '', '/d/dm1'));

const STOP = 'POST /v1/ferrets/:ferretId/stop';

interface Harness {
  readonly client: LiveFerretsClient;
  readonly calls: string[];
  readonly refuse: Map<string, Error>;
  /** What a route answers when it does not refuse. */
  readonly answers: Map<string, unknown>;
  readonly bodies: unknown[];
}

const harness = (): Harness => {
  const state: Harness = {
    calls: [],
    refuse: new Map(),
    answers: new Map(),
    bodies: [],
    client: {
      call: async <Answer = unknown>(route: string, init?: { body?: unknown }): Promise<Answer> => {
        // The app's own grant read (a limited device is offered neither Stop nor Resume) is not a ferret call: it is unreadable here, so every action stays.
        if (route === 'GET /v1/grants') throw Object.assign(new Error('not served here'), { status: 404 });
        state.calls.push(route);
        state.bodies.push(init?.body);
        const refusal = state.refuse.get(route);
        if (refusal !== undefined) throw refusal;
        return state.answers.get(route) as Answer;
      },
    },
  };
  return state;
};

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const ferretA: FerretSummary = ferretSummary('a1', { name: 'hadi' });
const ferretB: FerretSummary = ferretSummary('b2', { name: 'marin' });

const hostProps = (h: Harness, overrides: Partial<FerretRowActionsHostProps> = {}): FerretRowActionsHostProps => ({
  client: h.client,
  ferret: ferretA,
  anchor: { x: 40, y: 50 },
  touch: false,
  open: true,
  onClose: () => undefined,
  ...overrides,
});

const inRouter = (element: ReactElement): ReactElement => <RouterProvider>{element}</RouterProvider>;

const mountHost = async (props: FerretRowActionsHostProps): Promise<HTMLElement> => {
  mounted = await mount(inRouter(<FerretRowActionsHost {...props} />));
  await settle();
  return mounted.container;
};

const items = (root: ParentNode): string[] =>
  [...root.querySelectorAll('[data-ferret-action-item]')].map(
    item => item.getAttribute('data-ferret-action-item') ?? '',
  );

const click = async (root: ParentNode, selector: string): Promise<void> => {
  await interact(() => must(root.querySelector<HTMLElement>(selector), selector).click());
  await settle();
};

// ─── the slot, read without a shell: the host is rendered as a tree and the PanelSlot it mounts is read for its props ──

const slotOf = (tree: ReactTestRenderer): ReactTestInstance => tree.root.findByType(PanelSlot);
const offeredTo = (tree: ReactTestRenderer): ActionsRowSlotProps => slotOf(tree).props.props as ActionsRowSlotProps;
const rowItems = (tree: ReactTestRenderer): string[] =>
  tree.root
    .findAll(node => typeof node.type === 'string' && node.props['data-ferret-action-item'] !== undefined)
    .map(node => String(node.props['data-ferret-action-item']));

const runRow = (id: string, ran: string[]): ActionsRowOffer => ({
  kind: 'run',
  id,
  label: `Do ${id}`,
  group: 'ferret',
  order: 50,
  run: () => {
    ran.push(id);
  },
});
const confirmRow = (id: string, ran: string[]): ActionsRowOffer => ({
  kind: 'confirm',
  id,
  label: `Wipe ${id}`,
  group: 'danger',
  order: 50,
  question: `Wipe ${id}?`,
  consequence: 'It cannot be undone.',
  confirmLabel: `Wipe ${id}`,
  danger: true,
  run: () => {
    ran.push(id);
  },
});

describe('the row actions host', () => {
  it('the row menu mounts ferrets.actions-row for the pressed ferret and draws an offered row', async () => {
    const h = harness();
    renderer = render(inRouter(<FerretRowActionsHost {...hostProps(h)} />));
    const slot = slotOf(renderer);
    expect(slot.props.slot).toBe(ACTIONS_ROW_SLOT);
    expect(slot.props.daemon).toBe('dm1');
    expect(offeredTo(renderer)).toMatchObject({ ferret: 'a1', name: 'Hadi', canControl: true });

    const ran: string[] = [];
    run(() => offeredTo(renderer as ReactTestRenderer).offer('mcp-add', runRow('mcp-add', ran)));
    run(() => offeredTo(renderer as ReactTestRenderer).offer('wipe', confirmRow('wipe', ran)));
    expect(rowItems(renderer)).toContain('mcp-add');
    expect(rowItems(renderer)).toContain('wipe');

    const doIt = renderer.root.findByProps({ 'data-ferret-action-item': 'mcp-add' });
    await runAsync(async () => doIt.props.onClick());
    expect(ran).toEqual(['mcp-add']);

    run(() => renderer?.root.findByProps({ 'data-ferret-action-item': 'wipe' }).props.onClick());
    const confirm = renderer.root.findByProps({ 'data-menu-confirm': 'wipe' });
    expect(confirm.props['aria-label']).toBe('Wipe wipe?');
    expect(ran).toEqual(['mcp-add']);
    await runAsync(async () => renderer?.root.findByProps({ 'data-menu-confirm-yes': '' }).props.onClick());
    expect(ran).toEqual(['mcp-add', 'wipe']);

    run(() => offeredTo(renderer as ReactTestRenderer).offer('mcp-add', null));
    expect(rowItems(renderer)).not.toContain('mcp-add');
  });

  it('hands a plugin row the page\u2019s line: what it notifies is said there', () => {
    const h = harness();
    renderer = render(inRouter(<FerretRowActionsHost {...hostProps(h)} />));
    run(() => offeredTo(renderer as ReactTestRenderer).notify?.('Could not load the thing.'));
    expect(pageSays()).toEqual(['Hadi: Could not load the thing.']);
  });

  it('the header\u2019s Actions panel hands a plugin row a toast too (its own is drawn on the floating surface)', async () => {
    const headerClient: LiveFerretsClient = {
      call: async <Answer = unknown>(): Promise<Answer> => ferretSummary('a1', { name: 'hadi' }) as unknown as Answer,
    };
    renderer = render(inRouter(<ActionsPanel client={headerClient} subject="a1" />));
    await settle();
    const notify = offeredTo(renderer).notify;
    expect(notify).toBeInstanceOf(Function);
    // The same function on every draw: a row whose own offer hangs on it would otherwise be offered, and the menu drawn, without end.
    run(() => offeredTo(renderer as ReactTestRenderer).offer('thing', runRow('thing', [])));
    expect(rowItems(renderer)).toContain('thing');
    expect(offeredTo(renderer).notify).toBe(notify);
  });

  it('press A then B: only B’s offered rows', () => {
    const h = harness();
    const props = (ferret: FerretSummary): ReactElement =>
      inRouter(<FerretRowActionsHost key={ferret.id} {...hostProps(h, { ferret })} />);
    renderer = render(props(ferretA));
    run(() => offeredTo(renderer as ReactTestRenderer).offer('a-only', runRow('a-only', [])));
    expect(rowItems(renderer)).toContain('a-only');

    // The provider keys the host by the pressed ferret, so pressing B remounts it: A's contributor goes with it.
    run(() => renderer?.update(props(ferretB)));
    expect(offeredTo(renderer)).toMatchObject({ ferret: 'b2', name: 'Marin' });
    expect(rowItems(renderer)).not.toContain('a-only');
    run(() => offeredTo(renderer as ReactTestRenderer).offer('b-only', runRow('b-only', [])));
    expect(rowItems(renderer)).toContain('b-only');
    expect(rowItems(renderer)).not.toContain('a-only');
  });

  it('a contributor’s dialog outlives the menu: closing keeps the slot mounted with what it offered', () => {
    const h = harness();
    const closes: boolean[] = [];
    const props = (open: boolean): ReactElement =>
      inRouter(<FerretRowActionsHost {...hostProps(h, { open, onClose: () => closes.push(true) })} />);
    renderer = render(props(true));
    const before = slotOf(renderer);
    run(() => offeredTo(renderer as ReactTestRenderer).offer('mcp-add', runRow('mcp-add', [])));
    expect(rowItems(renderer)).toContain('mcp-add');

    run(() => renderer?.update(props(false)));
    expect(rowItems(renderer)).toEqual([]);
    expect(slotOf(renderer)).toBe(before);
    expect(offeredTo(renderer)).toMatchObject({ ferret: 'a1' });

    run(() => renderer?.update(props(true)));
    expect(rowItems(renderer)).toContain('mcp-add');
  });

  it('draws no slot when the page has no daemon', async () => {
    window.history.pushState(null, '', '/');
    const h = harness();
    renderer = render(inRouter(<FerretRowActionsHost {...hostProps(h)} />));
    expect(renderer.root.findAllByType(PanelSlot)).toHaveLength(0);
  });

  it('Open and Copy name are the row’s own; the core rows match the header’s for the same ferret', async () => {
    const h = harness();
    const stopped = ferretSummary('a1', { name: 'hadi', state: 'stopped', runtime: 'nero', pinnedAt: undefined });
    const rowRoot = await mountHost(hostProps(h, { ferret: stopped }));
    const rowIds = items(rowRoot);
    expect(rowIds).toContain('open');
    expect(rowIds).toContain('copy-name');
    expect(rowIds[0]).toBe('open');
    await mounted?.unmount();

    const headerClient: LiveFerretsClient = {
      call: async <Answer = unknown>(): Promise<Answer> => stopped as unknown as Answer,
    };
    mounted = await mount(inRouter(<ActionsPanel client={headerClient} subject="a1" />));
    await settle();
    // The header's actions are plain rows in the ferret's menu now: no trigger to open first.
    const headerIds = items(mounted.container);
    expect(headerIds.length).toBeGreaterThan(3);
    expect(headerIds).not.toContain('open');
    expect(headerIds).not.toContain('copy-name');
    expect(rowIds.filter(id => id !== 'open' && id !== 'copy-name')).toEqual(headerIds);
  });

  it('Open goes to the ferret’s chat and Copy name copies the callsign, not the id', async () => {
    const written: string[] = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
    const h = harness();
    const closes: boolean[] = [];
    const root = await mountHost(hostProps(h, { onClose: () => closes.push(true) }));
    await click(root, '[data-ferret-action-item="copy-name"]');
    expect(written).toEqual(['Hadi']);
    expect(closes).toEqual([true]);

    await mounted?.unmount();
    const rootAgain = await mountHost(hostProps(h));
    await click(rootAgain, '[data-ferret-action-item="open"]');
    expect(window.location.pathname).toBe('/d/dm1/ferrets/a1/chat');
  });

  it('says so when Copy name is blocked, and when Open has no daemon to go to', async () => {
    Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: undefined });
    const h = harness();
    const root = await mountHost(hostProps(h));
    await click(root, '[data-ferret-action-item="copy-name"]');
    expect(pageSays('refused').join()).toContain('Copying the name was blocked');

    await mounted?.unmount();
    window.history.pushState(null, '', '/');
    const lost = await mountHost(hostProps(h));
    await click(lost, '[data-ferret-action-item="open"]');
    expect(window.location.pathname).toBe('/');
    expect(pageSays('refused').join()).toContain('no daemon');
  });

  it('a 403 from Stop is said on the page, not a crash', async () => {
    const h = harness();
    h.refuse.set(
      STOP,
      Object.assign(new Error('only the owner may stop a ferret'), { status: 403, code: 'forbidden' }),
    );
    const closes: boolean[] = [];
    const root = await mountHost(hostProps(h, { onClose: () => closes.push(true) }));
    await click(root, '[data-ferret-action-item="stop"]');
    expect(h.calls).toEqual([]);
    await click(root, '[data-menu-confirm-yes]');
    expect(h.calls).toEqual([STOP]);
    expect(pageSays('refused')).toEqual(['Hadi was not stopped: only the owner may stop a ferret']);
    expect(closes).toEqual([true]);
  });

  it('a settled form’s notice is said on the page, which outlives the menu and the whole row', () => {
    const h = harness();
    const props = (open: boolean): ReactElement => inRouter(<FerretRowActionsHost {...hostProps(h, { open })} />);
    renderer = render(props(true));
    run(() => renderer?.root.findByType(ContextActionsMenu).props.onNotice('Saved for Hadi'));
    expect(pageSays('answer')).toEqual(['Hadi: Saved for Hadi']);
    run(() => renderer?.update(props(false)));
    run(() => renderer?.unmount());
    renderer = undefined;
    expect(pageSays('answer')).toEqual(['Hadi: Saved for Hadi']);
  });

  for (const [item, route, words] of [
    ['stop', STOP, 'Hadi was not stopped: the daemon said no'],
    ['restart', 'POST /v1/ferrets/:ferretId/move', 'Hadi was not restarted: the daemon said no'],
  ] as const)
    it(`a refused ${item} that arrives after the drawer is gone is still said, until it is tried again`, async () => {
      const h = harness();
      let refuse: (reason: Error) => void = () => undefined;
      h.answers.set(route, new Promise((_, reject) => (refuse = reject)));
      const root = await mountHost(hostProps(h));
      await click(root, `[data-ferret-action-item="${item}"]`);
      await click(root, '[data-menu-confirm-yes]');
      await mounted?.unmount();
      mounted = undefined;
      refuse(new Error('the daemon said no'));
      await settle();
      expect(pageSays('refused')).toEqual([words]);

      h.answers.set(route, ferretA);
      const again = await mountHost(hostProps(h));
      await click(again, `[data-ferret-action-item="${item}"]`);
      await click(again, '[data-menu-confirm-yes]');
      expect(pageSays()).toEqual([]);
    });

  it('a failure that carries the daemon’s detail keeps it behind Details', async () => {
    const h = harness();
    h.refuse.set(STOP, new DetailedFailure('the daemon said no', 'refused: pane busy'));
    const root = await mountHost(hostProps(h));
    await click(root, '[data-ferret-action-item="stop"]');
    await click(root, '[data-menu-confirm-yes]');
    expect(pageLines.read()).toMatchObject([
      { kind: 'refused', name: 'Hadi', says: ': Stop ferret failed: the daemon said no', detail: 'refused: pane busy' },
    ]);
  });

  it('Copy ferret id copies the id, and says so when the browser blocks it', async () => {
    const written: string[] = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
    const h = harness();
    const root = await mountHost(hostProps(h));
    await click(root, '[data-ferret-action-item="copy-id"]');
    expect(written).toEqual(['a1']);

    await mounted?.unmount();
    Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: undefined });
    const blocked = await mountHost(hostProps(h));
    await click(blocked, '[data-ferret-action-item="copy-id"]');
    expect(pageSays('refused').join()).toContain('Copying the id was blocked');
  });

  it('Restart CLI is a move onto the login it is on, and there is no way back to an earlier conversation', async () => {
    const h = harness();
    h.answers.set('POST /v1/ferrets/:ferretId/move', ferretA);
    const root = await mountHost(hostProps(h));
    await click(root, '[data-ferret-action-item="restart"]');
    await click(root, '[data-menu-confirm-yes]');
    expect(h.calls).toEqual(['POST /v1/ferrets/:ferretId/move']);
    expect(h.bodies[0]).toMatchObject({ agent: 'claude-main' });
    expect(pageSays()).toEqual([]);

    // The daemon refuses it every time (not built), so the menu does not offer it.
    expect(root.querySelector('[data-ferret-action-item="earlier-conversation"]')).toBeNull();
  });

  it('Pin to top, Unpin and Resume are the core acts, each a daemon call for this ferret', async () => {
    const h = harness();
    const root = await mountHost(hostProps(h));
    await click(root, '[data-ferret-action-item="pin"]');
    expect(h.calls).toEqual(['POST /v1/ferrets/:ferretId/pin']);
    await mounted?.unmount();

    const stopped = ferretSummary('a1', {
      name: 'hadi',
      state: 'stopped',
      pinnedAt: '2026-01-02T00:00:00.000Z' as FerretSummary['pinnedAt'],
    });
    const second = await mountHost(hostProps(h, { ferret: stopped }));
    await click(second, '[data-ferret-action-item="pin"]');
    await mounted?.unmount();
    const third = await mountHost(hostProps(h, { ferret: stopped }));
    await click(third, '[data-ferret-action-item="resume"]');
    expect(h.calls).toEqual([
      'POST /v1/ferrets/:ferretId/pin',
      'POST /v1/ferrets/:ferretId/unpin',
      'POST /v1/ferrets/:ferretId/resume',
    ]);
  });

  it('hands focus back to the row only when asked, and closes either way', async () => {
    const h = harness();
    const focused: boolean[] = [];
    const closes: boolean[] = [];
    const root = await mountHost(
      hostProps(h, {
        focusRow: () => {
          focused.push(true);
          return true;
        },
        onClose: () => closes.push(true),
      }),
    );
    await interact(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(focused).toEqual([true]);
    expect(closes).toEqual([true]);
    await interact(() => root.ownerDocument.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    // A press outside leaves focus where the press put it.
    expect(focused).toEqual([true]);
    expect(closes).toEqual([true, true]);
  });

  describe('a row drawn from the lean fleet document', () => {
    const lean = { id: ferretA.id, name: 'hadi', state: 'idle', stateAt: ferretA.stateAt, folder: '/work/a1' } as never;

    it('reads the whole ferret once when its menu opens, then offers the same actions', async () => {
      const h = harness();
      h.answers.set('GET /v1/ferrets/:ferretId', ferretA);
      const root = await mountHost(hostProps(h, { ferret: lean }));
      expect(h.calls.filter(call => call === 'GET /v1/ferrets/:ferretId')).toHaveLength(1);
      expect(items(root).length).toBeGreaterThan(0);
    });

    it('says why when the whole ferret cannot be read, and offers no action', async () => {
      const h = harness();
      h.refuse.set('GET /v1/ferrets/:ferretId', new Error('the ferret is gone'));
      const root = await mountHost(hostProps(h, { ferret: lean }));
      expect(root.querySelector('[data-ferret-alert]')?.textContent).toContain('the ferret is gone');
      expect(items(root)).toEqual([]);
    });

    it('keeps the menu when a re-read fails', async () => {
      const h = harness();
      h.answers.set('GET /v1/ferrets/:ferretId', ferretA);
      let changed: (change: unknown) => void = () => undefined;
      const client = {
        ...h.client,
        subscribe: (_event: unknown, listener: (change: unknown) => void) => {
          changed = listener;
          return () => undefined;
        },
      } as unknown as LiveFerretsClient;
      const root = await mountHost(hostProps(h, { client, ferret: lean }));
      h.refuse.set('GET /v1/ferrets/:ferretId', Object.assign(new Error('no answer'), { status: 503 }));
      await interact(() => changed({ ferret: 'a1' }));
      await settle();
      expect(items(root).length).toBeGreaterThan(0);
    });

    it('a whole summary needs no read', async () => {
      const h = harness();
      await mountHost(hostProps(h));
      expect(h.calls).not.toContain('GET /v1/ferrets/:ferretId');
    });
  });
});

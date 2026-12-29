import { afterEach, describe, expect, it } from 'bun:test';
import { PanelSlot } from '@ferretry/app';
import { interact, type Mounted, mount, settleUntil, WithSlotPanels } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent, type ReactElement, Suspense } from 'react';
import type { MarkAnswer } from '../../../contract/index.ts';
import { createMarkPanel } from '../../../app/views/mark-panel.tsx';

/** The section on a task's, a topic's and an item's page: drawn from `GET /v1/ddd/marks/:id`, and nothing at all when there is nothing to say. */

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const CROSSING = 'Crosses into Stock: needs the free amount';
const ORDERS: MarkAnswer = {
  tag: { text: 'Orders', means: 'Stands in the bounded context Orders' },
  lines: [
    'Orders: What a customer asked for, from the basket to the delivery day.',
    'What belongs to it: services/orders, web/checkout',
    'What it may use: Stock (for the free amount of a thing, through services/stock/api)',
    CROSSING,
  ],
  crosses: true,
};

interface Asked {
  readonly route: string;
  readonly id: unknown;
}
/** A client that answers every read with `reply` (an answer, or a failure to throw) and notes what was asked. */
const clientOf = (reply: () => MarkAnswer | Error): { readonly client: PluginClient; readonly asked: Asked[] } => {
  const asked: Asked[] = [];
  const client = {
    call: async (route: string, args?: { readonly params?: { readonly id?: unknown } }) => {
      asked.push({ route, id: args?.params?.id });
      const answer = reply();
      if (answer instanceof Error) throw answer;
      return answer;
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  return { client, asked };
};

const draw = async (client: PluginClient, props: PanelProps & { readonly stamp?: string }) => {
  const Panel = createMarkPanel(client) as FunctionComponent<PanelProps>;
  view = await mount(createElement(Suspense, { fallback: null }, createElement(Panel, props)));
  return view.container;
};

const settled = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20));

describe('the context section when there is something to say', () => {
  it('draws the word as a pill with its sentence as name and hint, then the lines as plain text', async () => {
    const { client, asked } = clientOf(() => ORDERS);
    const root = await draw(client, { subject: 'F12' });
    await settleUntil(
      () => root.querySelector('[data-ddd]') !== null,
      () => root.innerHTML,
      interact,
    );
    expect(asked).toEqual([{ route: 'GET /v1/ddd/marks/:id', id: 'F12' }]);
    const pill = root.querySelector('.kt-badge');
    expect(pill?.textContent).toBe('Orders');
    expect(pill?.getAttribute('aria-label')).toBe('Stands in the bounded context Orders');
    expect(pill?.getAttribute('title')).toBe('Stands in the bounded context Orders');
    expect(root.textContent).toContain('Bounded context');
    expect([...root.querySelectorAll('li')].map(item => item.textContent)).toEqual([...ORDERS.lines]);
    expect(root.querySelector('button')).toBeNull();
  });

  it('stands the crossing line out, and only that one', async () => {
    const { client } = clientOf(() => ORDERS);
    const root = await draw(client, { subject: 'F12' });
    await settleUntil(
      () => root.querySelector('li') !== null,
      () => root.innerHTML,
      interact,
    );
    const stood = [...root.querySelectorAll('li[data-crossing]')].map(item => item.textContent);
    expect(stood).toEqual([CROSSING]);
  });

  it('shows a line that merely begins like a crossing as plain when the answer says nothing crosses', async () => {
    const { client } = clientOf(() => ({ ...ORDERS, crosses: false }));
    const root = await draw(client, { subject: 'F12' });
    await settleUntil(
      () => root.querySelector('li') !== null,
      () => root.innerHTML,
      interact,
    );
    expect(root.querySelector('li[data-crossing]')).toBeNull();
  });

  it('keeps markup in a line as text, and holds 12 long lines and a long name as 12 rows', async () => {
    const word = 'x'.repeat(200);
    const lines = Array.from({ length: 12 }, (_, n) => `<b>${String(n)}</b> ${word}/${word}`);
    const { client } = clientOf(() => ({
      tag: { text: word.slice(0, 40), means: `Stands in the bounded context ${word}` },
      lines,
      crosses: false,
    }));
    const root = await draw(client, { subject: 'A7' });
    await settleUntil(
      () => root.querySelectorAll('li').length === 12,
      () => root.innerHTML,
      interact,
    );
    expect(root.querySelector('li b')).toBeNull();
    expect(root.querySelector('li')?.textContent).toBe(lines[0]);
  });
});

describe('the context section when there is nothing to draw', () => {
  const empty = async (reply: () => MarkAnswer | Error): Promise<{ readonly html: string; readonly asked: number }> => {
    const { client, asked } = clientOf(reply);
    const root = await draw(client, { subject: 'F12' });
    await settleUntil(
      () => asked.length > 0,
      () => 'no read',
      interact,
    );
    await interact(settled);
    return { html: root.innerHTML, asked: asked.length };
  };

  it('draws no box for an answer with no lines', async () => {
    const got = await empty(() => ({ lines: [], crosses: false }));
    expect(got).toEqual({ html: '', asked: 1 });
  });

  it('draws no box and no words for a 404', async () => {
    const got = await empty(() => Object.assign(new Error('not found'), { status: 404 }));
    expect(got.html).toBe('');
  });

  it('draws no box and no words for an older computer, which has no such route', async () => {
    const got = await empty(() => Object.assign(new Error('no route'), { status: 405 }));
    expect(got.html).toBe('');
  });

  it('draws no box and no words for any other failure', async () => {
    const got = await empty(() => new Error('the machine did not answer'));
    expect(got.html).toBe('');
  });

  it('asks nothing without a subject', async () => {
    const { client, asked } = clientOf(() => ORDERS);
    const root = await draw(client, {});
    await interact(settled);
    expect(asked).toEqual([]);
    expect(root.innerHTML).toBe('');
  });

  it('takes a shown answer away when the next read of the thing fails', async () => {
    let fail = false;
    const { client, asked } = clientOf(() => (fail ? new Error('gone') : ORDERS));
    const Panel = createMarkPanel(client) as FunctionComponent<PanelProps>;
    const element = (stamp: string) =>
      createElement(Suspense, { fallback: null }, createElement(Panel, { subject: 'F12', stamp } as PanelProps));
    view = await mount(element('1'));
    const root = view.container;
    await settleUntil(
      () => root.querySelector('[data-ddd]') !== null,
      () => root.innerHTML,
      interact,
    );
    fail = true;
    await view.render(element('2'));
    await settleUntil(
      () => asked.length === 2 && root.innerHTML === '',
      () => root.innerHTML,
      interact,
    );
  });
});

describe('when the section reads', () => {
  const stage = async (subject: string, stamp?: string) => {
    const { client, asked } = clientOf(() => ORDERS);
    const Panel = createMarkPanel(client) as FunctionComponent<PanelProps>;
    const element = (next: { readonly subject: string; readonly stamp?: string }) =>
      createElement(Suspense, { fallback: null }, createElement(Panel, next as PanelProps));
    view = await mount(element({ subject, ...(stamp === undefined ? {} : { stamp }) }));
    await settleUntil(
      () => asked.length > 0,
      () => 'no read',
      interact,
    );
    const mounted = view;
    return { asked, element, rerender: (next: ReactElement) => mounted.render(next) };
  };

  it('reads once and does not poll', async () => {
    const { asked } = await stage('F12', '1');
    await interact(settled);
    await interact(settled);
    expect(asked.length).toBe(1);
  });

  it('reads again when the stamp or the subject changes, and not when neither does', async () => {
    const { asked, element, rerender } = await stage('F12', '1');
    await rerender(element({ subject: 'F12', stamp: '1' }));
    await interact(settled);
    expect(asked.length).toBe(1);
    await rerender(element({ subject: 'F12', stamp: '2' }));
    await settleUntil(
      () => asked.length === 2,
      () => `asked ${String(asked.length)}`,
      interact,
    );
    await rerender(element({ subject: 'F13', stamp: '2' }));
    await settleUntil(
      () => asked.length === 3,
      () => `asked ${String(asked.length)}`,
      interact,
    );
    expect(asked.map(each => each.id)).toEqual(['F12', 'F12', 'F13']);
  });

  it('reads again when the page comes back into view, and not while it stays hidden', async () => {
    const { asked } = await stage('F12', '1');
    const set = (state: string) =>
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    try {
      set('hidden');
      await interact(() => document.dispatchEvent(new Event('visibilitychange')));
      await interact(settled);
      expect(asked.length).toBe(1);
      set('visible');
      await interact(() => document.dispatchEvent(new Event('visibilitychange')));
      await settleUntil(
        () => asked.length === 2,
        () => `asked ${String(asked.length)}`,
        interact,
      );
    } finally {
      // Back to what the document says by itself.
      Reflect.deleteProperty(document, 'visibilityState');
    }
  });
});

describe('with the plugin off', () => {
  it('places no panel in the slot, so no request is made and nothing is drawn', async () => {
    const { client, asked } = clientOf(() => ORDERS);
    // The layout places no panel of ddd: its half is never asked for a view.
    view = await mount(
      createElement(
        WithSlotPanels,
        { slots: {} },
        createElement(PanelSlot, { daemon: 'd1', quietWhenOff: true, slot: 'agenda.item-notes', subject: 'A7' }),
      ),
    );
    await interact(settled);
    expect(asked).toEqual([]);
    expect(view.container.innerHTML).toBe('');
    expect(client).toBeDefined();
  });

  it('draws the panel where the layout places it, and then reads once', async () => {
    const { client, asked } = clientOf(() => ORDERS);
    const Panel = createMarkPanel(client) as FunctionComponent<PanelProps>;
    view = await mount(
      createElement(
        WithSlotPanels,
        {
          slots: {
            'topics.notes': [
              { plugin: 'ddd', id: 'mark-topic', view: props => createElement(Panel, props as PanelProps) },
            ],
          },
        },
        createElement(PanelSlot, { daemon: 'd1', props: { stamp: '1' }, slot: 'topics.notes', subject: 'A7' }),
      ),
    );
    const root = view.container;
    await settleUntil(
      () => root.querySelector('[data-ddd]') !== null,
      () => root.innerHTML,
      interact,
    );
    expect(asked).toEqual([{ route: 'GET /v1/ddd/marks/:id', id: 'A7' }]);
  });
});

/**
 * ONE FERRET'S ITEMS FROM THE FIRST TO THE END, over its chat: it opens at "1 of 4", a press and Skip go on in the same order, and at the end the chat
 * says that this was all, or asks about the skipped ones. The machine here serves its own order (urgent first, then the newest), as the real one does.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider, type ScreenRef } from '@ferretry/app';
import { ensureDom, forgetDeviceBusy, interact, type Mounted, mount } from '@ferretry/app/testing';
import { CloseOverlayProvider, RouterProvider } from '@ferretry/app/testing/router';
import type { PanelProps, ScreenProps } from '@ferretry/kernel/manifest';
import type { AskRow } from '../../../contract/index.ts';
import { forgetOpenedByItself, resetSpoken } from '../../../app/lib/first-item.ts';
import { ferretPass } from '../../../app/lib/ferret-pass.ts';
import { needsYouOf } from '../../../app/lib/needs-you-hook.ts';
import { useRouter } from '../../../app/shell.ts';
import { createAgendaAskScreen } from '../../../app/views/agenda-ask-screen.tsx';
import { createAgendaLinePanel } from '../../../app/views/agenda-line-panel.tsx';
import { click, goTo, here, spin, tableOf } from '../../support/app/agenda-mount.tsx';
import { askWorld, full, page, row } from '../../support/app/ask-world.ts';
import { parkLongWaits } from '../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const chatOf = (ferret: string) => `/d/${DAEMON}/chat/${ferret}`;
const itemOf = (id: string, ferret = 'ferret-1') => `/d/${DAEMON}/agenda/${ferret}/${id}`;
const SCREENS: ScreenRef[] = [
  { plugin: 'agenda', id: 'agenda', path: 'agenda', label: 'Agenda', layer: 'overlay' },
  { plugin: 'agenda', id: 'agenda-ask', path: 'agenda/:ferret/:ask', label: 'Agenda', layer: 'overlay' },
];
const href = (_daemon: unknown, _plugin: unknown, screen: unknown, params?: Record<string, string>): string =>
  screen === 'chat'
    ? chatOf(params?.ferret ?? '')
    : screen === 'agenda'
      ? `/d/${DAEMON}/agenda`
      : itemOf(params?.ask ?? '', params?.ferret);

let mounted: Mounted | null = null;
beforeEach(() => {
  forgetDeviceBusy();
  resetSpoken();
  globalThis.localStorage?.clear();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (let n = 1; n <= 9; n += 1) forgetOpenedByItself(`A${n}`);
  ferretPass.again(`${DAEMON}/ferret-1`);
  resetSpoken();
});

const mine = (n: number, over: Partial<AskRow> = {}): AskRow => row(n, { type: 'choice', ...over });
/** `n` hours from now, for a Later. */
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

/**
 * The chat of `ferret-1` with its line over the message box, and an item over it as the shell lays it; the list moves when something is answered.
 * `alone`: the item was opened by its own address (a reload), so no chat stands under it.
 */
const open = async (start: readonly AskRow[], path = chatOf('ferret-1'), alone = false) => {
  let rows = [...start];
  let held: Promise<void> | undefined;
  let refusal: { readonly status: number; readonly code: string; readonly message: string } | undefined;
  const world = askWorld();
  world.daemon.pagesFor = query => {
    const named = query.in?.startsWith('ferret:') ? query.in.slice('ferret:'.length) : undefined;
    const kind = (each: AskRow) => (query.requests === 'only') === (each.request !== undefined);
    return page(
      rows
        .filter(each => kind(each) && (named === undefined || each.from === named))
        .filter(each => query.in !== 'me' || each.waiting === 'owner')
        .sort((a, b) => b.urgency - a.urgency || Date.parse(b.at) - Date.parse(a.at)),
    );
  };
  const know = (known: readonly AskRow[]) => {
    for (const each of known)
      world.daemon.asks[each.id] = full(Number(each.id.slice(1)), {
        ...each,
        options: [{ label: 'Blue' }, { label: 'Red' }],
      } as never);
  };
  know(rows);
  world.daemon.routes = {
    'POST /v1/ferrets/:ferretId/agenda': async init => {
      await held;
      if (refusal !== undefined) throw Object.assign(new Error(refusal.message), refusal);
      const body = (init as { body?: { id?: string; action?: string; until?: string; snoozeUntil?: string } }).body;
      const until = body?.until ?? body?.snoozeUntil;
      rows =
        until === undefined
          ? rows.filter(each => each.id !== body?.id)
          : rows.map(each => (each.id === body?.id ? { ...each, waiting: 'snoozed', snoozedUntil: until } : each));
      return { ok: true };
    },
  };
  const table = tableOf(world, DAEMON);
  table.ferrets = [
    { id: 'ferret-1', name: 'nova' },
    { id: 'ferret-2', name: 'milo' },
  ];
  table.modes['ferret-1'] = true;
  await table.runtime.names.read(table.runtime.client);
  const Panel = createAgendaLinePanel(table.runtime);
  const Item = createAgendaAskScreen(table.runtime);
  const Chat = ({ ferret }: { readonly ferret: string }) => (
    <div className="fy-chat-input">
      <div>
        <span data-dock-place="agenda" />
        <div data-dock-place="chat-answers" />
      </div>
      <Panel {...({ subject: ferret } as unknown as PanelProps)} />
    </div>
  );
  const Pages = () => {
    const { navigate } = useRouter();
    const [, ferret, ask] = /\/agenda\/([^/]+)\/([^/]+)$/u.exec(window.location.pathname) ?? [];
    if (alone && ask !== undefined) return <Item {...({ params: { ferret, ask } } as unknown as ScreenProps)} />;
    return (
      <>
        <Chat ferret={/\/chat\/([^/]+)$/u.exec(window.location.pathname)?.[1] ?? 'ferret-1'} />
        {ask === undefined ? null : (
          <CloseOverlayProvider value={() => navigate(chatOf('ferret-1'), { replace: true })}>
            <Item {...({ params: { ferret, ask } } as unknown as ScreenProps)} />
          </CloseOverlayProvider>
        )}
      </>
    );
  };
  goTo(path);
  mounted = await mount(
    <ScreenHrefProvider href={href as never}>
      <RouterProvider screens={SCREENS}>
        <Pages />
      </RouterProvider>
    </ScreenHrefProvider>,
  );
  await spin();
  const root = mounted.container;
  return {
    root,
    table,
    /** From now on the machine takes its time, until what this gives back is called. */
    hold: (): (() => void) => {
      const gate = Promise.withResolvers<void>();
      held = gate.promise;
      return gate.resolve;
    },
    /** From now on the machine takes no answer. */
    refuse: () => {
      refusal = { status: 409, code: 'ask_changed', message: 'It changed.' };
    },
    /** He goes to another page, as the list of ferrets leads there. */
    go: async (to: string) => {
      await interact(() => {
        goTo(to);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await spin();
    },
    /** The list moves without a press of his (once in a row: a second read so soon would wait its turn). */
    list: async (next: readonly AskRow[]) => {
      rows = [...next];
      know(rows);
      world.changed();
      await spin();
    },
  };
};
const shown = (root: ParentNode) => root.querySelector('[data-ask-page]')?.getAttribute('data-ask');
const place = (root: ParentNode) => root.querySelector('[data-ask-place]')?.textContent;
const end = (root: ParentNode) => root.querySelector('[data-ferret-end]');
const answer = async (root: ParentNode) => {
  await click(root, '[data-ask-page] [data-answer="choice-0"]');
  await spin();
};
const skip = async (root: ParentNode) => {
  await click(root, '[data-ask-page] [data-ask-more]');
  await click(document.body, { text: 'Skip' });
  await spin();
};

describe('a ferret with four items', () => {
  const four = [mine(1), mine(2), mine(3), mine(4)];

  it('opens at the first of its own count, the one that waited longest, and every answer goes on to the next in the row', async () => {
    const { root } = await open(four);
    expect(shown(root)).toBe('A1');
    expect(place(root)).toBe('1 of 4');
    expect(root.querySelector<HTMLButtonElement>('[data-ask-before]')?.disabled, 'nothing stands before it').toBe(true);
    await click(root, '[data-ask-after]');
    expect([shown(root), place(root)]).toEqual(['A2', '2 of 4']);
    await click(root, '[data-ask-before]');
    await answer(root);
    expect([shown(root), place(root)]).toEqual(['A2', '1 of 3']);
  });

  it('is the item the press on the ferret’s number opens too', async () => {
    const { table } = await open(four, '/elsewhere');
    const hook = needsYouOf(table.runtime.client as never, table.runtime.store);
    const stop = hook.watch();
    await spin();
    expect(hook.needing().get('ferret-1')?.first?.()?.params.ask).toBe('A1');
    stop();
  });

  it('a new item goes behind, and the one he stands on stays', async () => {
    const { root, list } = await open(four);
    await list([...four, mine(5)]);
    expect([shown(root), place(root)]).toEqual(['A1', '1 of 5']);
  });

  it('an address that names an item opens that one, with its own number', async () => {
    const { root } = await open(four, itemOf('A3'));
    expect(shown(root)).toBe('A3');
    expect(here()).toBe(itemOf('A3'));
  });

  it('Skip goes on and sends nothing: the count never jumps back, and a skipped one does not come by itself', async () => {
    const { root, table } = await open(four);
    const seen = [place(root)];
    await skip(root);
    seen.push(place(root));
    await skip(root);
    seen.push(place(root));
    expect(seen).toEqual(['1 of 4', '2 of 4', '3 of 4']);
    expect(shown(root)).toBe('A3');
    await answer(root);
    expect(shown(root), 'A1 and A2 were skipped').toBe('A4');
    expect(table.routes.filter(each => each === 'POST /v1/ferrets/:ferretId/agenda')).toHaveLength(1);
  });
});

describe('the end of one ferret’s items', () => {
  it('asks about the skipped ones, and one press goes through them again in their order', async () => {
    const { root } = await open([mine(1), mine(2), mine(3)]);
    await skip(root);
    await answer(root);
    await skip(root);
    expect(here(), 'back in the chat').toBe(chatOf('ferret-1'));
    expect(end(root)?.textContent).toContain('You skipped 2. Look at them again?');
    await click(root, '[data-ferret-end-again]');
    await spin();
    expect([shown(root), place(root)]).toEqual(['A1', '1 of 2']);
    expect(end(root)).toBeNull();
    await answer(root);
    expect(shown(root)).toBe('A3');
    await answer(root);
    expect(end(root)?.textContent).toBe('Nothing more from Nova.');
  });

  it('begins anew when he comes back from another ferret: the skipped ones open by themselves, and the end says nothing old', async () => {
    const { root, go } = await open([mine(1), mine(2)]);
    await skip(root);
    await skip(root);
    expect(shown(root)).toBeUndefined();
    expect(end(root)?.textContent).toContain('You skipped 2. Look at them again?');
    await go(chatOf('ferret-2'));
    expect([shown(root), end(root)]).toEqual([undefined, null]);
    await go(chatOf('ferret-1'));
    expect([shown(root), place(root), end(root)]).toEqual(['A1', '1 of 2', null]);
    await answer(root);
    await answer(root);
    expect(end(root)?.textContent).toBe('Nothing more from Nova.');
  });

  it('does not ask about the one skipped item that stands over the box with its answers, nor when he puts that away', async () => {
    const { root, go } = await open([mine(1)]);
    await skip(root);
    expect(shown(root)).toBeUndefined();
    expect(root.querySelector('[data-chat-answers]')?.getAttribute('data-chat-answers')).toBe('A1');
    expect(end(root)).toBeNull();
    await click(root, '[data-chat-answers-away]');
    await spin();
    expect(root.querySelector('[data-chat-answers]')).toBeNull();
    expect(end(root)).toBeNull();
    // Away to another ferret and back: he closed it here, so it stays closed. The number stays.
    await go(chatOf('ferret-2'));
    await go(chatOf('ferret-1'));
    expect(shown(root)).toBeUndefined();
    expect(root.querySelector('[data-chat-answers]')).toBeNull();
    expect(root.querySelector('[data-agenda-badge]')?.textContent).toBe('1');
  });

  it('an answer the machine did not take closes nothing: the question stands over the box again, and it opens by itself at the next visit', async () => {
    const { root, go, refuse } = await open([mine(1)]);
    refuse();
    await answer(root);
    await spin();
    expect([shown(root), here()]).toEqual([undefined, chatOf('ferret-1')]);
    expect(root.querySelector('[data-chat-answers]')?.getAttribute('data-chat-answers')).toBe('A1');
    await go(chatOf('ferret-2'));
    await go(chatOf('ferret-1'));
    expect(shown(root)).toBe('A1');
  });

  it('says that nothing more comes only when the computer has answered the move the owner picked', async () => {
    const { root, hold } = await open([mine(1, { raisedBy: 'daemon', raiser: 'warden' })]);
    const made = hold();
    await answer(root);
    await spin();
    expect(end(root)).toBeNull();
    await interact(made);
    await spin();
    expect(end(root)?.textContent).toBe('Nothing more from Nova.');
  });

  it('says that nothing more comes once the one he skipped is answered over the box', async () => {
    const { root } = await open([mine(6)]);
    await skip(root);
    expect(end(root)).toBeNull();
    const [blue] = [...root.querySelectorAll('[data-chat-answers] .fy-dock-answer__label')];
    expect(blue?.textContent).toBe('Blue');
    await click(root, '[data-chat-answers] .fy-dock-answer__label');
    await spin();
    expect(end(root)?.textContent).toBe('Nothing more from Nova.');
  });

  it('asks about the one skipped item whose answers do not stand there', async () => {
    const { root } = await open([mine(1, { type: 'form' })]);
    await skip(root);
    expect(root.querySelector('[data-chat-answers]')).toBeNull();
    expect(end(root)?.textContent).toContain('You skipped 1. Look at it again?');
  });

  it('puts the question away and leaves the items where they are', async () => {
    const { root } = await open([mine(1), mine(2)]);
    await skip(root);
    await skip(root);
    expect(end(root)?.textContent).toContain('You skipped 2. Look at them again?');
    await click(root, '[data-ferret-end-away]');
    expect(end(root)).toBeNull();
    expect(root.querySelector('[data-agenda-badge]')?.textContent).toBe('2');
  });

  it('says it about this ferret, never that the inbox is empty', async () => {
    const { root } = await open([mine(1), mine(2, { from: 'ferret-2' })]);
    await answer(root);
    expect(here()).toBe(chatOf('ferret-1'));
    expect(end(root)?.getAttribute('data-ferret-end')).toBe('nothing');
    expect(end(root)?.textContent).toBe('Nothing more from Nova.');
    expect(root.textContent).not.toContain('empty');
  });

  it('says what is put off and when the first comes back, and one press shows it in the ferret’s list', async () => {
    const later = [
      mine(7, { waiting: 'snoozed', snoozedUntil: inHours(30) }),
      mine(8, { waiting: 'snoozed', snoozedUntil: inHours(1) }),
    ];
    const { root } = await open([mine(1), ...later]);
    await answer(root);
    expect(end(root)?.textContent).toMatch(
      /^Nothing more from Nova\. 2 are put off\. The next comes back at \d+:\d\d [AP]M (today|tomorrow)\.Show them$/u,
    );
    await click(root, '[data-put-off-show]');
    expect(root.querySelector('[data-agenda-drawer] [data-asks-group="later"]')).not.toBeNull();
  });

  it('is silent while a Request of the ferret waits, and says it once that is gone', async () => {
    const request = mine(9, { type: 'input', request: 'own' });
    const asks = await open([mine(1), request]);
    await answer(asks.root);
    expect(here()).toBe(chatOf('ferret-1'));
    expect(end(asks.root)).toBeNull();
    await asks.list([]);
    expect(end(asks.root)?.textContent).toBe('Nothing more from Nova.');
  });

  it('asks also when the item was opened by its own address, and no skipped one opens by itself again', async () => {
    const { root } = await open([mine(1), mine(2)], `${itemOf('A1')}?from=chat`, true);
    await skip(root);
    expect(shown(root)).toBe('A2');
    await skip(root);
    expect(here()).toBe(chatOf('ferret-1'));
    expect(shown(root)).toBeUndefined();
    expect(end(root)?.textContent).toContain('You skipped 2. Look at them again?');
  });

  it('counts a Request he put off too, and offers no list that does not hold it', async () => {
    const request = mine(9, { type: 'input', request: 'own', waiting: 'snoozed', snoozedUntil: inHours(1) });
    const { root } = await open([mine(1), request]);
    await answer(root);
    expect(end(root)?.textContent).toMatch(/^Nothing more from Nova\. 1 is put off\. It comes back at .+\.$/u);
    expect(end(root)?.querySelector('button')).toBeNull();
  });

  it('says nothing at a second end before the Requests are read again', async () => {
    const { root, table, go, list } = await open([mine(1)]);
    await answer(root);
    expect(end(root)?.textContent).toBe('Nothing more from Nova.');
    await list([mine(3)]);
    await go(`${itemOf('A3')}?from=chat`);
    expect(shown(root)).toBe('A3');
    table.world.daemon.hang = true;
    await answer(root);
    expect(here()).toBe(chatOf('ferret-1'));
    expect(end(root)).toBeNull();
  });

  it('goes when another item comes', async () => {
    const { root, list } = await open([mine(1)]);
    await answer(root);
    expect(end(root)?.textContent).toBe('Nothing more from Nova.');
    await list([mine(3)]);
    expect(end(root)).toBeNull();
  });

  it('counts no item its ferret works on: that one does not wait for him', async () => {
    const { root } = await open([mine(1), mine(2, { type: 'agenda', waiting: 'ferret' })]);
    await answer(root);
    expect(end(root)?.textContent).toBe('Nothing more from Nova.');
  });

  it('says nothing when he only closes the item, or when nothing was asked', async () => {
    const { root } = await open([mine(1)]);
    await click(root, '[data-ask-page] [aria-label="Close"]');
    await spin();
    expect(here()).toBe(chatOf('ferret-1'));
    expect(end(root)).toBeNull();
  });
});

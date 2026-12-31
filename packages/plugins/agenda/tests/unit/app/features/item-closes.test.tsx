/**
 * AN ITEM THAT IS CLOSED WITHOUT AN ANSWER stays closed on this device, whichever way it was closed, and the words begun in its box go on in its ferret's chat.
 * Made-up content.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact } from '@ferretry/app/testing';
import { OverlayOwnChatProvider } from '@ferretry/app/testing/router';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { CLOSED_ITEMS_KEY, closedItems, questionOf } from '../../../../app/lib/closed-items.ts';
import { AGENDA_QUERY } from '../../../../app/lib/ask-find.ts';
import type { AgendaRound } from '../../../../app/lib/agenda-round.ts';
import { daemonHomeHref } from '../../../../app/shell.ts';
import { spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import { FERRET, openWithBox } from '../../../support/app/item-box.tsx';

ensureDom();

const ask = full(1, {
  type: 'choice',
  title: 'Tonight or Monday?',
  from: FERRET,
  options: [{ label: 'Tonight' }, { label: 'Monday' }],
});
/** The address of the ferret's chat, where no chat screen is declared. */
const agendaPagePath = (daemon: string): string => `${daemonHomeHref(daemon)}/agenda`;
let opened: Awaited<ReturnType<typeof openWithBox>> | undefined;
beforeEach(() => globalThis.localStorage.clear());
const goes = async (): Promise<void> => {
  await opened?.mounted.unmount();
  opened?.release();
  opened = undefined;
};
afterEach(async () => {
  await goes();
  globalThis.localStorage.clear();
  window.history.replaceState(null, '', '/');
});
const open = async (over: 'its chat' | 'another page' = 'its chat') => {
  const table = tableOf(askWorld());
  table.world.daemon.asks.A1 = ask;
  const daemon = table.runtime.connection.daemonId;
  window.history.replaceState(null, '', `${agendaPagePath(daemon)}/${FERRET}/A1`);
  const page = await openWithBox(
    table,
    true,
    <OverlayOwnChatProvider value={over === 'its chat' ? `${daemon}/${FERRET}` : null}>
      <AskPage ask="A1" onBack={() => undefined} runtime={table.runtime} />
    </OverlayOwnChatProvider>,
  );
  opened = page;
  /** Back, the X, Escape, a swipe: the address is the chat's, and the page goes. */
  const close = async (to = agendaPagePath(daemon)): Promise<void> => {
    window.history.replaceState(null, '', to);
    await goes();
  };
  return { ...page, table, daemon, close };
};

describe('an item closed without an answer', () => {
  it('is noted as it opens, by what it asks, and lets the words of its box go on in the chat', async () => {
    const { box, daemon, close, type } = await open();
    expect(closedItems.asks(daemon, ask, questionOf(ask, undefined) ?? '')).toBe(true);
    expect(closedItems.stands(daemon, row(1, { title: ask.title, at: ask.at }))).toBe(true);
    await type('half a thought');
    await close();
    expect(box.wentOnIn).toMatchObject({ daemonId: daemon, ferretId: FERRET });
    expect(box.wentOnIn?.item).toBeUndefined();
  });

  it('is noted too when it is closed before it could be read', async () => {
    const table = tableOf(askWorld({ '': page([row(1, { title: ask.title, at: ask.at, from: FERRET })]) }));
    const daemon = table.runtime.connection.daemonId;
    await table.runtime.store.read(daemon, table.runtime.client, AGENDA_QUERY);
    opened = await openWithBox(table);
    expect(closedItems.stands(daemon, ask)).toBe(true);
  });

  it('is not closed by an answer: taken back, it stands as if it was never opened', async () => {
    const { table, daemon } = await open();
    expect(closedItems.stands(daemon, ask)).toBe(true);
    const posted = await table.runtime.answers.post(
      table.runtime.connection.daemonId,
      ask,
      { route: 'act', body: { action: 'dismiss' } as never },
      undefined,
      60_000,
    );
    await spin();
    expect(closedItems.stands(daemon, ask), 'also while its page still stands there').toBe(false);
    await goes();
    await posted.undo?.run();
    await spin();
    expect(closedItems.stands(daemon, ask)).toBe(false);
  });

  it('keeps its words where it was no sheet over that chat, or where another item or page takes its place', async () => {
    const elsewhere = await open('another page');
    await elsewhere.type('half');
    await elsewhere.close();
    expect(elsewhere.box.wentOnIn).toBeUndefined();
    const onward = await open();
    await onward.type('half');
    await onward.close(`${agendaPagePath(onward.daemon)}/${FERRET}/A2`);
    expect(onward.box.wentOnIn).toBeUndefined();
  });

  it('keeps its words while an answer is on its way: they may be part of it', async () => {
    const { box, mounted, table, close, type } = await open();
    table.world.daemon.routes = { 'POST /v1/ferrets/:ferretId/agenda': () => new Promise(() => undefined) };
    await type('only then');
    box.draft = 'only then';
    await interact(() => mounted.container.querySelector<HTMLElement>('[data-answer="choice-0"]')?.click());
    await spin();
    await close();
    expect(box.wentOnIn).toBeUndefined();
  });
});

describe('what this device remembers', () => {
  const at = '2026-12-09T10:05:00.000Z';
  const noted = (n: number) => closedItems.note('d1', { id: `A${n}`, at, title: 'Which one?' } as never, 'q');

  const known = (daemon: string, id: string) => closedItems.asks(daemon, { id, at, title: 'Which one?' } as never, 'q');

  it('knows an item that was closed before it was read by its row, and what it asks once that is known', () => {
    const item = { id: 'A9', at, title: 'Which one?' } as never;
    closedItems.note('d1', item, undefined);
    expect([closedItems.stands('d1', item), known('d1', 'A9')]).toEqual([true, true]);
    expect(closedItems.asks('d1', { id: 'A9', at, title: 'Which two?' } as never, 'q')).toBe(false);
    closedItems.note('d1', item, 'q');
    closedItems.note('d1', item, undefined);
    expect([known('d1', 'A9'), closedItems.asks('d1', item, 'another')]).toEqual([true, false]);
  });

  it('is about what is asked: another title, other answers, another round; never the news in its text', () => {
    const round = (action: object, more: object = {}, rounds = 1) =>
      ({ agenda: { whereWeAre: '', rounds: Array(rounds).fill({}), ...more }, action }) as unknown as AgendaRound;
    const item = full(2, { type: 'agenda', title: 'Which one?' });
    const asks = questionOf(item, round({ type: 'got-it' }));
    expect(questionOf(item, undefined), 'not read').toBeUndefined();
    expect(questionOf(item, round({ type: 'got-it' }, { whereWeAre: 'Half done.' }))).toBe(asks);
    for (const other of [
      questionOf({ ...item, title: 'Which two?' }, round({ type: 'got-it' })),
      questionOf(item, round({ type: 'words' })),
      questionOf(item, round({ type: 'got-it' }, {}, 2)),
    ])
      expect(other).not.toBe(asks);
  });

  it('is bounded, survives damage, and goes with its machine', () => {
    for (let n = 1; n <= 201; n += 1) noted(n);
    expect([known('d1', 'A1'), known('d1', 'A201')]).toEqual([false, true]);
    closedItems.note('d2', { id: 'A5', at, title: 'x' } as never, 'q');
    closedItems.forgetMachine('d1');
    expect([known('d1', 'A201'), known('d2', 'A5')]).toEqual([false, true]);
    for (const damaged of ['{', '{}', '[["d2/A5",{"asked":1}],7]']) {
      globalThis.localStorage.setItem(CLOSED_ITEMS_KEY, damaged);
      expect(known('d2', 'A5'), damaged).toBe(false);
    }
    noted(3);
    closedItems.forget('d1', 'A3');
    expect(known('d1', 'A3')).toBe(false);
  });
});

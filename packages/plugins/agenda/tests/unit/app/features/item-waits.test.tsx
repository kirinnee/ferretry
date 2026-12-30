/** Later until something happens, on the item's page: what the "…" menu offers, what goes to the machine and in which order, and what the page says. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { InboxRow } from '../../../../app/features/places/inbox-row.tsx';
import { lastTime } from '../../../../app/lib/item-waits.ts';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, row } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const MERGED = {
  kind: 'pull-merged',
  ref: 'F12 https://example.test/pull/41',
  words: 'pull request 41 is merged',
  short: 'its request is merged',
};
const PUT = 'PUT /v1/agenda/waits/:ask';
const ACT = 'POST /v1/ferrets/:ferretId/agenda';
const refusal = (status: number, message: string): Error =>
  Object.assign(new Error(message), { status, code: 'invalid' });

const setup = (over: Parameters<typeof full>[1] = {}, routes: Record<string, () => unknown> = {}) => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, { from: 'ferret-1', ...over });
  world.daemon.routes = {
    'GET /v1/agenda/waits': () => ({ waits: [], backs: [] }),
    'GET /v1/agenda/waits/:ask': () => ({ can: [MERGED] }),
    [PUT]: () => ({ kept: true }),
    ...routes,
  };
  return tableOf(world);
};
const open = async (table: ReturnType<typeof tableOf>) => {
  mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
  await spin();
  return mounted.container;
};
const menu = async (root: ParentNode): Promise<(string | null)[]> => {
  await click(root, '[data-ask-more]');
  return [...document.body.querySelectorAll('[role="menu"] button')].map(each => each.textContent);
};
const sent = (table: ReturnType<typeof tableOf>) =>
  table.world.daemon.asked.filter(each => each.route === PUT || each.route === ACT);

/** The time in what was sent, "" where nothing was. */
const untilOf = (each: ReturnType<typeof sent>[number] | undefined): string =>
  (each?.body as { until?: string } | undefined)?.until ?? '';

describe('Later until something happens', () => {
  it('stands under the times, and the wait goes first, with the same last time as its Later: a week on, 9:00', async () => {
    const table = setup();
    const root = await open(table);
    const before = new Date();
    const items = await menu(root);
    expect(items.slice(items.indexOf('Later: my own time…'), items.indexOf('Later: my own time…') + 2)).toEqual([
      'Later: my own time…',
      'Later: when its request is merged',
    ]);
    await click(document.body, { text: 'Later: when its request is merged' });
    const [wait, later] = sent(table);
    expect([wait?.route, later?.route]).toEqual([PUT, ACT]);
    const on = (wait?.body as { on?: unknown } | undefined)?.on;
    const until = untilOf(wait);
    expect(on).toEqual({ kind: 'pull-merged', ref: MERGED.ref });
    expect(untilOf(later)).toBe(until);
    expect(Date.parse(until)).toBeGreaterThanOrEqual(lastTime(before).getTime());
    expect(new Date(until).getHours()).toBe(9);
    expect(root.querySelector('[data-ask-later-bar]')?.textContent).toMatch(
      /^Waits until pull request 41 is merged, at the latest 9:00 AM .*Change.*Undo/u,
    );
  });

  it('Change picks another last time and keeps what it waits for', async () => {
    const table = setup();
    const root = await open(table);
    await menu(root);
    await click(document.body, { text: 'Later: when its request is merged' });
    await click(root, '[data-ask-change]');
    await click(root, { text: '4 hours' });
    expect(sent(table).map(each => each.route)).toEqual([PUT, ACT, PUT, ACT]);
    const [, , wait, later] = sent(table);
    expect(untilOf(wait)).toBe(untilOf(later));
    expect(root.querySelector('[data-ask-later-bar]')?.textContent).toContain('Waits until pull request 41 is merged');
  });

  it('a refused wait puts nothing off, and the page says why', async () => {
    const table = setup({}, { [PUT]: () => refusal(400, 'this item cannot wait for that any more') });
    const root = await open(table);
    await menu(root);
    await click(document.body, { text: 'Later: when its request is merged' });
    expect(sent(table).map(each => each.route)).toEqual([PUT]);
    expect(root.querySelector('[data-ask-later-bar]')).toBeNull();
    expect(root.querySelector('[data-ask-later-note]')?.textContent).toContain('cannot wait for that any more');
  });

  it('a machine that does not know it offers the times alone, and nothing breaks', async () => {
    const table = setup(
      {},
      { 'GET /v1/agenda/waits': () => refusal(404, 'no'), 'GET /v1/agenda/waits/:ask': () => refusal(404, 'no') },
    );
    const root = await open(table);
    const items = await menu(root);
    expect(items).toContain('Later: 1 hour');
    expect(items.some(each => each?.startsWith('Later: when'))).toBe(false);
  });

  it('a Request asks nothing about it: it is put off to a time only', async () => {
    const table = setup({ request: 'own' });
    await open(table);
    expect(table.world.daemon.asked.some(each => each.route === 'GET /v1/agenda/waits/:ask')).toBe(false);
  });

  it('while it waits the page names both, and back again it says why, once it is awake', async () => {
    const until = '2030-01-07T17:00:00.000Z';
    const waits = { waits: [{ ask: 'A1', on: MERGED, until }], backs: [] };
    const asleep = setup({ waiting: 'snoozed', snoozedUntil: until }, { 'GET /v1/agenda/waits': () => waits });
    let root = await open(asleep);
    expect(root.querySelector('[data-ask-sleeps]')?.textContent).toMatch(
      /^Waits until pull request 41 is merged, at the latest .*Bring back now/u,
    );
    await mounted?.unmount();
    const backs = { waits: [], backs: [{ ask: 'A1', said: 'Back: pull request 41 was merged.', at: until }] };
    root = await open(setup({}, { 'GET /v1/agenda/waits': () => backs }));
    expect(root.querySelector('[data-ask-why-back]')?.textContent).toBe('Back: pull request 41 was merged.');
  });

  it('a row under Later says what it waits for', async () => {
    const drawn = { ...row(1), waiting: 'snoozed', snoozedUntil: '2030-01-07T17:00:00.000Z' } as ReturnType<typeof row>;
    mounted = await mountShell(
      <InboxRow
        answer={undefined}
        from="Tal"
        held={false}
        menu={undefined}
        onAnswer={() => {}}
        onOpen={() => {}}
        onOpenTopic={() => {}}
        refused={undefined}
        row={drawn}
        topic={undefined}
        waitsFor="pull request 41 is merged"
      />,
    );
    expect(mounted.container.querySelector('[data-row-state]')?.textContent).toBe(
      'Later, until pull request 41 is merged',
    );
  });
});

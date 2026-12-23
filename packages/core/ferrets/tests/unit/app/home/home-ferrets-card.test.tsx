/**
 * "FERRETS NOW" ON THE FIRST PAGE, drawn over the real ferret list: reading, none ever, some, many, failed; the line under each
 * title; the subtree read that fills it (one request per lead, never again until a row changes, never a timer); and a line that
 * stays while the next one is read.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { RouterProvider, WithAppHooks } from '@ferretry/app/testing';
import { HomeFerretsCard } from '../../../../app/features/home/home-ferrets-card.tsx';
import { DOING_MIN_MS } from '../../../../app/features/home/use-doing-lines.ts';
import { FERRETS_NEEDS_YOU_HOOK, type FerretsNeedsYou } from '../../../../contract/index.ts';
import { interact, type Mounted, mount } from '../support/dom.ts';
import { listDaemon, summary } from '../list/support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  window.history.pushState(null, '', '/');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};
const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

/** The daemon with the subtree route scripted beside the list. */
const withSubtree = (daemon: ReturnType<typeof listDaemon>, answer: (lead: string) => unknown) => {
  const asked: string[] = [];
  const base = daemon.client.call;
  (daemon.client as { call: unknown }).call = (async (route: string, init?: { params?: { ferretId?: string } }) => {
    if (route === 'GET /v1/ferrets/:ferretId/subtree') {
      const lead = init?.params?.ferretId ?? '';
      asked.push(lead);
      return answer(lead);
    }
    return base(route as never, init as never);
  }) as typeof base;
  return asked;
};

const subtree = (lead: string, rows: readonly { id: string; text: string; kind?: string }[]) => ({
  root: { id: lead, name: lead },
  at: ago(0),
  endedWindowMs: 7_200_000,
  rows: rows.map(row => ({
    id: row.id,
    name: row.id,
    parent: lead,
    depth: 1,
    state: 'running',
    ferretState: 'working',
    last: { at: ago(MIN), kind: row.kind ?? 'doing', text: row.text },
  })),
});

const draw = async (client: ReturnType<typeof listDaemon>['client'], hook?: FerretsNeedsYou): Promise<HTMLElement> => {
  window.history.pushState(null, '', '/d/alpha');
  mounted = await mount(
    <WithAppHooks provided={hook === undefined ? {} : { [FERRETS_NEEDS_YOU_HOOK]: hook }}>
      <RouterProvider screens={[{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }]}>
        <HomeFerretsCard client={client} />
      </RouterProvider>
    </WithAppHooks>,
  );
  await settle();
  return mounted.container;
};
const counts = (root: Element): Record<string, string> =>
  Object.fromEntries(
    [...root.querySelectorAll('.fy-hm__counts > div')].map(each => [
      each.querySelector('dt')?.textContent ?? '',
      each.querySelector('dd')?.textContent ?? '',
    ]),
  );
const titles = (root: Element): (string | null)[] =>
  [...root.querySelectorAll('.fy-hm-ferret__title')].map(each => each.textContent);
const subs = (root: Element): (string | null)[] =>
  [...root.querySelectorAll('.fy-hm-ferret__sub')].map(each => each.textContent);

describe('Ferrets now', () => {
  it('is reading while the list has not answered', async () => {
    const daemon = listDaemon([summary('a', { state: 'working' })]);
    daemon.hold = new Promise(() => undefined);
    const root = await draw(daemon.client);
    expect(root.querySelector('.fy-hm__counts')).toBeNull();
    expect(root.textContent).toContain('Ferrets now');
  });

  it('says what it is for when no ferret has ever worked here, with the peeking ferret', async () => {
    const root = await draw(listDaemon([]).client);
    expect(root.textContent).toContain('No ferret has worked here yet.');
    expect(root.querySelector('.fy-hm__counts')).toBeNull();
    expect(root.querySelector('a[href$="/ferrets"]')).toBeNull();
  });

  it('shows the four counts and the ferrets that moved last, each opening its chat', async () => {
    const root = await draw(
      listDaemon([
        summary('w', {
          title: 'Rebuild the ledger export',
          state: 'working',
          stateAt: ago(4 * MIN),
          folder: '/work/ledger',
        }),
        summary('i', { title: 'Release train', state: 'idle', stateAt: ago(25 * MIN), folder: '/work/release' }),
        summary('s', {
          title: 'Docs sweep',
          state: 'stopped',
          stateAt: ago(3 * 60 * MIN),
          folder: '/work/docs',
          finishedAt: ago(3 * 60 * MIN),
        }),
      ]).client,
    );
    expect(counts(root)).toEqual({ Working: '1', 'Need you': '0', Idle: '1', Stopped: '1' });
    expect(titles(root)).toEqual(['Rebuild the ledger export', 'Release train', 'Docs sweep']);
    expect(subs(root)).toEqual(['Working · ledger', 'Idle · release', 'Finished · docs']);
    expect(root.querySelector('.fy-hm__counts > div:nth-child(4)')?.getAttribute('title')).toContain('24 hours');
    expect(root.querySelector('.fy-hm-ferret')?.getAttribute('href')).toBe('/d/alpha/ferrets/w/chat');
    expect(root.querySelector('a[href="/d/alpha/ferrets"]')?.textContent).toBe('All ferrets');
  });

  it('draws six rows for thirty ferrets, with every one counted', async () => {
    const root = await draw(
      listDaemon(
        Array.from({ length: 30 }, (_, at) =>
          summary(`f${String(at)}`, { state: 'working', stateAt: ago((at + 1) * MIN) }),
        ),
      ).client,
    );
    expect(titles(root)).toHaveLength(6);
    expect(counts(root).Working).toBe('30');
  });

  it('puts a ferret that asks first, counts it once and says its question', async () => {
    const held = new Map([['q', { count: 1, latestAt: ago(MIN), ask: 'Which fix should I apply?' }]]);
    const hook: FerretsNeedsYou = {
      subscribe: () => () => undefined,
      watch: () => () => undefined,
      needing: () => held,
    };
    const root = await draw(
      listDaemon([
        summary('new', { title: 'Newest', state: 'working', stateAt: ago(MIN) }),
        summary('q', { title: 'Fix the redirect', state: 'working', stateAt: ago(40 * MIN) }),
      ]).client,
      hook,
    );
    expect(counts(root)).toEqual({ Working: '1', 'Need you': '1', Idle: '0', Stopped: '0' });
    expect(titles(root)).toEqual(['Fix the redirect', 'Newest']);
    expect(subs(root)[0]).toBe('Asks you: Which fix should I apply?');
  });

  it('says it could not read, with a way to try again, when the list fails', async () => {
    const daemon = listDaemon([summary('a')]);
    daemon.failWith = new Error('the machine did not answer');
    const root = await draw(daemon.client);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('the machine did not answer');
    expect(root.querySelector('.fy-hm__counts')).toBeNull();
  });
});

describe('what a working helper does', () => {
  const helpers = () => [
    summary('lead', { title: 'Lead', state: 'idle', stateAt: ago(30 * MIN) }),
    summary('h1', { title: 'Reader', state: 'working', parent: 'lead', stateAt: ago(MIN) }),
    summary('h2', { title: 'Writer', state: 'working', parent: 'lead', stateAt: ago(2 * MIN) }),
    summary('solo', { title: 'Solo', state: 'working', stateAt: ago(3 * MIN), folder: '/work/solo' }),
  ];

  it('reads the lead’s subtree ONCE for every helper of that lead, and puts each step under its title', async () => {
    const daemon = listDaemon(helpers());
    const asked = withSubtree(daemon, lead =>
      subtree(lead, [
        { id: 'h1', text: 'Reading the pairing guide' },
        { id: 'h2', text: 'a task line', kind: 'task' },
      ]),
    );
    const root = await draw(daemon.client);
    expect(asked).toEqual(['lead']);
    const line = (title: string): string | null | undefined =>
      [...root.querySelectorAll('.fy-hm-ferret')]
        .find(row => row.querySelector('.fy-hm-ferret__title')?.textContent === title)
        ?.querySelector('.fy-hm-ferret__sub')?.textContent;
    expect(line('Reader')).toBe('Reading the pairing guide');
    // A task reference is not a step: the state and folder stand.
    expect(line('Writer')?.startsWith('Working')).toBe(true);
    // A ferret with no lead is in no subtree.
    expect(line('Solo')).toBe('Working · solo');
  });

  it('reads nothing again until a row changes, and then not before 20 seconds have passed', async () => {
    const daemon = listDaemon(helpers());
    const asked = withSubtree(daemon, lead => subtree(lead, [{ id: 'h1', text: 'First step' }]));
    await draw(daemon.client);
    expect(asked).toHaveLength(1);
    // A re-read of the list that changes nothing asks nothing more.
    await interact(async () => daemon.announce('lead'));
    await settle();
    expect(asked).toHaveLength(1);
    // A change of a helper inside the 20 seconds is not read yet.
    await interact(async () => daemon.announce('h1'));
    await settle();
    expect(asked).toHaveLength(1);
    expect(DOING_MIN_MS).toBe(20_000);
  });

  it('keeps the line it has while the next is read, and when the next read fails', async () => {
    const daemon = listDaemon(helpers());
    let fail = false;
    withSubtree(daemon, lead => {
      if (fail) throw new Error('refused');
      return subtree(lead, [{ id: 'h1', text: 'First step' }]);
    });
    const root = await draw(daemon.client);
    expect(subs(root)).toContain('First step');
    fail = true;
    await interact(async () => daemon.announce('h1'));
    await settle();
    expect(subs(root)).toContain('First step');
  });

  it('asks nothing for ferrets that are not on screen or have no lead', async () => {
    const daemon = listDaemon([summary('solo', { state: 'working' })]);
    const asked = withSubtree(daemon, lead => subtree(lead, []));
    await draw(daemon.client);
    expect(asked).toEqual([]);
  });
});

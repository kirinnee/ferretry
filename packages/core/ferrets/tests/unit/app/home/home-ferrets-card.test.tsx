/**
 * "FERRETS NOW" ON THE FIRST PAGE, drawn over the real ferret list: reading, none ever, some, many, failed; the line under each
 * title; the read of Conversation that fills it (`ferrets.doing`: only working rows, never again until a row changes or an event
 * names it, never inside 20 seconds, never a timer); and a line that stays while the next one is read.
 */
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { RouterProvider, WithAppHooks } from '@ferretry/app/testing';
import { HomeFerretsCard } from '../../../../app/features/home/home-ferrets-card.tsx';
import {
  FERRETS_DOING_HOOK,
  FERRETS_NEEDS_YOU_HOOK,
  type FerretNeedsYou,
  type FerretsDoing,
  type FerretsNeedsYou,
} from '../../../../contract/index.ts';
import { interact, type Mounted, mount } from '../support/dom.ts';
import { listDaemon, summary } from '../list/support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  window.history.pushState(null, '', '/');
  setSystemTime();
});

/** Moves the clock the 20-second rule reads. */
const advance = (ms: number): void => {
  setSystemTime(new Date(Date.now() + ms));
};

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};
const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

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
    // No Agenda here: nobody can say which ferrets wait on a person, so that count is left out, never 0.
    expect(counts(root)).toEqual({ Working: '1', Idle: '1', Stopped: '1' });
    expect(titles(root)).toEqual(['Rebuild the ledger export', 'Release train', 'Docs sweep']);
    expect(subs(root)).toEqual(['Working · ledger', 'Idle · release', 'Finished · docs']);
    expect(root.querySelector('.fy-hm__counts > div:last-child')?.getAttribute('title')).toContain('24 hours');
    expect(root.querySelector('.fy-hm-ferret')?.getAttribute('href')).toBe('/d/alpha/ferrets/w/chat');
    expect(root.querySelector('a[href="/d/alpha/ferrets"]')?.textContent).toBe('All ferrets');
  });

  it('says 0 when Agenda is on and nobody waits', async () => {
    const nobody = new Map<string, FerretNeedsYou>();
    const on: FerretsNeedsYou = {
      subscribe: () => () => undefined,
      watch: () => () => undefined,
      needing: () => nobody,
    };
    const answered = await draw(listDaemon([summary('w', { state: 'working', stateAt: ago(MIN) })]).client, on);
    expect(counts(answered)['Ask you']).toBe('0');
  });

  it('counts a ferret parked on a person even where Agenda cannot say who waits', async () => {
    const parked = await draw(
      listDaemon([
        summary('p', { state: 'idle', stateAt: ago(MIN), waiting: { since: ago(MIN), condition: 'you to approve' } }),
        summary('w', { state: 'working', stateAt: ago(2 * MIN) }),
      ]).client,
    );
    expect(counts(parked)['Ask you']).toBe('1');
  });

  it('hands the names its list shows to the provider of needs-you, so nobody else reads the list to name a ferret', async () => {
    const nobody = new Map<string, FerretNeedsYou>();
    const told: ReadonlyMap<string, string>[] = [];
    const hook: FerretsNeedsYou = {
      subscribe: () => () => undefined,
      watch: () => () => undefined,
      needing: () => nobody,
      named: titles => void told.push(titles),
    };
    const list = listDaemon([
      summary('mxzjpc0z-3c708977', { title: 'Fix the login redirect loop', state: 'working', stateAt: ago(MIN) }),
      summary('plain', { state: 'idle', stateAt: ago(2 * MIN) }),
    ]);
    await draw(list.client, hook);
    expect(list.reads).toBe(1);
    expect(told.at(-1)?.get('mxzjpc0z-3c708977')).toBe('Fix the login redirect loop');
    // A ferret with no title is called what the list calls it.
    expect(told.at(-1)?.get('plain')).toBe('home-manager');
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
    expect(root.textContent).toContain('6 of 30 shown.');
  });

  it('puts a ferret that asks first, counts it once and says that it waits for an answer', async () => {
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
    expect(counts(root)).toEqual({ Working: '1', 'Ask you': '1', Idle: '0', Stopped: '0' });
    // The ferret that asks is counted and its question is in Needs you: it only fills a place left over.
    expect(titles(root)).toEqual(['Newest', 'Fix the redirect']);
    expect(subs(root)[1]).toBe('Waits for your answer');
    // Its state began 40 minutes ago, not its question: no time stands beside it.
    expect([...root.querySelectorAll('.fy-hm-ferret__when')].map(each => each.textContent)).toEqual(['for 1 min', '']);
  });

  it('says it could not read, with a way to try again, when the list fails', async () => {
    const daemon = listDaemon([summary('a')]);
    daemon.failWith = new Error('the machine did not answer');
    const root = await draw(daemon.client);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('the machine did not answer');
    expect(root.querySelector('.fy-hm__counts')).toBeNull();
  });
});

describe('what a working ferret does', () => {
  const ferrets = () => [
    summary('lead-a', { title: 'Lead A', state: 'working', stateAt: ago(MIN) }),
    summary('lead-b', { title: 'Lead B', state: 'working', stateAt: ago(2 * MIN), folder: '/work/ledger' }),
    summary('asleep', { title: 'Asleep', state: 'idle', stateAt: ago(3 * MIN) }),
  ];
  const line = (root: Element, title: string): string | null | undefined =>
    [...root.querySelectorAll('.fy-hm-ferret')]
      .find(row => row.querySelector('.fy-hm-ferret__title')?.textContent === title)
      ?.querySelector('.fy-hm-ferret__sub')?.textContent;

  /** A Conversation that says a step for each ferret it knows, and counts what it was asked. */
  const conversation = (steps: Record<string, string | undefined>) => {
    const asked: string[] = [];
    const state = { fail: false, steps };
    const hook: FerretsDoing = {
      doing: async ferret => {
        asked.push(ferret);
        if (state.fail) throw new Error('refused');
        return state.steps[ferret];
      },
    };
    return { asked, state, hook };
  };

  const drawWith = async (daemon: ReturnType<typeof listDaemon>, hook: FerretsDoing | undefined) => {
    window.history.pushState(null, '', '/d/alpha');
    mounted = await mount(
      <WithAppHooks provided={hook === undefined ? {} : { [FERRETS_DOING_HOOK]: hook }}>
        <RouterProvider screens={[{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }]}>
          <HomeFerretsCard client={daemon.client} />
        </RouterProvider>
      </WithAppHooks>,
    );
    await settle();
    return mounted.container;
  };

  it('shows the step of a lead, once for each working ferret on screen, and none for a ferret that is not working', async () => {
    const talk = conversation({ 'lead-a': 'Reading the pairing guide', 'lead-b': 'Edit ×2, Bash' });
    const root = await drawWith(listDaemon(ferrets()), talk.hook);
    expect(line(root, 'Lead A')).toBe('Reading the pairing guide');
    expect(line(root, 'Lead B')).toBe('Edit ×2, Bash');
    expect(line(root, 'Asleep')).toBe('Idle · home-manager');
    expect([...talk.asked].sort()).toEqual(['lead-a', 'lead-b']);
  });

  it('says today’s words, the state and the folder, when Conversation is off', async () => {
    const root = await drawWith(listDaemon(ferrets()), undefined);
    expect(line(root, 'Lead B')).toBe('Working · ledger');
  });

  it('keeps the line it has when the next read fails or finds nothing to say', async () => {
    const daemon = listDaemon(ferrets());
    const talk = conversation({ 'lead-a': 'First step' });
    const root = await drawWith(daemon, talk.hook);
    expect(line(root, 'Lead A')).toBe('First step');
    // The next reads are refused 20 seconds later: the line stays.
    talk.state.fail = true;
    await interact(async () => {
      advance(21_000);
      daemon.announce('lead-a');
    });
    await settle();
    expect(talk.asked.filter(id => id === 'lead-a')).toHaveLength(2);
    expect(line(root, 'Lead A')).toBe('First step');
    talk.state.fail = false;
    talk.state.steps = { 'lead-a': undefined };
    await interact(async () => {
      advance(21_000);
      daemon.announce('lead-a');
    });
    await settle();
    expect(talk.asked.filter(id => id === 'lead-a')).toHaveLength(3);
    expect(line(root, 'Lead A')).toBe('First step');
  });

  it('reads a ferret once for two events inside 20 seconds, and again after them', async () => {
    const daemon = listDaemon(ferrets());
    const talk = conversation({ 'lead-a': 'A step' });
    await drawWith(daemon, talk.hook);
    const reads = (): number => talk.asked.filter(id => id === 'lead-a').length;
    expect(reads()).toBe(1);
    await interact(async () => {
      daemon.announce('lead-a');
      daemon.announce('lead-a');
    });
    await settle();
    expect(reads()).toBe(1);
    await interact(async () => {
      advance(21_000);
      daemon.announce('lead-a');
    });
    await settle();
    expect(reads()).toBe(2);
  });

  it('asks nothing for a ferret that waits on the person: its line is the question', async () => {
    const held = new Map([['lead-a', { count: 1, latestAt: ago(MIN), ask: 'Which fix?' }]]);
    const talk = conversation({ 'lead-a': 'ignored', 'lead-b': 'Working on it' });
    window.history.pushState(null, '', '/d/alpha');
    mounted = await mount(
      <WithAppHooks
        provided={{
          [FERRETS_DOING_HOOK]: talk.hook,
          [FERRETS_NEEDS_YOU_HOOK]: {
            subscribe: () => () => undefined,
            watch: () => () => undefined,
            needing: () => held,
          },
        }}
      >
        <RouterProvider screens={[{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }]}>
          <HomeFerretsCard client={listDaemon(ferrets()).client} />
        </RouterProvider>
      </WithAppHooks>,
    );
    await settle();
    expect(talk.asked).toEqual(['lead-b']);
  });
});

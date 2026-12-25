/**
 * A FERRET PARKED ON THE PERSON (`home.needs` `home-parked`): the page's head must not say "Nothing needs you" above a ferret that
 * waits for the owner. Agenda on: only a parked ferret without an ask is drawn (the others are Agenda's lines). Agenda off: only
 * while Asks says a sure nothing else waits.
 */
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { NeedsBoard, useNeeds, useNeedsTotal } from '@ferretry/app';
import { RouterProvider, WithAppHooks } from '@ferretry/app/testing';
import { HomeParked } from '../../../../app/features/home/home-parked-panel.tsx';
import { parkedLines } from '../../../../app/features/home/home-parked.ts';
import {
  FERRETS_NEEDS_YOU_HOOK,
  FerretIdSchema,
  type FerretNeedsYou,
  type FerretsNeedsYou,
  type ListedFerret,
} from '../../../../contract/index.ts';
import { interact, type Mounted, mount } from '../support/dom.ts';
import { fakeSync } from '../list/fake-sync.ts';
import { listDaemon, summary } from '../list/support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};
const Total = () => {
  const { count, reading, failed } = useNeedsTotal();
  return <output data-total={`${String(count)}|${reading ? 'reading' : 'read'}|${failed.join(',')}`} />;
};
const Held = () => <output data-held={String(useNeedsTotal().held)} />;
/** Asks, saying what it says. */
const Asks = ({ said }: { readonly said: Parameters<typeof useNeeds>[1] }) => {
  useNeeds('asks.home-needs', said);
  return null;
};

const parked = (id: string, over: Record<string, unknown> = {}) =>
  summary(id, {
    state: 'idle',
    stateAt: ago(MIN),
    waiting: { since: ago(MIN), condition: 'you to approve' },
    ...over,
  });

const agendaOn = (asking: readonly string[] = []): FerretsNeedsYou => {
  const held = new Map<string, FerretNeedsYou>(
    asking.map(id => [id, { count: 1, latestAt: ago(MIN), ask: 'A question?' }]),
  );
  return { subscribe: () => () => undefined, watch: () => () => undefined, needing: () => held };
};

/** What the prompt route says of each ferret (default: it waits for nothing); a ferret idle under 100 s is looked at. */
const prompts: Record<string, unknown> = {};
afterEach(() => {
  for (const key of Object.keys(prompts)) delete prompts[key];
});

const draw = async (
  ferrets: ReturnType<typeof summary>[],
  options: { readonly hook?: FerretsNeedsYou; readonly asks?: Parameters<typeof useNeeds>[1] | 'silent' } = {},
) => {
  window.history.pushState(null, '', '/d/alpha');
  const list = listDaemon(ferrets);
  const listCall = list.client.call;
  list.client.call = (async (route: string, init?: { params?: { ferretId?: string } }) => {
    if (route !== 'GET /v1/ferrets/:ferretId/prompt')
      return await (listCall as (...a: unknown[]) => unknown)(route, init);
    const said = prompts[init?.params?.ferretId ?? ''];
    if (said instanceof Error) throw said;
    return said ?? { turnState: 'your-turn' };
  }) as typeof list.client.call;
  mounted = await mount(
    <WithAppHooks provided={options.hook === undefined ? {} : { [FERRETS_NEEDS_YOU_HOOK]: options.hook }}>
      <RouterProvider screens={[{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }]}>
        <NeedsBoard>
          <Total />
          <Held />
          {options.asks === undefined || options.asks === 'silent' ? null : <Asks said={options.asks} />}
          <HomeParked client={list.client} />
        </NeedsBoard>
      </RouterProvider>
    </WithAppHooks>,
  );
  await settle();
  const root = mounted.container;
  return {
    list,
    root,
    total: () => root.querySelector('[data-total]')?.getAttribute('data-total'),
    held: () => root.querySelector('[data-held]')?.getAttribute('data-held'),
    titles: () => [...root.querySelectorAll('.fy-need__title')].map(each => each.textContent),
    whys: () => [...root.querySelectorAll('.fy-need__why')].map(each => each.textContent),
  };
};

describe('the parked ferrets as lines', () => {
  const listed = (ferrets: ReturnType<typeof summary>[]): ListedFerret[] => ferrets as unknown as ListedFerret[];
  it('names the ferret as the list does and says what it waits for, newest first, cut at four', () => {
    const lines = parkedLines(
      listed(Array.from({ length: 6 }, (_, at) => parked(`p${String(at)}`, { stateAt: ago((at + 1) * MIN) }))),
      new Map(),
    );
    expect(lines).toHaveLength(5);
    expect(lines.at(-1)).toMatchObject({ title: '2 more ferrets wait for you', ferret: undefined });
    expect(lines[0]).toMatchObject({ why: 'Waits for you: you to approve', ferret: 'p0' });
  });
  it('leaves out a ferret with an ask on the owner, a wait for a peer or a clock, and a stopped ferret', () => {
    const lines = parkedLines(
      listed([
        parked('asks'),
        parked('peer', { waiting: { since: ago(MIN), condition: 'you', peerName: 'Zoe' } }),
        parked('clock', { waiting: { since: ago(MIN), condition: 'CI to finish' } }),
        parked('gone', { state: 'stopped' }),
        parked('open'),
      ]),
      new Map([[FerretIdSchema.parse('asks'), { count: 1, latestAt: ago(MIN), ask: 'Q' }]]),
    );
    expect(lines.map(line => line.ferret)).toEqual(['open']);
  });
});

describe('the panel', () => {
  it('Agenda on: a parked ferret without an ask gets a line, and the head cannot say nothing', async () => {
    const view = await draw([parked('p', { title: 'Release train' }), summary('w', { state: 'working' })], {
      hook: agendaOn(),
    });
    expect(view.titles()).toEqual(['Release train']);
    expect(view.whys()).toEqual(['Waits for you: you to approve']);
    expect(view.total()).toBe('1|read|');
    const open = [...view.root.querySelectorAll('button')].find(each => each.textContent === 'Open');
    await interact(async () => open?.click());
    expect(window.location.pathname).toContain('/d/alpha/ferrets/p');
  });

  it('Agenda on: a parked ferret that also has an ask is Agenda’s line, not drawn twice', async () => {
    const view = await draw([parked('p')], { hook: agendaOn(['p']) });
    expect(view.titles()).toEqual([]);
    expect(view.total()).toBe('0|read|');
  });

  it('Agenda off: drawn only on a sure 0 from Asks', async () => {
    const sure = await draw([parked('p')], { asks: 0 });
    expect(sure.titles()).toHaveLength(1);
    expect(sure.total()).toBe('1|read|');
    await mounted?.unmount();
    const some = await draw([parked('p')], { asks: 2 });
    expect(some.titles()).toEqual([]);
    expect(some.total()).toBe('2|read|');
    await mounted?.unmount();
    const failed = await draw([parked('p')], { asks: { failed: 'questions', drawn: 0 } });
    expect(failed.titles()).toEqual([]);
    expect(failed.total()).toBe('0|read|questions');
  });

  it('Agenda off: while Asks is still reading it says nothing is known (never 0)', async () => {
    const view = await draw([parked('p')], { asks: undefined });
    expect(view.titles()).toEqual([]);
    expect(view.total()).toBe('0|reading|');
    await mounted?.unmount();
    const unsure = await draw([parked('p')], { asks: { reading: true, drawn: 0 } });
    expect(unsure.total()).toBe('0|reading|');
  });

  it('answers reading while the list is read, and failed when it cannot be', async () => {
    window.history.pushState(null, '', '/d/alpha');
    const list = listDaemon([parked('p')]);
    list.failWith = new Error('down');
    mounted = await mount(
      <WithAppHooks provided={{ [FERRETS_NEEDS_YOU_HOOK]: agendaOn() }}>
        <RouterProvider screens={[]}>
          <NeedsBoard>
            <Total />
            <HomeParked client={list.client} />
          </NeedsBoard>
        </RouterProvider>
      </WithAppHooks>,
    );
    await settle();
    expect(mounted.container.querySelector('[data-total]')?.getAttribute('data-total')).toBe('0|read|ferrets');
  });
});

describe('a ferret that just asked something (its first minute, no line yet)', () => {
  it('holds the head with a "just asked" word instead of "nothing", while it is idle under 100 s and stopped on a question', async () => {
    prompts.q = { turnState: 'needs-input' };
    const view = await draw([summary('q', { state: 'idle', stateAt: ago(10_000) })], { hook: agendaOn() });
    expect(view.total()).toBe('0|reading|');
    expect(view.held()).toBe('true');
  });

  it('says nothing is held when the recent ferret waits for nothing, and when the prompt read is refused', async () => {
    const calm = await draw([summary('c', { state: 'idle', stateAt: ago(10_000) })], { hook: agendaOn() });
    expect(calm.total()).toBe('0|read|');
    expect(calm.held()).toBe('false');
    await mounted?.unmount();
    prompts.r = Object.assign(new Error('no'), { status: 403 });
    const refused = await draw([summary('r', { state: 'idle', stateAt: ago(10_000) })], { hook: agendaOn() });
    expect(refused.total()).toBe('0|read|');
  });

  it('holds the all-clear back while a prompt read fails (not known is not "nothing")', async () => {
    prompts.f = new Error('down');
    const view = await draw([summary('f', { state: 'idle', stateAt: ago(10_000) })], { hook: agendaOn() });
    expect(view.total()).toBe('0|reading|');
  });
});

describe('a list from Device Sync (a new array at every draw)', () => {
  it('is read once for a just idle ferret, then settles on "nothing held" and keeps settled', async () => {
    window.history.pushState(null, '', '/d/alpha');
    const fake = fakeSync();
    const idleAt = ago(10_000);
    fake.setFleet([summary('q', { state: 'idle', stateAt: idleAt })]);
    const list = listDaemon([]);
    const listCall = list.client.call;
    let promptReads = 0;
    list.client.call = (async (route: string, init?: unknown) => {
      if (route !== 'GET /v1/ferrets/:ferretId/prompt')
        return await (listCall as (...a: unknown[]) => unknown)(route, init);
      promptReads += 1;
      return { turnState: 'your-turn' };
    }) as typeof list.client.call;
    mounted = await mount(
      <WithAppHooks provided={{ [FERRETS_NEEDS_YOU_HOOK]: agendaOn() }} sync={() => fake.sync}>
        <RouterProvider screens={[]}>
          <NeedsBoard>
            <Total />
            <Held />
            <HomeParked client={list.client} />
          </NeedsBoard>
        </RouterProvider>
      </WithAppHooks>,
    );
    await settle();
    const total = () => mounted?.container.querySelector('[data-total]')?.getAttribute('data-total');
    expect(total()).toBe('0|read|');
    expect(promptReads).toBe(1);
    // The list moves (a ferret that is not idle changes): another array, the same idle ferrets, no new read and no flip.
    fake.setFleet([summary('q', { state: 'idle', stateAt: idleAt }), summary('w', { state: 'working' })]);
    await settle();
    expect(total()).toBe('0|read|');
    expect(promptReads).toBe(1);
  });
});

describe('a list kept from an earlier visit is not "now" (round 4)', () => {
  it('lines stand and the head hears reading until the tab shown again has read the list', async () => {
    const start = Date.now();
    const view = await draw([parked('p')], { hook: agendaOn() });
    try {
      expect(view.total()).toBe('1|read|');
      setSystemTime(new Date(start + 60 * 60_000));
      let release: () => void = () => undefined;
      view.list.hold = new Promise<void>(resolve => {
        release = resolve;
      });
      await interact(async () => void document.dispatchEvent(new Event('visibilitychange')));
      await settle();
      expect(view.titles()).toHaveLength(1);
      expect(view.total()).toBe('1|reading|');
      view.list.hold = undefined;
      release();
      await settle();
      expect(view.total()).toBe('1|read|');
    } finally {
      setSystemTime();
    }
  });
});

describe('a list whose newest read failed', () => {
  it('is "could not check", not "checking" for good', async () => {
    const view = await draw([summary('w', { state: 'working' })], { hook: agendaOn() });
    expect(view.total()).toBe('0|read|');
    view.list.failWith = new Error('down');
    await interact(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(view.total()).toBe('0|read|ferrets');
  });
});

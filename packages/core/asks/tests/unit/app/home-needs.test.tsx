/**
 * ASKS ON A COMPUTER'S FIRST PAGE (`home.needs`), Agenda OFF: the cards the Requests modal lists, as lines. Reading, nothing,
 * some, many, failed; a button that opens that card in the modal; and nothing at all (a 0) while Agenda is on.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  NeedsBoard,
  type RequestCard,
  type RequestKind,
  useNeedsTotal,
  useRegisterRequestKind,
  requestOpens,
} from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, must, WithAppHooks } from '@ferretry/app/testing';
import { HomeNeeds } from '../../../app/features/home/home-needs-panel.tsx';
import { HOME_REQUEST_CAP, homeRequestLines } from '../../../app/features/home/home-requests.ts';

ensureDom();

const DAEMON = 'alpha';
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const card = (key: string, patch: Partial<RequestCard> = {}): RequestCard => ({
  key,
  ask: `A${key}`,
  pending: true,
  rank: 1,
  raisedAt: `2026-12-23T10:0${key}:00.000Z`,
  title: `Card ${key}`,
  render: () => null,
  ...patch,
});

function Register({ kind }: { readonly kind: RequestKind }) {
  useRegisterRequestKind(DAEMON, 'fake', kind);
  return null;
}
const Total = () => {
  const { count, reading, failed } = useNeedsTotal();
  return <output data-total={`${String(count)}|${reading ? 'reading' : 'read'}|${failed.join(',')}`} />;
};
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 4; turn += 1)
    await interact(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
};

const draw = async (kind: RequestKind | undefined, provided: Record<string, unknown> = {}) => {
  mounted = await mount(
    <WithAppHooks provided={provided}>
      <NeedsBoard>
        <Total />
        {kind === undefined ? null : <Register kind={kind} />}
        <HomeNeeds daemon={DAEMON} />
      </NeedsBoard>
    </WithAppHooks>,
  );
  await settle();
  const root = mounted.container;
  return {
    root,
    total: () => root.querySelector('[data-total]')?.getAttribute('data-total'),
    titles: () => [...root.querySelectorAll('.fy-need__title')].map(each => each.textContent),
  };
};
const listing = (cards: readonly RequestCard[]): RequestKind & { reads: () => number } => {
  let reads = 0;
  return {
    list: async () => {
      reads += 1;
      return cards;
    },
    reads: () => reads,
  };
};

describe('the lines Asks draws', () => {
  it('lists waiting cards by rank, then newest, and leaves out a card that no longer waits or cannot be named', () => {
    const lines = homeRequestLines([
      card('1'),
      card('2', { rank: 0 }),
      card('3', { pending: false }),
      card('4', { ask: undefined as never }),
      card('5', { raisedAt: '2026-12-23T11:00:00.000Z' }),
    ]);
    expect(lines.map(line => [line.title, line.tone])).toEqual([
      ['Card 2', 'warn'],
      ['Card 5', 'accent'],
      ['Card 1', 'accent'],
    ]);
  });

  it('cuts at four and says how many more wait', () => {
    const lines = homeRequestLines(Array.from({ length: 7 }, (_, at) => card(String(at + 1))));
    expect(lines).toHaveLength(HOME_REQUEST_CAP + 1);
    expect(lines.at(-1)?.title).toBe('3 more requests wait for you');
  });
});

describe('the panel (Agenda off)', () => {
  it('is still reading while a kind has not answered', async () => {
    const view = await draw({ list: () => new Promise(() => undefined) });
    expect(view.total()).toBe('0|reading|');
  });

  it('says 0 and draws nothing when nothing waits', async () => {
    const view = await draw(listing([]));
    expect(view.titles()).toEqual([]);
    expect(view.total()).toBe('0|read|');
  });

  it('draws one line per waiting card; its button opens that card in the modal', async () => {
    const kind = listing([card('1', { title: 'Type the Claude code' })]);
    const view = await draw(kind);
    expect(view.titles()).toEqual(['Type the Claude code']);
    expect(view.total()).toBe('1|read|');
    const button = [...view.root.querySelectorAll('button')].find(each => each.textContent === 'Answer');
    await interact(() => must(button, 'the Answer button').click());
    expect(requestOpens.take(DAEMON)).toBe('A1');
    expect(kind.reads()).toBe(1);
  });

  it('counts the lines it drew when many wait', async () => {
    const view = await draw(listing(Array.from({ length: 6 }, (_, at) => card(String(at + 1)))));
    expect(view.total()).toBe(`${String(HOME_REQUEST_CAP + 1)}|read|`);
  });

  it('says it could not read when every kind fails', async () => {
    const view = await draw({ list: () => Promise.reject(new Error('no')) });
    expect(view.total()).toBe('0|read|requests');
  });

  it('reads a kind again when it says it changed, never on a timer', async () => {
    let changed: (() => void) | undefined;
    let cards: readonly RequestCard[] = [];
    const kind: RequestKind = {
      list: async () => cards,
      subscribe: listener => {
        changed = listener;
        return () => undefined;
      },
    };
    const view = await draw(kind);
    expect(view.titles()).toEqual([]);
    cards = [card('1')];
    await interact(() => changed?.());
    await settle();
    expect(view.titles()).toEqual(['Card 1']);
  });

  it('draws nothing, reads nothing and says 0 while Agenda is on', async () => {
    const kind = listing([card('1')]);
    const view = await draw(kind, {
      'ferrets.needs-you': { subscribe: () => () => undefined, watch: () => () => undefined, needing: () => new Map() },
    });
    expect(view.titles()).toEqual([]);
    expect(view.total()).toBe('0|read|');
    expect(kind.reads()).toBe(0);
  });
});

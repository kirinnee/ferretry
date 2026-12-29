/**
 * ASKS ON A COMPUTER'S FIRST PAGE (`home.needs`), Agenda OFF: the cards the Requests modal lists, as lines. Reading, nothing,
 * some, many, failed; a button that opens that card in the modal; and nothing at all (a 0) while Agenda is on.
 */
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { type ReactNode, useState } from 'react';
import {
  NeedsBoard,
  type RequestCard,
  type RequestKind,
  useNeeds,
  useNeedsTotal,
  useRegisterRequestKind,
  requestOpens,
} from '@ferretry/app';
import {
  ensureDom,
  installManualClock,
  interact,
  type Mounted,
  mount,
  must,
  RouterProvider,
  WithAppHooks,
  WithViewPlace,
} from '@ferretry/app/testing';
import { scriptedSync, summaryOf } from './support-sync.ts';
import { HomeNeeds } from '../../../app/features/home/home-needs-panel.tsx';
import { listKind, REUSE_MS } from '../../../app/features/requests/kind-reads.ts';
import { RequestsHost } from '../../../app/features/requests/requests-host.tsx';
import { HOME_REQUEST_CAP, homeRequestLines, unexplainedBy } from '../../../app/features/home/home-requests.ts';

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

/** A card the modal cannot be told to open: it names no ask. */
const withoutAsk = ({ ask: _ask, ...rest }: RequestCard): RequestCard => rest;

function Register({ kind, name = 'fake' }: { readonly kind: RequestKind; readonly name?: string }) {
  useRegisterRequestKind(DAEMON, name, kind);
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

/** The summary the machine says: no question waits (so the cards are what is drawn) unless a test says otherwise. */
const NO_QUESTIONS = summaryOf({});

/** The copy this device kept from last time, not confirmed by the machine, and where the link stands. */
interface KeptSummary {
  readonly stale: ReturnType<typeof summaryOf>;
  readonly connection?: 'connecting' | 'live' | 'offline';
}
const isKept = (value: ReturnType<typeof summaryOf> | KeptSummary): value is KeptSummary =>
  typeof value === 'object' && value !== null && 'stale' in value;

const draw = async (
  kind: RequestKind | readonly RequestKind[] | undefined,
  provided: Record<string, unknown> = {},
  summary: ReturnType<typeof summaryOf> | 'none' | 'polled' | KeptSummary = NO_QUESTIONS,
  /** Other places on the page, saying what they say. */
  extra: ReactNode = null,
) => {
  const sync = scriptedSync();
  if (isKept(summary)) {
    sync.put('agenda:summary', { status: 'stale', value: summary.stale, asOf: 1 });
    sync.setConnection(summary.connection ?? 'live');
  } else if (summary !== 'none' && summary !== 'polled') sync.put('agenda:summary', { value: summary });
  if (summary === 'polled') sync.setMode('polled');
  window.history.pushState(null, '', '/d/alpha');
  mounted = await mount(
    <WithAppHooks provided={provided} sync={() => sync.sync}>
      <RouterProvider screens={[{ plugin: 'asks', id: 'asks', path: 'asks', label: 'Waiting on you' }]}>
        <NeedsBoard>
          <Total />
          {kind === undefined
            ? null
            : [kind].flat().map((each, at) => <Register key={String(at)} kind={each} name={`fake${String(at)}`} />)}
          {extra}
          <HomeNeeds daemon={DAEMON} />
        </NeedsBoard>
      </RouterProvider>
    </WithAppHooks>,
  );
  await settle();
  const root = mounted.container;
  return {
    root,
    sync,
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
      withoutAsk(card('4')),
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

  it('says "1 more request waits for you" for a single one over the cap', () => {
    const lines = homeRequestLines(Array.from({ length: 5 }, (_, at) => card(String(at + 1))));
    expect(lines.at(-1)?.title).toBe('1 more request waits for you');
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
    // Not "nothing": its own line says the requests could not be checked, and that is one line.
    expect(view.total()).toBe('1|reading|');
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

  it('draws the Requests while Agenda is on (Agenda leaves them out of its own lines), reads each kind once, and says no question', async () => {
    const kind = listing([card('1')]);
    const view = await draw(kind, {
      'ferrets.needs-you': { subscribe: () => () => undefined, watch: () => () => undefined, needing: () => new Map() },
    });
    expect(view.titles()).toEqual(['Card 1']);
    expect(view.total()).toBe('1|read|');
    expect(kind.reads()).toBe(1);
  });

  it('says 0 and draws nothing while Agenda is on and no Request waits', async () => {
    const view = await draw(listing([]), {
      'ferrets.needs-you': { subscribe: () => () => undefined, watch: () => () => undefined, needing: () => new Map() },
    });
    expect(view.titles()).toEqual([]);
    expect(view.total()).toBe('0|read|');
  });
});

describe('one read of a kind, shared', () => {
  it('is read ONCE when the Requests modal and the first page both open, not once each', async () => {
    // The window's own watch and its slow reads stand on a clock nobody moves here: no real time counts.
    const clock = installManualClock();
    try {
      const kind = listing([card('1')]);
      mounted = await mount(
        <NeedsBoard>
          <Register kind={kind} />
          <RequestsHost client={{} as never} daemon={DAEMON} />
          <HomeNeeds daemon={DAEMON} />
        </NeedsBoard>,
      );
      await settle();
      expect(kind.reads()).toBe(1);
      await mounted.unmount();
      mounted = null;
    } finally {
      clock.restore();
    }
  });

  it('joins a read that is out, reuses a young answer, and reads again for a reader that heard a change', async () => {
    let reads = 0;
    let open: (() => void) | undefined;
    const kind: RequestKind = {
      list: () => {
        reads += 1;
        return new Promise(resolve => {
          open = () => resolve([]);
        });
      },
    };
    let now = 1_000;
    const at = { now: () => now };
    const first = listKind(kind, at);
    const second = listKind(kind, at);
    expect(reads).toBe(1);
    open?.();
    await Promise.all([first, second]);
    now += REUSE_MS - 1;
    await listKind(kind, at);
    expect(reads).toBe(1);
    now += 2;
    const later = listKind(kind, at);
    expect(reads).toBe(2);
    open?.();
    await later;
    const heard = listKind(kind, { ...at, fresh: true });
    expect(reads).toBe(3);
    open?.();
    await heard;
  });

  it('does not keep a failed read: the next ask tries again', async () => {
    let reads = 0;
    const kind: RequestKind = {
      list: async () => {
        reads += 1;
        if (reads === 1) throw new Error('no');
        return [];
      },
    };
    await expect(listKind(kind)).rejects.toThrow('no');
    await expect(listKind(kind)).resolves.toEqual([]);
    expect(reads).toBe(2);
  });
});

describe('the questions of the ferrets (Agenda off)', () => {
  const whys = (root: Element): (string | null)[] =>
    [...root.querySelectorAll('.fy-need__why')].map(each => each.textContent);

  it('is still reading until the machine has said how many wait', async () => {
    const view = await draw(listing([]), {}, 'none');
    expect(view.total()).toBe('0|reading|');
    expect(view.titles()).toEqual([]);
  });

  it('draws nothing and says 0 when no question waits', async () => {
    const view = await draw(listing([]));
    expect(view.titles()).toEqual([]);
    expect(view.total()).toBe('0|read|');
    expect(view.sync.followed).toEqual(['agenda:summary']);
    expect(view.sync.registered).toEqual(['agenda']);
  });

  it('draws ONE line for one question, counts it as 1, and its button opens Waiting on you', async () => {
    const view = await draw(listing([]), {}, summaryOf({ form: 1 }));
    expect(view.titles()).toEqual(['1 question waits for you']);
    expect(whys(view.root)).toEqual(['Your ferret asked it.']);
    expect(view.total()).toBe('1|read|');
    const button = [...view.root.querySelectorAll('button')].find(each => each.textContent === 'Answer');
    await interact(() => must(button, 'the Answer button').click());
    expect(window.location.pathname).toBe('/d/alpha/asks');
  });

  it('draws one line for three questions of different kinds, still counted as 1', async () => {
    const view = await draw(listing([]), {}, summaryOf({ form: 1, reply: 1, yesno: 1 }));
    expect(view.titles()).toEqual(['3 questions wait for you']);
    expect(whys(view.root)).toEqual(['Your ferrets asked them.']);
    expect(view.total()).toBe('1|read|');
  });

  it('does not count a card of the modal twice: a password beside a question is the card line and one question', async () => {
    const view = await draw(
      listing([card('1', { title: 'Type the password' })]),
      {},
      summaryOf({ input: 1, form: 1, notice: 4 }),
    );
    expect(view.titles()).toEqual(['1 question waits for you', 'Type the password']);
    expect(view.total()).toBe('2|read|');
  });

  it('says so when a ferret waits at a permission prompt or dialog (kind task): never 0', async () => {
    const view = await draw(listing([]), {}, summaryOf({ task: 1 }));
    expect(view.titles()).toEqual(['1 more thing waits for you']);
    expect(view.total()).toBe('1|read|');
    const button = [...view.root.querySelectorAll('button')].find(each => each.textContent === 'Open');
    await interact(() => must(button, 'the Open button').click());
    expect(window.location.pathname).toBe('/d/alpha/asks');
  });

  it('counts only what no card explains: two cards explain the codes and sign-ins, a prompt and a permission remain', async () => {
    const view = await draw(
      listing([card('1', { title: 'Type the code' }), card('2', { title: 'Approve the sign-in' })]),
      {},
      summaryOf({ input: 1, task: 2, permission: 1, notice: 3 }),
    );
    expect(view.titles()).toEqual(['2 more things wait for you', 'Approve the sign-in', 'Type the code']);
    expect(view.total()).toBe('3|read|');
  });

  it('lets no card hide a waiting ferret that the card does not explain: one already answered, one raised as a notice', async () => {
    const answered = await draw(listing([card('1', { pending: false })]), {}, summaryOf({ task: 1 }));
    expect(answered.titles()).toEqual(['1 more thing waits for you']);
    expect(answered.total()).toBe('1|read|');
    await mounted?.unmount();
    const phone = await draw(
      listing([card('1', { title: 'Approve on your phone', raisedAsNotice: true })]),
      {},
      summaryOf({ task: 1, notice: 1 }),
    );
    expect(phone.titles()).toEqual(['1 more thing waits for you', 'Approve on your phone']);
    expect(phone.total()).toBe('2|read|');
  });

  it('says a one-off request once: its own line stands, so its small agenda is not one more thing', async () => {
    const phone = () => listing([card('1', { title: 'Approve on your phone', raisedAsNotice: true })]);
    const once = await draw(phone(), {}, summaryOf({ oneoff: 1, notice: 1 }));
    expect(once.titles()).toEqual(['Approve on your phone']);
    expect(once.total()).toBe('1|read|');
    await mounted?.unmount();
    // Nothing else is hidden by it: a ferret's permission and another agenda are still said.
    const beside = await draw(phone(), {}, summaryOf({ oneoff: 1, agenda: 1, permission: 1, notice: 1 }));
    expect(beside.titles()).toEqual(['2 more things wait for you', 'Approve on your phone']);
  });

  it('is no all-clear when a one-off request waits and no line says it (a device that may not read the codes)', async () => {
    const view = await draw(listing([]), {}, summaryOf({ oneoff: 1, notice: 1 }));
    expect(view.titles()).toEqual(['1 more thing waits for you']);
    expect(view.total()).toBe('1|read|');
  });

  it('counts nothing when the only asks are cards that the page draws and notices that ask nothing', async () => {
    const view = await draw(listing([card('1')]), {}, summaryOf({ input: 1, notice: 2 }));
    expect(view.titles()).toEqual(['Card 1']);
    expect(view.total()).toBe('1|read|');
    await mounted?.unmount();
    const notices = await draw(listing([]), {}, summaryOf({ notice: 2, topic: 1 }));
    expect(notices.titles()).toEqual([]);
    expect(notices.total()).toBe('0|read|');
  });

  it('is no all-clear when the object is not there: failed, never 0', async () => {
    const refused = await draw(listing([]), {}, 'polled');
    expect(refused.total()).toBe('0|read|questions');
    await mounted?.unmount();
    const gone = await draw(listing([]));
    gone.sync.put('agenda:summary', { status: 'gone', value: undefined });
    await settle();
    expect(gone.total()).toBe('0|read|questions');
  });

  it('follows the machine live: the line appears and goes with the count', async () => {
    const view = await draw(listing([]));
    expect(view.titles()).toEqual([]);
    await interact(async () => view.sync.put('agenda:summary', { value: summaryOf({ choice: 2 }) }));
    expect(view.titles()).toEqual(['2 questions wait for you']);
    await interact(async () => view.sync.put('agenda:summary', { value: summaryOf({}) }));
    expect(view.titles()).toEqual([]);
  });

  it('reads no summary while Agenda is on', async () => {
    const view = await draw(
      listing([]),
      {
        'ferrets.needs-you': {
          subscribe: () => () => undefined,
          watch: () => () => undefined,
          needing: () => new Map(),
        },
      },
      summaryOf({ form: 3 }),
    );
    expect(view.titles()).toEqual([]);
    expect(view.total()).toBe('0|read|');
    expect(view.sync.followed).toEqual([]);
  });
});

describe('several kinds of request cards', () => {
  const never: RequestKind = { list: () => new Promise(() => undefined) };
  const broken: RequestKind = { list: () => Promise.reject(new Error('no')) };

  it('one kind that answered with none does not make an all-clear while another is still reading', async () => {
    const view = await draw([listing([]), never]);
    expect(view.total()).toBe('0|reading|');
  });

  it('one kind that answered with none does not make an all-clear when another failed', async () => {
    const view = await draw([listing([]), broken]);
    // Not "nothing": its own line says the requests could not be checked, and that is one line.
    expect(view.total()).toBe('1|reading|');
  });

  it('shows the cards that exist at once while another kind is still reading', async () => {
    const view = await draw([listing([card('1', { title: 'Type the password' })]), never]);
    expect(view.titles()).toEqual(['Type the password']);
    // The card stands, but the count is not final while a kind still reads.
    expect(view.total()).toBe('1|reading|');
  });

  it('shows the cards AND says what could not be checked when one kind failed', async () => {
    const view = await draw(
      [listing([card('1', { title: 'Type the password' })]), broken],
      {},
      summaryOf({ input: 1, task: 1 }),
    );
    expect(view.titles()).toEqual(['Type the password', 'Some requests could not be checked']);
    expect(view.total()).toBe('2|reading|');
  });

  it('says that some cannot be shown where their part of the app is closed, and offers no try that cannot help', async () => {
    const closed: RequestKind = { closed: true, list: async () => [] };
    const view = await draw([listing([]), closed]);
    expect(view.titles()).toEqual(['Some requests cannot be shown']);
    // Never the all-clear: something may wait there.
    expect(view.total()).toBe('1|reading|');
    expect([...view.root.querySelectorAll('button')].map(each => each.textContent)).not.toContain('Try again');
  });

  it('reads the failed kind again when the person asks, and the line goes when it answers', async () => {
    let answer: 'fail' | 'ok' = 'fail';
    const flaky: RequestKind = {
      list: async () => {
        if (answer === 'fail') throw new Error('no');
        return [card('2', { title: 'Approve the sign-in' })];
      },
    };
    const view = await draw([listing([card('1', { title: 'Type the password' })]), flaky]);
    expect(view.titles()).toContain('Some requests could not be checked');
    answer = 'ok';
    const button = [...view.root.querySelectorAll('button')].find(each => each.textContent === 'Try again');
    await interact(() => must(button, 'the Try again button').click());
    await settle();
    expect(view.titles()).toEqual(['Approve the sign-in', 'Type the password']);
  });
});

describe('what is not final is not an all-clear (round 4)', () => {
  /** Another place on the page, saying what it says (Warden, here). */
  const Other = ({ id, said }: { readonly id: string; readonly said: Parameters<typeof useNeeds>[1] }) => {
    useNeeds(id, said);
    return null;
  };

  it('a saved copy of the summary that says none is not the machine’s answer: reading, and failed while the link is down', async () => {
    const reading = await draw(listing([]), {}, { stale: summaryOf({}) });
    expect(reading.total()).toBe('0|reading|');
    await mounted?.unmount();
    const down = await draw(listing([]), {}, { stale: summaryOf({}), connection: 'offline' });
    expect(down.total()).toBe('0|read|questions');
  });

  it('a saved copy WITH questions draws them, and says they are not final', async () => {
    const view = await draw(listing([]), {}, { stale: summaryOf({ form: 2 }) });
    expect(view.titles()).toEqual(['2 questions wait for you']);
    expect(view.total()).toBe('1|reading|');
    // The machine confirms: the same words, now final.
    await interact(async () => view.sync.put('agenda:summary', { value: summaryOf({ form: 2 }) }));
    expect(view.total()).toBe('1|read|');
  });

  it('does not say "more things wait" while another kind of card is still being read, then says it once all answered', async () => {
    let answer: (() => void) | undefined;
    const slow: RequestKind = {
      list: () =>
        new Promise(resolve => {
          answer = () => resolve([]);
        }),
    };
    const view = await draw(
      [listing([card('1', { title: 'Type the password' })]), slow],
      {},
      summaryOf({ input: 1, task: 1 }),
    );
    expect(view.titles()).toEqual(['Type the password']);
    expect(view.total()).toBe('1|reading|');
    await interact(async () => answer?.());
    await settle();
    expect(view.titles()).toEqual(['1 more thing waits for you', 'Type the password']);
    expect(view.total()).toBe('2|read|');
  });

  it('waits for the other places before it says "more things wait", and takes off the asks they stand for', async () => {
    // Warden's "Disk is nearly full" is a task on the owner and Warden draws its own line for it.
    const reading = await draw(listing([]), {}, summaryOf({ task: 1 }), <Other id="warden.home" said={undefined} />);
    expect(reading.titles()).toEqual([]);
    expect(reading.total()).toBe('0|reading|');
    await mounted?.unmount();
    const standing = await draw(
      listing([]),
      {},
      summaryOf({ task: 1 }),
      <Other id="warden.home" said={{ drawn: 1, asks: 1 }} />,
    );
    expect(standing.titles()).toEqual([]);
    expect(standing.total()).toBe('1|read|');
    await mounted?.unmount();
    // Still said when Warden stands for fewer than wait.
    const more = await draw(
      listing([]),
      {},
      summaryOf({ task: 3 }),
      <Other id="warden.home" said={{ drawn: 1, asks: 1 }} />,
    );
    expect(more.titles()).toEqual(['2 more things wait for you']);
  });

  it('says a one-off request of another place (a login to sign in again) only when that place draws no line', async () => {
    const drawn = await draw(listing([]), {}, summaryOf({ oneoff: 1, notice: 1 }), <Other id="logins.home" said={1} />);
    expect(drawn.titles()).toEqual([]);
    expect(drawn.total()).toBe('1|read|');
    await mounted?.unmount();
    const silent = await draw(
      listing([]),
      {},
      summaryOf({ oneoff: 1, notice: 1 }),
      <Other id="logins.home" said={0} />,
    );
    expect(silent.titles()).toEqual(['1 more thing waits for you']);
  });

  it('does not wait for a place that itself waits for Asks (parked ferrets), or the two would wait for each other', async () => {
    const view = await draw(
      listing([]),
      {},
      summaryOf({ task: 1 }),
      <Other id="ferrets.home-parked" said={undefined} />,
    );
    expect(view.titles()).toEqual(['1 more thing waits for you']);
  });

  it('a page with no card and a failed kind offers Try again in its own line', async () => {
    const view = await draw([listing([]), { list: () => Promise.reject(new Error('no')) }]);
    expect(view.titles()).toEqual(['Could not check your requests']);
    expect(view.total()).toBe('1|reading|');
    expect([...view.root.querySelectorAll('button')].map(each => each.textContent)).toEqual(['Try again']);
  });

  it('says nothing about requests this device may never see; one it must unlock for, or nobody can say, stays "could not check"', async () => {
    const refusing = (code: string): RequestKind => ({
      list: () => Promise.reject(Object.assign(new Error('refused'), { status: 403, code })),
    });
    // A device that only reads and chats: every kind is refused for good.
    const limited = await draw([refusing('grant_device_not_granted'), refusing('grant_not_granted')]);
    expect(limited.titles()).toEqual([]);
    expect(limited.total()).toBe('0|read|');
    for (const code of ['grant_step_up_required', 'grant_undetermined', 'forbidden']) {
      await mounted?.unmount();
      const locked = await draw([refusing('grant_device_not_granted'), refusing(code)]);
      expect(locked.titles(), code).toEqual(['Could not check your requests']);
    }
  });

  it('reads a kind that failed again when the computer comes back (and one read before the gap)', async () => {
    let broken = true;
    let reads = 0;
    const kind: RequestKind = {
      list: async () => {
        reads += 1;
        if (broken) throw new Error('down');
        return [];
      },
    };
    const sync = scriptedSync();
    sync.put('agenda:summary', { value: summaryOf({}) });
    let set: (online: boolean) => void = () => undefined;
    const Page = () => {
      const [online, setOnline] = useState(true);
      set = setOnline;
      return (
        <WithViewPlace place={placeOf(online)}>
          <NeedsBoard>
            <Total />
            <Register kind={kind} name="k" />
            <HomeNeeds daemon={DAEMON} />
          </NeedsBoard>
        </WithViewPlace>
      );
    };
    mounted = await mount(
      <WithAppHooks provided={{}} sync={() => sync.sync}>
        <RouterProvider screens={[]}>
          <Page />
        </RouterProvider>
      </WithAppHooks>,
    );
    await settle();
    const total = () => mounted?.container.querySelector('[data-total]')?.getAttribute('data-total');
    expect(total()).toBe('1|reading|');
    const before = reads;
    broken = false;
    await interact(async () => set(false));
    await interact(async () => set(true));
    await settle();
    expect(reads).toBeGreaterThan(before);
    expect(total()).toBe('0|read|');
  });
});

const placeOf = (online: boolean) =>
  ({
    daemon: DAEMON,
    machine: 'x',
    online,
    authority: () => ({ kind: 'open' }),
    authorityOf: () => ({ kind: 'open' }),
    press: (act: () => void) => act(),
  }) as never;

describe('a link that was down for a moment', () => {
  /** The page with its link in the test's hand, and a kind whose every read the test answers itself. */
  const opened = async () => {
    const reads: ((cards: readonly RequestCard[]) => void)[] = [];
    const kind: RequestKind = { list: () => new Promise(resolve => void reads.push(resolve)) };
    const sync = scriptedSync();
    sync.put('agenda:summary', { value: summaryOf({}) });
    let set: (online: boolean) => void = () => undefined;
    const Page = () => {
      const [online, setOnline] = useState(true);
      set = setOnline;
      return (
        <WithViewPlace place={placeOf(online)}>
          <NeedsBoard>
            <Total />
            <Register kind={kind} name="k" />
            <HomeNeeds daemon={DAEMON} />
          </NeedsBoard>
        </WithViewPlace>
      );
    };
    mounted = await mount(
      <WithAppHooks provided={{}} sync={() => sync.sync}>
        <RouterProvider screens={[]}>
          <Page />
        </RouterProvider>
      </WithAppHooks>,
    );
    await settle();
    return {
      reads,
      answer: async (at: number, cards: readonly RequestCard[]) => {
        await interact(async () => reads[at]?.(cards));
        await settle();
      },
      drop: async () => {
        await interact(async () => set(false));
        await interact(async () => new Promise(resolve => setTimeout(resolve, 5)));
        await interact(async () => set(true));
        await settle();
      },
      total: () => mounted?.container.querySelector('[data-total]')?.getAttribute('data-total'),
    };
  };

  it('reads every kind again, though it answered a second ago: what was raised meanwhile was heard by nobody', async () => {
    const page = await opened();
    await page.answer(0, []);
    expect(page.total()).toBe('0|read|');
    await page.drop();
    expect(page.reads).toHaveLength(2);
    expect(page.total()).toBe('0|reading|');
    await page.answer(1, [card('1', { title: 'A phone wants in' })]);
    expect(page.total()).toBe('1|read|');
    expect(page.reads).toHaveLength(2);
  });

  it('does not take a read that was out through the gap as the last word: one more follows', async () => {
    const page = await opened();
    await page.drop();
    expect(page.reads).toHaveLength(1);
    await page.answer(0, []);
    expect(page.total()).toBe('0|reading|');
    expect(page.reads).toHaveLength(2);
    await page.answer(1, []);
    expect(page.total()).toBe('0|read|');
    expect(page.reads).toHaveLength(2);
  });
});

describe('an answer kept from before the tab was hidden is not "now" (round 4)', () => {
  it('a kind read long ago is read again when the tab is shown, and the head hears reading until it is in', async () => {
    const start = Date.now();
    let reads = 0;
    let answer: (() => void) | undefined;
    let slow = false;
    const kind: RequestKind = {
      list: () => {
        reads += 1;
        if (!slow) return Promise.resolve([card('1', { title: 'Type the password' })]);
        return new Promise(resolve => {
          answer = () => resolve([]);
        });
      },
    };
    const view = await draw(kind);
    expect(view.total()).toBe('1|read|');
    expect(reads).toBe(1);
    try {
      setSystemTime(new Date(start + 60 * 60_000));
      slow = true;
      await interact(async () => void document.dispatchEvent(new Event('visibilitychange')));
      await settle();
      expect(reads).toBe(2);
      // The card from the old read still stands; the head does not call it final.
      expect(view.titles()).toEqual(['Type the password']);
      expect(view.total()).toBe('1|reading|');
      await interact(async () => answer?.());
      await settle();
      expect(view.titles()).toEqual([]);
      expect(view.total()).toBe('0|read|');
    } finally {
      setSystemTime();
    }
  });

  it('an answer read a moment ago counts as now: showing the tab again reads nothing', async () => {
    const kind = listing([card('1')]);
    const view = await draw(kind);
    await interact(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(kind.reads()).toBe(1);
    expect(view.total()).toBe('1|read|');
  });
});

describe('"1 more thing waits" while another place reads again', () => {
  it('stands, as an answer that is not final, instead of going and coming back', async () => {
    let said: Parameters<typeof useNeeds>[1] = 0;
    let poke: () => void = () => undefined;
    const Other = () => {
      const [, tick] = useState(0);
      poke = () => tick(n => n + 1);
      useNeeds('warden.warden-needs', said);
      return null;
    };
    const view = await draw({ list: async () => [] }, {}, summaryOf({ permission: 1 }), <Other />);
    expect([view.total(), view.titles()]).toEqual(['1|read|', ['1 more thing waits for you']]);
    said = { reading: true, drawn: 0 };
    await interact(async () => poke());
    await settle();
    expect([view.total(), view.titles()]).toEqual(['1|reading|', ['1 more thing waits for you']]);
  });
});

describe('a card with no ask of its own', () => {
  it('takes no waiting ferret away from the machine’s count: only a card the machine counts explains one', () => {
    const held: RequestCard = {
      key: 'config-held:usage.yaml@e3',
      pending: true,
      rank: 1,
      raisedAt: '2026-01-01T00:00:00.000Z',
      title: 'Allow this change?',
      render: () => null,
    };
    expect(unexplainedBy([held], 1)).toBe(1);
    expect(unexplainedBy([{ ...held, ask: 'A3' }], 1)).toBe(0);
    expect(homeRequestLines([held])).toEqual([]);
  });
});

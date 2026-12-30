/** The notices about pull requests over the real send path of the Board, the ferrets' own records and the state folder. */
import { describe, expect, it } from 'bun:test';
import type { AskId } from '@ferretry/core-asks/contract/v2';
import { checkItemWords, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { PullNoticesFile } from '../../../contract/index.ts';
import { ConversationMessages } from '../../../daemon/adapters/messages.ts';
import { PullNoticesStore } from '../../../daemon/adapters/store/pull-notices.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import { fateOfRow, noticesWiring } from '../../../daemon/notices-wiring.ts';
import manifest from '../../../manifest.ts';
import { boardTask } from '../../support/board.ts';
import { look, seen, START } from '../../support/notices-world.ts';
import { as, boot } from '../daemon/harness.ts';

const FILE = manifest.data.state.find(each => each.name === 'pull-notices') as unknown as StateFileDef<
  string,
  PullNoticesFile
>;
const LEAD = ferretId('f1');
const BOSS = ferretId('f2');

const world = (folder = new MemoryStateFolder(), store = new StubAsksV2Store(), startMs = START) => {
  const said: string[] = [];
  const time = { ms: startMs };
  let minted = 0;
  const conversation = fakeConversation();
  store.at = () => new Date(time.ms).toISOString() as never;
  const plain = store.view('board');
  const refuses = { asks: false };
  /** The tasks each item of the lead links. */
  const linked = new Map<string, readonly string[]>();
  /** The items of the lead that are asked with another ferret's open one. */
  const standing = new Set<string>();
  const asks = {
    ...plain,
    standingItems: async (ferret: string) => (ferret === LEAD ? ([...standing] as never[]) : []),
    find: async (...asked: Parameters<typeof plain.find>) => {
      if (refuses.asks) throw new Error('the agenda is damaged');
      return await plain.find(...asked);
    },
    show: async (...asked: Parameters<typeof plain.show>) => await plain.show(...asked),
    readAgenda: async (id: unknown) => ({ agenda: { links: { tasks: linked.get(String(id)) ?? [] } } }) as never,
    // Every item of these tests is held to the owner's words: no id, no command, no path.
    raise: async (...asked: Parameters<typeof plain.raise>) => {
      const { title, why, context, howToResolve } = asked[0] as unknown as Record<string, string | undefined>;
      checkItemWords({ title, why, context, howToResolve });
      return await plain.raise(...asked);
    },
    close: async (...asked: Parameters<typeof plain.close>) => await plain.close(...asked),
  };
  const ferrets = new FakeFerrets();
  ferrets.add({ id: BOSS });
  ferrets.add({ id: LEAD, parent: BOSS });
  const helpers = { leadOf: async () => undefined, addressOf: async (ferret: string) => ferret };
  const diagnostics = { warn: (message: string) => void said.push(message) };
  const notices = noticesWiring({
    kernel: {
      state: folder.port([FILE as never]),
      clock: { now: () => new Date(time.ms).toISOString(), nowMs: () => time.ms },
      ids: {
        mint: (prefix: string) => {
          minted += 1;
          return `${prefix}-${String(minted)}`;
        },
      },
    } as never,
    file: FILE,
    ferrets,
    parents: { parentOf: async ferret => (ferret === LEAD ? BOSS : undefined) },
    helpers,
    store: { many: async ids => ids.map(id => boardTask({ id, owner: LEAD })) },
    serial: new KeyedSerial(),
    messages: new ConversationMessages(() => conversation, ferrets, helpers, diagnostics),
    conversation: () => conversation,
    asks,
    takeWithin: () => 10,
    diagnostics,
  });
  const pass = async (minutes: number): Promise<void> => {
    time.ms += minutes * 60_000;
    await notices.beat();
    await notices.settled();
  };
  const sent = async (ferret: typeof LEAD) => (await conversation.sends(ferret)).sends.map(each => each.message);
  /** The titles of what stands open before the owner. */
  const items = () => [...store.asks.values()].filter(each => each.full.state === 'open').map(each => each.full);
  /** The owner has read it. */
  const owner = async (id: AskId | undefined): Promise<void> => {
    await store.view('agenda').answer(id as AskId, { effect: 'done' }, { requestId: 'got-it', by: 'host' });
  };
  /** An item the lead writes itself. */
  const asksItself = async (title: string, tasks: readonly string[] = []): Promise<void> => {
    const id = await store.view(LEAD).raise(
      {
        ...{ kind: 'notice', title, why: 'It is ready.', raisedBy: 'agent', from: LEAD, urgency: 2 },
        about: { kind: 'ferret', ref: LEAD },
      } as never,
      { requestId: `own-${String(linked.size)}` },
    );
    linked.set(id as string, tasks);
  };
  /** All it asked is closed; `beside`: because it is asked with another ferret's open one. */
  const closesIts = async (beside: boolean): Promise<void> => {
    for (const id of linked.keys()) {
      if (beside) standing.add(id);
      await store.view(LEAD).close(id as AskId, { reason: 'withdrawn' }, { requestId: `gone-${id}` });
    }
  };
  return {
    asksItself,
    closesIts,
    owner,
    folder,
    store,
    time,
    said,
    conversation,
    ferrets,
    notices,
    pass,
    sent,
    items,
    refuses,
  };
};

describe('a pull request that waits for its lead', () => {
  it('should be one message of the Board, and the same one after a restart', async () => {
    const first = world();
    await first.notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await first.pass(2);
    await first.pass(1);
    expect(await first.sent(LEAD)).toHaveLength(1);
    expect((await first.sent(LEAD))[0]).toContain('fy notice take 1');
    const again = world(first.folder);
    expect(await again.notices.held()).toEqual(await first.notices.held());
    await again.pass(0);
    expect(await again.sent(LEAD)).toEqual([]);
  });

  it('should go to the lead above once the lead has said done', async () => {
    const { ferrets, notices, pass, sent } = world();
    ferrets.add({
      id: LEAD,
      parent: BOSS,
      state: 'stopped',
      cause: { kind: 'completed', at: new Date(START).toISOString() } as never,
    });
    await notices.reconcile([look({ task: 'F1' }, [seen('merged')])]);
    await pass(2);
    expect(await sent(LEAD)).toEqual([]);
    expect(await sent(BOSS)).toHaveLength(1);
  });
});

describe('a pull request nobody takes, with no Warden there', () => {
  it('should be told again, then to the lead above, then stand on one item that follows it and closes', async () => {
    const { notices, pass, sent, items, refuses, said } = world();
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    await pass(11);
    expect(await sent(LEAD)).toHaveLength(2);
    await pass(11);
    expect(await sent(BOSS)).toHaveLength(1);
    refuses.asks = true;
    await pass(11);
    await pass(1);
    expect(said.filter(each => each.includes('could not be kept'))).toHaveLength(1);
    refuses.asks = false;
    await pass(1);
    expect(items().map(each => each.title)).toEqual(['A pull request does not move on']);
    expect(items().map(each => each.context)).toEqual([
      expect.stringMatching(
        /^- \[Pull request 12 of acme\/app\]\(https:\/\/github\.com\/acme\/app\/pull\/12\) for “Board store” has red checks\. \S.* was told on .* P[SD]T and has not answered\.$/u,
      ),
    ]);
    await notices.reconcile([look({ task: 'F1' }, [])]);
    await pass(1);
    expect(items()).toEqual([]);
  });

  it('should stay closed once the owner has read it, until a line joins', async () => {
    const { notices, pass, items, owner } = world();
    const waits = (pull: number) => look({ task: 'F1' }, [seen('owner-merge', 'head-1', { waitsFor: 'owner' })], pull);
    await notices.reconcile([waits(1), waits(2)]);
    await pass(1);
    expect(items().map(each => [each.title, each.about])).toEqual([
      ['2 pull requests wait for your merge', { kind: 'ferret', ref: LEAD }],
    ] as never);
    await owner(items()[0]?.id);
    await notices.reconcile([look({ task: 'F1' }, [], 2)]);
    await pass(1);
    expect(items()).toEqual([]);
    await notices.reconcile([waits(3)]);
    await pass(1);
    expect(items().map(each => each.title)).toEqual(['2 pull requests wait for your merge']);
  });

  it.each([
    ...(['red', 'changes', 'conflict', 'green', 'hangs', 'no-checks', 'merged', 'closed'] as const),
    ...(['review', 'comment'] as const),
  ])('should say in the owner’s words what is so: %s', async state => {
    const { notices, ferrets, pass, items } = world();
    for (const id of [LEAD, BOSS])
      ferrets.add({ id, state: 'stopped', cause: { kind: 'completed', at: new Date(START).toISOString() } as never });
    await notices.reconcile([
      look({ task: 'F1' }, [seen(state, 'c', { line: 'PR #12 of &F1 (next: `fy task stage F1 built`).' })]),
    ]);
    await pass(4);
    expect(items()).toHaveLength(1);
    expect(items()[0]?.context).toMatch(/^- \[Pull request 12 of acme\/app\]\(https:\S+\) for “Board store” \w.*\.$/u);
  });

  it.each(['the owner read it', 'the Board closed it itself'])(
    'should stand there anew when it is so again: %s',
    async how => {
      const { notices, ferrets, pass, items, owner } = world();
      for (const id of [LEAD, BOSS])
        ferrets.add({ id, state: 'stopped', cause: { kind: 'completed', at: new Date(START).toISOString() } as never });
      const isRed = [look({ task: 'F1' }, [seen('red')])];
      await notices.reconcile(isRed);
      await pass(4);
      if (how === 'the owner read it') await owner(items()[0]?.id);
      await pass(1);
      expect(items()).toHaveLength(how === 'the owner read it' ? 0 : 1);
      await notices.reconcile([look({ task: 'F1' }, [])]);
      await pass(1);
      expect(items()).toEqual([]);
      await notices.reconcile(isRed);
      await pass(4);
      expect(items().map(each => each.title)).toEqual(['A pull request does not move on']);
    },
  );

  it('should stay closed when the ferret in its line gets another name or none, and over an update of the words', async () => {
    const { notices, ferrets, pass, items, owner, store } = world();
    ferrets.add({ id: BOSS, name: 'gate' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    for (const minutes of [2, 11, 11, 11]) await pass(minutes);
    const [item] = items();
    expect(item?.context).toMatch(/ has red checks\. :gate was told on .* and has not answered\.$/u);
    await owner(item?.id);
    for (const name of ['milla', String(BOSS)]) {
      ferrets.add({ id: BOSS, name });
      await pass(1);
      expect(items()).toEqual([]);
    }
    const closed = [...store.asks.values()].find(each => each.full.id === item?.id)?.full;
    const old = closed?.context?.replace(/ :gate was told on .*$/u, ' Whoever leads it was told and did not take it.');
    Object.assign(closed ?? {}, { context: old });
    await pass(1);
    expect(items()).toEqual([]);
    // Another thing that is so with it is a new line.
    await notices.reconcile([look({ task: 'F1' }, [seen('conflict')])]);
    for (const minutes of [2, 11, 11, 11]) await pass(minutes);
    expect(items()).toHaveLength(1);
  });

  it('should stand as it is over a restart, with no other item in between', async () => {
    const first = world();
    const end = ({ ferrets }: ReturnType<typeof world>): void => {
      for (const id of [LEAD, BOSS])
        ferrets.add({ id, state: 'stopped', cause: { kind: 'completed', at: new Date(START).toISOString() } as never });
    };
    end(first);
    await first.notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await first.pass(4);
    const [item] = first.items();
    const again = world(first.folder, first.store, first.time.ms);
    end(again);
    for (let minute = 0; minute < 5; minute += 1) {
      await again.pass(1);
      expect(again.items().map(each => each.id)).toEqual([item?.id] as never);
    }
    // The Warden is there again: what is left is a row of its own item.
    await again.notices.way.due();
    await again.pass(1);
    expect(again.items()).toEqual([]);
  });

  it('should not leave out one of another repository with the same number, nor one an item only mentions', async () => {
    const { notices, pass, items, asksItself } = world();
    const at = (repo: string): ReturnType<typeof look> => {
      const { of } = look({ task: 'F1' }, [], 7);
      return {
        of: { ...of, pull: `acme/${repo}#7`, url: `https://github.com/acme/${repo}/pull/7` },
        trueNow: [seen('owner-merge', 'head-1', { waitsFor: 'owner' })],
      };
    };
    const lines = () =>
      items().flatMap(each => (each.raisedBy === 'daemon' ? (each.context ?? '').match(/7 of \S+(?=\])/gu) : []));
    await notices.reconcile([at('first'), at('second')]);
    await asksItself('Which colour? As in PR #7, and acme/first-things.');
    await pass(1);
    expect(lines()).toEqual(['7 of acme/first', '7 of acme/second']);
    await asksItself('May I merge PR #7 of acme/first?');
    await pass(1);
    expect(lines()).toEqual(['7 of acme/second']);
    // The number is enough on an item about the very task.
    await asksItself('May I merge PR #7?', ['F1']);
    await pass(1);
    expect(lines()).toEqual([]);
  });

  it('should leave out a merge its lead asks for on an item of its own, and say it once that is closed', async () => {
    const { notices, pass, items, owner, asksItself, refuses, said } = world();
    const waits = (pull: number) => look({ task: 'F1' }, [seen('owner-merge', 'head-1', { waitsFor: 'owner' })], pull);
    await asksItself('May I merge PR #1?', ['F1']);
    await asksItself('Look at https://github.com/acme/app/pull/2 please');
    await notices.reconcile([1, 2, 11, 21].map(waits));
    await pass(1);
    const lines = () =>
      items().flatMap(each => (each.raisedBy === 'daemon' ? (each.context ?? '').match(/request \d+/gu) : []));
    expect(lines()).toEqual(['request 11', 'request 21']);
    refuses.asks = true;
    await pass(1);
    expect(said.filter(each => each.includes('could not be kept'))).toHaveLength(1);
    refuses.asks = false;
    await owner(items().find(each => each.title.includes('PR #1'))?.id);
    await pass(1);
    expect(lines()).toEqual(['request 1', 'request 11', 'request 21']);
  });

  for (const beside of [true, false])
    it(`should ${beside ? 'leave out' : 'say'} a merge its lead asked for on an item that ${beside ? 'is asked with another ferret’s open one' : 'it took back'}`, async () => {
      const { notices, pass, items, asksItself, closesIts } = world();
      await asksItself('May I merge PR #1?', ['F1']);
      await closesIts(beside);
      await notices.reconcile([look({ task: 'F1' }, [seen('owner-merge', 'head-1', { waitsFor: 'owner' })], 1)]);
      await pass(1);
      expect(items().filter(each => each.raisedBy === 'daemon')).toHaveLength(beside ? 0 : 1);
    });

  it('should name twelve of many on the item', async () => {
    const { notices, ferrets, pass, items } = world();
    for (const id of [LEAD, BOSS])
      ferrets.add({ id, state: 'stopped', cause: { kind: 'completed', at: new Date(START).toISOString() } as never });
    await notices.reconcile(Array.from({ length: 14 }, (_, index) => look({ task: 'F1' }, [seen('red')], index + 1)));
    await pass(4);
    expect(items().map(each => each.title)).toEqual(['14 pull requests do not move on']);
    expect(items()[0]?.context).toContain('…and 2 more.');
  });

  it('should be started again when it ended by itself, and read as stopped when there is no record of it', async () => {
    const { notices, ferrets, pass, sent } = world();
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    ferrets.add({ id: LEAD, parent: BOSS, state: 'working' });
    await pass(30);
    expect(await sent(LEAD)).toHaveLength(1);
  });
});

describe('the file of the notices', () => {
  it('should still tell when it is damaged, with numbers nobody has seen, and leave the damaged one alone', async () => {
    const folder = new MemoryStateFolder();
    folder.plant(FILE as never, '{ not json');
    const { notices, pass, sent, said } = world(folder);
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    await pass(2);
    expect(await sent(LEAD)).toHaveLength(1);
    expect((await sent(LEAD))[0]).toMatch(/fy notice take [1-9]\d{5}`/u);
    expect(folder.raw(FILE as never)).toBe('{ not json');
    expect(said.filter(each => each.includes('held in memory'))).toHaveLength(1);
  });

  it('should be read once', async () => {
    const folder = new MemoryStateFolder();
    const store = new PullNoticesStore(folder.port([FILE as never]), FILE, () => START, { warn: () => undefined });
    expect(await store.read()).toBe(await store.read());
  });

  it('should count nothing of a change the disk did not take, and take the next one', async () => {
    const folder = new MemoryStateFolder();
    const port = folder.port([FILE as never]);
    const disk = { isAway: true };
    const update: typeof port.update = async (...asked) =>
      disk.isAway
        ? { ok: false, error: { file: 'pull-notices.json', reason: 'io', sentence: 'the disk does not answer' } }
        : await port.update(...asked);
    const store = new PullNoticesStore({ ...port, update }, FILE, () => START, { warn: () => undefined });
    const file = { ...(await store.read()), next: 7 };
    await expect(store.keep(file)).rejects.toThrow('the disk does not answer');
    expect((await store.read()).next).toBe(1);
    disk.isAway = false;
    await store.keep(file);
    expect((await store.read()).next).toBe(7);
  });
});

describe('what became of a message', () => {
  it.each([
    [
      { fate: 'delivered', acceptedAt: 'a', fateAt: 'b' },
      { kind: 'in', at: 'b' },
    ],
    [
      { fate: 'delivered', acceptedAt: 'a' },
      { kind: 'in', at: 'a' },
    ],
    [{ fate: 'accepted' }, { kind: 'waiting' }],
    [{ fate: 'queued' }, { kind: 'waiting' }],
    [{ fate: 'queued', withdrawn: true }, { kind: 'lost' }],
    [{ fate: 'cancelled' }, { kind: 'lost' }],
    [{ fate: 'timed_out' }, { kind: 'lost' }],
    [{ fate: 'unaccounted' }, { kind: 'lost' }],
    [undefined, { kind: 'absent' }],
  ])('should read %p as %p', (row, fate) => {
    expect(fateOfRow(row as never)).toEqual(fate as never);
  });
});

describe('fy notice, over the routes', () => {
  it('should answer a ferret and a person, and refuse a wait without a reason', async () => {
    const { host } = await boot();
    const list = await host.request('GET', '/v1/board/notices', { headers: as('ferret:f1') });
    expect([list.status, list.json<{ notices: unknown }>().notices]).toEqual([200, []]);
    const take = async (body: unknown) =>
      await host.request('POST', '/v1/board/notices/take', { headers: as('owner'), body });
    expect((await take({ notices: [4] })).json<unknown>()).toEqual({ taken: [], over: [], unknown: [4] });
    expect((await take({ notices: [4], waitMinutes: 30 })).status).toBe(400);
    expect((await take({ notices: [] })).status).toBe(400);
    await host.stop();
  });
});

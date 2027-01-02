/** The notices about pull requests over the real send path of the Board, the ferrets' own records and the state folder. */
import { describe, expect, it } from 'bun:test';
import type { AskId } from '@ferretry/core-asks/contract/v2';
import { checkItemWords, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { PullNoticesFile } from '../../../contract/index.ts';
import { FerretsHelpers } from '../../../daemon/adapters/ferrets.ts';
import { ConversationMessages } from '../../../daemon/adapters/messages.ts';
import { PullNoticesStore } from '../../../daemon/adapters/store/pull-notices.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import type { RoadWord } from '../../../daemon/lib/work/one-road.ts';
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
const HELPER = ferretId('f3');

/** `owner`: the ferret every task of the world belongs to. */
const world = (folder = new MemoryStateFolder(), store = new StubAsksV2Store(), startMs = START, owner = LEAD) => {
  const said: string[] = [];
  const time = { ms: startMs };
  let minted = 0;
  const conversation = fakeConversation();
  store.at = () => new Date(time.ms).toISOString() as never;
  const plain = store.view('board');
  const refuses = { asks: false, hand: false };
  /** How the one road ends a word it is looked at with: `left` puts it on the task, `waiting` asks again at the next beat. */
  const road = { end: 'left' as 'left' | 'waiting' };
  /** The words the road was looked at with, and the ferrets told directly with no task. */
  const looked: RoadWord[] = [];
  const told: { readonly ferret: string; readonly text: string; readonly key: string }[] = [];
  const over: string[][] = [];
  /** What stands on the tasks: every line once, as the one road leaves it. */
  const left: { readonly task: string; readonly line: string; readonly toRead: string; readonly key: string }[] = [];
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
  // Two ferrets of a person, the second started by the first; a helper under them is automatic.
  ferrets.add({ id: BOSS, mode: 'interactive' });
  ferrets.add({ id: LEAD, parent: BOSS, mode: 'interactive' });
  ferrets.add({ id: HELPER, parent: LEAD, mode: 'auto' });
  const helpers = new FerretsHelpers(ferrets);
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
    store: { many: async ids => ids.map(id => boardTask({ id, owner })) },
    serial: new KeyedSerial(),
    messages: new ConversationMessages(() => conversation, ferrets, helpers, diagnostics),
    conversation: () => conversation,
    asks,
    // The road ends here at once for these words (`forNobody`): the line stands on the task, and the same key twice is one line.
    hand: async word => {
      if (refuses.hand) throw new Error('the task could not be written');
      if (left.some(each => each.key === word.key)) return;
      await word.leave();
    },
    look: async words => {
      looked.push(...words);
      if (road.end === 'left')
        for (const word of words) if (!left.some(each => each.key === word.key)) await word.leave();
      return new Map(words.map(word => [word.key, road.end]));
    },
    over: async mine => void over.push(left.filter(each => mine(each.line, each.task)).map(each => each.line)),
    leave: async (task, line, toRead, key) => void left.push({ task, line, toRead, key }),
    takeWithin: () => 10,
    diagnostics,
  });
  const pass = async (minutes: number): Promise<void> => {
    time.ms += minutes * 60_000;
    await notices.beat();
    await notices.settled();
  };
  const sent = async (ferret: typeof LEAD) => (await conversation.sends(ferret)).sends.map(each => each.message);
  /** What stands open before the owner on the agenda: the Board raises nothing there any more. */
  const items = () =>
    [...store.asks.values()]
      .filter(each => each.full.state === 'open' && each.full.raisedBy === 'daemon')
      .map(each => each.full);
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
    left,
    looked,
    told,
    over,
    road,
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
      mode: 'interactive',
      state: 'stopped',
      cause: { kind: 'completed', at: new Date(START).toISOString() } as never,
    });
    await notices.reconcile([look({ task: 'F1' }, [seen('merged')])]);
    await pass(2);
    expect(await sent(LEAD)).toEqual([]);
    expect(await sent(BOSS)).toHaveLength(1);
  });
});

describe('a pull request of a helper', () => {
  it('should be one message to its interactive lead, found again at that same ferret and never lost to a second one, and nobody else hears it', async () => {
    const { notices, pass, sent } = world(new MemoryStateFolder(), new StubAsksV2Store(), START, HELPER);
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    await pass(6);
    expect(await sent(LEAD)).toHaveLength(1);
    expect(await sent(HELPER)).toEqual([]);
    expect(await sent(BOSS)).toEqual([]);
    // Not taken: the same ferret once more, and nobody above it.
    await pass(11);
    expect(await sent(LEAD)).toHaveLength(2);
    expect(await sent(BOSS)).toEqual([]);
  });
});

describe('a pull request nobody takes, with no Warden there', () => {
  const merge = (pull: number) => look({ task: 'F1' }, [seen('owner-merge', 'head-1', { waitsFor: 'owner' })], pull);
  const ended = ({ ferrets }: ReturnType<typeof world>): void => {
    for (const id of [LEAD, BOSS])
      ferrets.add({ id, mode: 'interactive', state: 'stopped', cause: { kind: 'completed', at: new Date(START).toISOString() } as never });
  };

  it('should be told again, and then stand on its TASK: no ferret above it is told, and no item of the agenda', async () => {
    const { notices, pass, sent, items, left, refuses, said } = world();
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    await pass(11);
    expect(await sent(LEAD)).toHaveLength(2);
    refuses.hand = true;
    await pass(11);
    await pass(1);
    expect(said.filter(each => each.includes('could not be put on its task yet'))).toHaveLength(1);
    expect(left).toEqual([]);
    refuses.hand = false;
    await pass(1);
    expect(await sent(BOSS)).toEqual([]);
    expect(left.map(each => [each.task, each.line])).toEqual([['F1', 'PR 12 of app waits: no ferret took it']]);
    expect(left[0]?.toRead).toMatch(
      /^\[Pull request 12 of acme\/app\]\(https:\/\/github\.com\/acme\/app\/pull\/12\) for “Board store” has red checks\. \S.* was told on .* P[SD]T and has not answered\.$/u,
    );
    // Said once, whatever the beats do after it, and no item beside it.
    await pass(30);
    expect(left).toHaveLength(1);
    expect(items()).toEqual([]);
  });

  it('should go to its ferret first, one word each, and stand on the task once the road is through', async () => {
    const { notices, pass, items, left, looked } = world();
    await notices.reconcile([merge(1), merge(2)]);
    await pass(1);
    // A merge is told to its ferret before the task: never straight to the task.
    expect(looked.map(each => [each.ferret, each.startsNobody, each.forNobody])).toEqual([
      [LEAD, true, undefined],
      [LEAD, true, undefined],
    ]);
    expect(left.map(each => [each.task, each.line])).toEqual([
      ['F1', 'PR 1 of app waits for your merge'],
      ['F1', 'PR 2 of app waits for your merge'],
    ]);
    expect(items()).toEqual([]);
    // Taken, and so again later: a line of its own.
    await notices.reconcile([look({ task: 'F1' }, [], 2)]);
    await pass(1);
    expect(left).toHaveLength(2);
    await notices.reconcile([merge(3)]);
    await pass(1);
    expect(left.map(each => each.line).at(-1)).toBe('PR 3 of app waits for your merge');
  });

  it('should be asked again at the next beat while its ferret has time, and stand nowhere before that', async () => {
    const w = world();
    w.road.end = 'waiting';
    await w.notices.reconcile([merge(1)]);
    await w.pass(1);
    await w.pass(1);
    expect(w.left).toEqual([]);
    expect(w.looked.length).toBeGreaterThanOrEqual(2);
    w.road.end = 'left';
    await w.pass(1);
    expect(w.left).toHaveLength(1);
  });

  it('should be taken off the task once it is true no more: merged, or taken', async () => {
    const w = world();
    await w.notices.reconcile([merge(1)]);
    await w.pass(1);
    expect(w.over.at(-1)).toEqual([]);
    await w.notices.reconcile([look({ task: 'F1' }, [], 1)]);
    await w.pass(1);
    expect(w.over.at(-1)).toEqual(['PR 1 of app waits for your merge']);
  });

  it('should keep what no ferret took early after a start, when nobody can tell yet who keeps that list', async () => {
    const first = world();
    ended(first);
    await first.notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await first.pass(4);
    expect(first.left).toHaveLength(1);
    const again = world(first.folder, first.store, first.time.ms);
    ended(again);
    again.left.push(...first.left);
    await again.pass(1);
    // Early: nothing says whether it is still true; it is not taken off.
    expect(again.over.at(-1)).toEqual([]);
  });

  it('should tell the ferret of a pull request that names no task, once, and start nobody for it', async () => {
    const { notices, pass, sent, left, ferrets } = world();
    // A send with no task cannot say which ferret it is for: it is typed to the lead of the ferret named, so this one is a ferret nobody started.
    ferrets.add({ id: LEAD, mode: 'interactive' });
    const none = look({ follower: String(LEAD) }, [seen('owner-merge', 'head-1', { waitsFor: 'owner' })], 5);
    await notices.reconcile([none]);
    await pass(1);
    await pass(1);
    expect(left).toEqual([]);
    expect((await sent(LEAD)).filter(each => each.includes('which is not yours to do'))).toHaveLength(1);
  });

  it.each([
    ...(['red', 'changes', 'conflict', 'green', 'hangs', 'no-checks', 'merged', 'closed'] as const),
    ...(['review', 'comment'] as const),
  ])('should say in the owner’s words what is so: %s', async state => {
    const w = world();
    ended(w);
    await w.notices.reconcile([
      look({ task: 'F1' }, [seen(state, 'c', { line: 'PR #12 of &F1 (next: `fy task stage F1 built`).' })]),
    ]);
    await w.pass(4);
    expect(w.left).toHaveLength(1);
    expect(w.left[0]?.toRead).toMatch(/^\[Pull request 12 of acme\/app\]\(https:\S+\) for “Board store” \w.*\.$/u);
  });

  it('should stand there anew when it is so again, and not twice while it stays so', async () => {
    const w = world();
    ended(w);
    const isRed = [look({ task: 'F1' }, [seen('red')])];
    await w.notices.reconcile(isRed);
    await w.pass(4);
    await w.pass(5);
    expect(w.left).toHaveLength(1);
    await w.notices.reconcile([look({ task: 'F1' }, [])]);
    await w.pass(1);
    await w.pass(60);
    await w.notices.reconcile(isRed);
    await w.pass(4);
    expect(w.left).toHaveLength(2);
    expect(w.left[1]?.key).not.toBe(w.left[0]?.key);
  });

  it('should be on its task once over a restart, and still not twice', async () => {
    const first = world();
    ended(first);
    await first.notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await first.pass(4);
    expect(first.left).toHaveLength(1);
    const again = world(first.folder, first.store, first.time.ms);
    ended(again);
    // A restart forgets what the road keeps: the same key is the same line.
    again.left.push(...first.left);
    for (let minute = 0; minute < 5; minute += 1) await again.pass(1);
    expect(again.left).toHaveLength(1);
  });

  it('should not leave out a pull request because an item of its lead only mentions it, but leave out one it asks for', async () => {
    const { notices, pass, left, asksItself } = world();
    const at = (repo: string): ReturnType<typeof look> => {
      const { of } = look({ task: 'F1' }, [], 7);
      return {
        of: { ...of, pull: `acme/${repo}#7`, url: `https://github.com/acme/${repo}/pull/7` },
        trueNow: [seen('owner-merge', 'head-1', { waitsFor: 'owner' })],
      };
    };
    const lines = () => left.flatMap(each => each.toRead.match(/7 of \S+(?=\])/gu) ?? []);
    await notices.reconcile([at('first'), at('second')]);
    await asksItself('Which colour? As in PR #7, and acme/first-things.');
    await pass(1);
    expect(lines()).toEqual(['7 of acme/first', '7 of acme/second']);
  });

  it('should leave out a merge its lead asks for on an item of its own', async () => {
    const { notices, pass, left, asksItself } = world();
    await asksItself('May I merge PR #1?', ['F1']);
    await asksItself('Look at https://github.com/acme/app/pull/2 please');
    await notices.reconcile([1, 2, 11, 21].map(merge));
    await pass(1);
    expect(left.flatMap(each => each.toRead.match(/request \d+/gu) ?? [])).toEqual(['request 11', 'request 21']);
  });

  for (const beside of [true, false])
    it(`should ${beside ? 'leave out' : 'say'} a merge its lead asked for on an item that ${beside ? 'is asked with another ferret’s open one' : 'it took back'}`, async () => {
      const { notices, pass, left, asksItself, closesIts } = world();
      await asksItself('May I merge PR #1?', ['F1']);
      await closesIts(beside);
      await notices.reconcile([merge(1)]);
      await pass(1);
      expect(left).toHaveLength(beside ? 0 : 1);
    });

  it('should say once in the log that a pull request with no task has no ferret left to hear it', async () => {
    const w = world();
    ended(w);
    await w.notices.reconcile([
      look({ follower: String(LEAD) }, [seen('owner-merge', 'head-1', { waitsFor: 'owner' })], 5),
    ]);
    await w.pass(3);
    expect(w.left).toEqual([]);
    expect(w.said.filter(each => each.includes('names no task'))).toHaveLength(1);
  });

  it('should be one line for each of many, none of them lost', async () => {
    const w = world();
    ended(w);
    await w.notices.reconcile(Array.from({ length: 14 }, (_, index) => look({ task: 'F1' }, [seen('red')], index + 1)));
    await w.pass(4);
    expect(w.left).toHaveLength(14);
    expect(w.items()).toEqual([]);
  });

  it('should be started again when it ended by itself, and read as stopped when there is no record of it', async () => {
    const { notices, ferrets, pass, sent } = world();
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    ferrets.add({ id: LEAD, parent: BOSS, mode: 'interactive', state: 'working' });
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

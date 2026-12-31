import { NETWORKS, providerNetwork } from '../support/offline.ts';
import { describe, expect, it } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import type { BoardApi, TaskView } from '@ferretry/plugin-board/contract';
import { readWaitList, StateWaitList } from '../../daemon/adapters/wait-list.ts';
import { WARDEN_STATE } from '../../contract/state.ts';
import { StateMachineMembers, StateWardenStateStore } from '../../daemon/adapters/state-store.ts';
import { WardenWaitList } from '../../daemon/lib/wait-list-service.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { likeMailbox } from '../support/like-mailbox.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';

const SINCE = '2026-12-20T00:00:00.000Z';
const START = '2026-12-20T00:45:00.000Z';
const fleet = ['a', 'b', 'top'].map(id => ({
  config: { id, mode: 'auto' },
  state: { status: 'running', turnState: 'your-turn' },
  hasLiveMonitor: true,
})) as readonly WardenSessionView[];
const card = (id = 'F1', owner = 'a'): TaskView =>
  ({
    id,
    owner,
    machineId: 'local',
    dependsOn: [{ task: { id: 'F2' }, until: 'build-after', since: SINCE }],
    blockedBy: [{ id: 'F2' }],
  }) as TaskView;

function boardWorld() {
  let cards = [card()];
  let target: TaskView | undefined = { ...card('F2', 'b'), dependsOn: [], blockedBy: [] };
  const board = {
    cardWaits: async () => (target === undefined ? [] : cards.map(card => ({ card, target }))),
  } as unknown as BoardApi;
  return {
    board,
    set: (next: TaskView[]) => {
      cards = next;
    },
    target: (next: TaskView | undefined) => {
      target = next;
    },
  };
}

describe('board wait reader through its snapshot port', () => {
  it('follows the board-derived blockedBy, preserving the wait instant and snapshot targets', async () => {
    const w = boardWorld();
    const found = await readWaitList(w.board, fleet);
    expect(found!.waits).toHaveLength(1);
    expect(found!.waits[0]).toMatchObject({ from: 'a', to: 'b', card: 'F1', on: 'F2', since: Date.parse(SINCE) });
    expect(found!.fleet).toBe(fleet);
  });
  it('refuses an unavailable or unreadable board', async () => {
    expect(await readWaitList(undefined, fleet)).toBeUndefined();
    const w = boardWorld();
    w.board.cardWaits = async () => {
      throw new Error('unreadable');
    };
    await expect(readWaitList(w.board, fleet)).rejects.toThrow('unreadable');
  });
  it('ignores self waits, remote, freed, overridden and satisfied dependencies', async () => {
    const w = boardWorld();
    for (const source of [
      { ...card(), dependsOn: [{ task: { id: 'F2', machineId: 'remote' }, until: 'build-after', since: SINCE }] },
      { ...card(), dependsOn: [{ task: { id: 'F2' }, until: 'build-after' }] },
      { ...card(), dependsOn: [{ task: { id: 'F2' }, until: 'build-after', since: SINCE, freedAt: SINCE }] },
      {
        ...card(),
        dependsOn: [
          {
            task: { id: 'F2' },
            until: 'build-after',
            since: SINCE,
            override: { by: 'owner', reason: 'waived', at: SINCE },
          },
        ],
      },
      { ...card(), blockedBy: [] },
      { ...card(), blockedBy: [{ id: 'F3' }, { id: 'F2', machineId: 'remote' }] },
      { ...card(), dependsOn: [{ task: { id: 'F2' }, until: 'custom', since: 'unreadable' }] },
    ] as TaskView[]) {
      w.set([source]);
      expect((await readWaitList(w.board, fleet))!.waits).toEqual([]);
    }
    w.set([card()]);
    for (const target of [undefined, card('F2', 'a'), card('F3', 'b'), { ...card('F2', 'b'), machineId: 'remote' }]) {
      w.target(target);
      expect((await readWaitList(w.board, fleet))!.waits).toEqual([]);
    }
    w.target(card('F2', 'b'));
    expect((await readWaitList(w.board, fleet))!.waits).toHaveLength(1);
  });
  it('accepts explicit local machine refs and keeps every open wait whatever the ferrets are doing', async () => {
    const w = boardWorld();
    w.set([
      {
        ...card(),
        dependsOn: [
          { task: { id: 'F2', machineId: 'local' }, until: 'custom', freedBy: 'done', since: SINCE } as never,
        ],
      },
    ]);
    expect((await readWaitList(w.board, fleet))!.waits).toHaveLength(1);
    expect((await readWaitList(w.board, []))!.waits).toHaveLength(1);
    expect((await readWaitList(w.board, [{ ...fleet[1]!, hasLiveMonitor: false }]))!.waits).toHaveLength(1);
    w.board.cardWaits = async () => {
      throw new Error('target unreadable');
    };
    await expect(readWaitList(w.board, fleet)).rejects.toThrow('target unreadable');
  });
});

function subsystemWorld(network?: (typeof NETWORKS)[number], topMode: 'auto' | 'interactive' = 'auto') {
  const config = wardenConfig({ enabled: true });
  const k = fakeKernel({ start: START, config });
  if (network !== undefined) Object.assign(k.kernel, { fetch: providerNetwork(network) });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('a'), mode: 'auto', state: 'idle', stateAt: SINCE as never, parent: ferretId('b') });
  ferrets.add({ id: ferretId('b'), mode: 'auto', state: 'idle', stateAt: SINCE as never, parent: ferretId('top') });
  ferrets.add({ id: ferretId('top'), mode: topMode, state: 'idle', stateAt: SINCE as never });
  const conversation = fakeConversation();
  likeMailbox(conversation, ferrets);
  const w = boardWorld();
  const { asks, store } = wardenAsks();
  let held = false;
  let accounts = true;
  const host = {
    kernel: k.kernel,
    ferrets,
    conversation,
    asks,
    usage: () => undefined,
    board: () => w.board,
    accounts: () => (accounts ? ({ ownerHold: () => held } as never) : undefined),
    terminals: () => fakeTerminals(),
  };
  const build = () => createWardenSubsystem(host).arm();
  let stop = build();
  return {
    ...w,
    k,
    host,
    conversation,
    config,
    ferrets,
    store,
    asks,
    hold: (value: boolean) => {
      held = value;
    },
    accounts: (value: boolean) => {
      accounts = value;
    },
    restart: () => {
      stop();
      stop = build();
    },
    stop: () => stop(),
    tick: async () => {
      await k.clock.advance(30_000);
      // Every collaborator is in memory: one event-loop turn drains the tick's promise chains.
      await new Promise<void>(resolve => setImmediate(resolve));
    },
    sent: async (id: string) => (await conversation.sends(ferretId(id))).sends,
  };
}

describe('wait list in the armed Warden', () => {
  it('tells a lead the owner chats with by one ordinary message, also when its screen was held at first', async () => {
    const w = subsystemWorld(undefined, 'interactive');
    w.hold(true);
    await w.tick();
    for (let at = 0; at < 4; at += 1) await w.tick();
    expect(await w.sent('top')).toHaveLength(0);
    w.hold(false);
    for (let at = 0; at < 4; at += 1) await w.tick();
    expect((await w.sent('top')).map(send => send.message)).toEqual([expect.stringContaining('You lead b')]);
    expect(await daemonNotices(w.asks)).toEqual([]);
    w.stop();
  });
  it('nudges the idle blocker at fifteen minutes and tells its lead at forty-five, once across restart', async () => {
    const w = subsystemWorld();
    await w.tick();
    w.restart();
    await w.tick();
    expect(await w.sent('b')).toHaveLength(1);
    expect(await w.sent('top')).toHaveLength(1);
    expect(JSON.stringify(await w.sent('b'))).toContain('a on &F1 waits for b on &F2');
    expect(await daemonNotices(w.asks)).toEqual([]);
    w.stop();
  });
  it('batches four peer waits into one message to it at fifteen minutes and one to the top lead at sixty, once across restart', async () => {
    const w = subsystemWorld();
    const lane = ['p1', 'p2', 'p3', 'p4'];
    for (const id of lane)
      w.ferrets.add({
        id: ferretId(id),
        mode: 'auto',
        state: 'idle',
        stateAt: SINCE as never,
        parent: ferretId('top'),
      });
    const cards = lane.map((id, index) => card(`F${index + 10}`, id));
    w.board.cardWaits = async () => cards.map(each => ({ card: each, target: card('F2', 'b') }));
    await w.tick();
    w.restart();
    await w.tick();
    // Forty-five minutes: the peer was told once, and the lead step does not apply to peers.
    expect(await w.sent('b')).toHaveLength(1);
    expect(await w.sent('top')).toHaveLength(0);
    // Fifteen minutes in thirty-second ticks: one jump would fire the boot-recovery ledger read's two-second deadline
    // before the read settles, because every collaborator here is in memory and the fake clock never yields.
    for (let elapsed = 0; elapsed < 15 * 60_000; elapsed += 30_000) await w.tick();
    await w.tick();
    w.restart();
    await w.tick();
    for (const id of ['b', 'top']) {
      const told = await w.sent(id);
      expect(told).toHaveLength(1);
      for (const each of lane) expect(JSON.stringify(told)).toContain(`${each} on &F`);
    }
    for (const id of lane) expect(await w.sent(id)).toEqual([]);
    expect(await daemonNotices(w.asks)).toEqual([]);
    w.stop();
  });
  it('tells the shared lead about a ferret loop even though Board forbids card loops', async () => {
    const w = subsystemWorld();
    const first = card();
    const second = {
      ...card('F3', 'b'),
      dependsOn: [{ task: { id: 'F4' }, until: 'custom', since: SINCE }],
      blockedBy: [{ id: 'F4' }],
    } as TaskView;
    w.set([first, second]);
    w.board.cardWaits = async () => [
      { card: first, target: card('F2', 'b') },
      { card: second, target: card('F4', 'a') },
    ];
    await w.tick();
    w.restart();
    await w.tick();
    const told = JSON.stringify(await w.sent('top'));
    expect(told).toContain('Warden wait loop');
    expect(told).toContain('a on &F1');
    expect(told).toContain('b on &F3');
    expect((await w.sent('top')).filter(send => JSON.stringify(send).includes('Warden wait loop'))).toHaveLength(1);
    w.stop();
  });
  it('keeps one episode when a ferret is briefly away, for a wait and for a loop', async () => {
    const w = subsystemWorld();
    const first = card();
    const second = {
      ...card('F3', 'b'),
      dependsOn: [{ task: { id: 'F4' }, until: 'custom', since: SINCE }],
      blockedBy: [{ id: 'F4' }],
    } as TaskView;
    w.board.cardWaits = async () => [
      { card: first, target: card('F2', 'b') },
      { card: second, target: card('F4', 'a') },
    ];
    const total = async () => (await w.sent('b')).length + (await w.sent('top')).length;
    await w.tick();
    const heard = await total();
    // a nudge each way, and one lead notice: b leads a, so it is never told about its own wait on a.
    expect(heard).toBe(3);
    for (const state of ['stopped', 'starting'] as const) {
      // A ferret that enters a state has that state's own instant (the started check reads it); the fake keeps the old one.
      w.ferrets.add({
        id: ferretId('b'),
        mode: 'auto',
        state,
        stateAt: new Date(w.k.kernel.clock.nowMs()).toISOString() as never,
        parent: ferretId('top'),
      });
      await w.tick();
      w.ferrets.setState(ferretId('b'), 'idle');
      await w.tick();
    }
    expect(await total()).toBe(heard);
    w.stop();
  });
  it('waits when held or Accounts is unknown, and resumes when proved clear', async () => {
    const w = subsystemWorld();
    w.hold(true);
    await w.tick();
    w.hold(false);
    w.accounts(false);
    await w.tick();
    expect(await w.sent('b')).toEqual([]);
    expect(await w.sent('top')).toEqual([]);
    w.accounts(true);
    await w.tick();
    expect(await w.sent('b')).toHaveLength(1);
    w.stop();
  });
  it('fails closed on disabled acts, overload, unreadable board and a recipient that stops', async () => {
    const w = subsystemWorld();
    w.config.set({ enabled: true, mayActAlone: { nudge: false } });
    await w.tick();
    w.config.set({ enabled: false });
    await w.tick();
    w.config.set({ enabled: true });
    Object.assign(w.k.kernel, {
      loop: { machineHold: () => ({ shedOptional: true, holdStarts: true, reason: 'load' }) },
    });
    await w.tick();
    Object.assign(w.k.kernel, { loop: undefined });
    const read = w.board.cardWaits;
    w.board.cardWaits = async () => {
      throw new Error('board unavailable');
    };
    await w.tick();
    w.board.cardWaits = read;
    w.ferrets.setState(ferretId('b'), 'stopped');
    await w.tick();
    expect(await w.sent('b')).toEqual([]);
    expect(await w.sent('top')).toEqual([]);
    w.ferrets.setState(ferretId('b'), 'idle');
    await w.tick();
    expect(await w.sent('b')).toHaveLength(1);
    expect(await w.sent('top')).toHaveLength(1);
    w.stop();
  });
  it('keeps a send written down only while Mailbox may have it: a refusal is forgotten, an unanswered one stays', async () => {
    for (const [code, kept] of [
      // Mailbox answers this for ANY exception it did not classify, one raised after the receipt was appended included.
      ['send_refused', true],
      ['composer_occupied', false],
      ['session_launching', false],
      ['not_found', false],
      ['invalid', false],
      ['send_unconfirmed', true],
      ['session_send_failed', true],
    ] as const) {
      const w = subsystemWorld();
      w.conversation.send = async () => ({ ok: false, error: { code, message: 'no' } }) as never;
      await w.tick();
      const memory = await new StateMachineMembers(w.k.kernel.state, 'wait-list').read();
      expect(Object.values(memory).some(words => words.some(word => word.startsWith('nudge@')))).toBe(kept);
      w.stop();
    }
  });
  it('never re-sends a wait whose receipt was appended before Mailbox threw, when a sibling closes', async () => {
    const w = subsystemWorld();
    const lane = ['p1', 'p2'];
    for (const id of lane)
      w.ferrets.add({
        id: ferretId(id),
        mode: 'auto',
        state: 'idle',
        stateAt: SINCE as never,
        parent: ferretId('top'),
      });
    const cards = lane.map((id, index) => card(`F${index + 10}`, id));
    const open = (each: readonly TaskView[]) => {
      w.board.cardWaits = async () => each.map(one => ({ card: one, target: card('F2', 'b') }));
    };
    open(cards);
    const send = w.conversation.send.bind(w.conversation);
    // The receipt is appended, then the exception (a failed sync or close) is what Mailbox answers as `send_refused`.
    w.conversation.send = async (id, caller, request) => {
      await send(id, caller, request);
      return { ok: false, error: { code: 'send_refused', message: 'disk sync failed' } } as never;
    };
    await w.tick();
    expect(await w.sent('b')).toHaveLength(1);
    w.conversation.send = send;
    open(cards.slice(1));
    await w.tick();
    await w.tick();
    expect(await w.sent('b')).toHaveLength(1);
    expect(JSON.stringify(await w.sent('b'))).toContain('p1 on &F10');
    w.stop();
  });
  it('forgets a send its own last hold check refused before Mailbox was asked, and sends it on the next look', async () => {
    const w = subsystemWorld();
    let looks = 0;
    // The recipient is free at the two checks before the send and held at the last one, right before Mailbox.
    Object.assign(w.host, { accounts: () => ({ ownerHold: (id: string) => id === 'b' && ++looks === 3 }) });
    await w.tick();
    expect(looks).toBeGreaterThanOrEqual(3);
    expect(await w.sent('b')).toEqual([]);
    await w.tick();
    expect(await w.sent('b')).toHaveLength(1);
    w.stop();
  });
  it('keeps an ambiguous send written down when its replay is held at the last check, and repeats the same id', async () => {
    const w = subsystemWorld();
    const send = w.conversation.send.bind(w.conversation);
    // Mailbox appends the message and the acknowledgement is lost.
    w.conversation.send = async (id, caller, request) => {
      await send(id, caller, request);
      return { ok: false, error: { code: 'send_unconfirmed', message: 'acknowledgement lost' } } as never;
    };
    await w.tick();
    expect(await w.sent('b')).toHaveLength(1);
    w.conversation.send = send;
    w.restart();
    let looks = 0;
    // The replay is free at the two checks before it and held at the last one, right before Mailbox.
    Object.assign(w.host, { accounts: () => ({ ownerHold: (id: string) => id === 'b' && ++looks === 3 }) });
    await w.tick();
    expect(looks).toBeGreaterThanOrEqual(3);
    const memory = await new StateMachineMembers(w.k.kernel.state, 'wait-list').read();
    expect(Object.values(memory).some(words => words.some(word => word.startsWith('nudge@')))).toBe(true);
    await w.tick();
    const ids = (await w.sent('b')).map(each => each.sendId);
    expect(new Set(ids).size).toBe(1);
    w.stop();
  });
  it('refuses a failed passive receipt without any owner fallback, then retries its same id', async () => {
    const w = subsystemWorld();
    const send = w.conversation.send.bind(w.conversation);
    const ids: string[] = [];
    w.conversation.send = async (_id, _caller, request) => {
      ids.push(String(request.sendId));
      return { ok: false, error: { code: 'send_refused', message: 'recipient unavailable' } } as never;
    };
    await w.tick();
    expect(await daemonNotices(w.asks)).toEqual([]);
    w.conversation.send = send;
    await w.tick();
    expect(await w.sent('b')).toHaveLength(1);
    expect((await w.sent('b'))[0]?.sendId).toBe(ids[0]);
    w.stop();
  });
  it('leaves a side terminal, own pane or browser in a person’s hands alone', async () => {
    for (const surface of ['side', 'pane', 'browser', 'unknown-terminals']) {
      const w = subsystemWorld();
      const terminals = fakeTerminals();
      if (surface === 'side') terminals.of = async () => [{ viewers: 1 }] as never;
      if (surface === 'pane') terminals.paneWatchers = async () => ({ kind: 'read', watchers: 1 });
      Object.assign(w.host, { terminals: () => (surface === 'unknown-terminals' ? undefined : terminals) });
      if (surface === 'browser') Object.assign(w.host, { browsers: () => ({ pagesOf: async () => [{}] }) });
      await w.tick();
      expect(await w.sent('b')).toEqual([]);
      expect(await w.sent('top')).toEqual([]);
      Object.assign(w.host, { terminals: () => fakeTerminals(), browsers: () => undefined });
      await w.tick();
      expect(await w.sent('b')).toHaveLength(1);
      w.stop();
    }
  });
  it('does not deliver after disarm while masking is in flight', async () => {
    const w = subsystemWorld();
    const redact = w.k.kernel.redaction.read.bind(w.k.kernel.redaction);
    w.k.kernel.redaction.read = async () => {
      w.stop();
      throw new Error('stopped during redaction');
    };
    await w.tick();
    expect(await w.sent('b')).toEqual([]);
    expect(await w.sent('top')).toEqual([]);
    w.k.kernel.redaction.read = redact;
    w.restart();
    await w.tick();
    expect(await w.sent('b')).toHaveLength(1);
    w.stop();
  });
  it('persists wait receipts beside a concurrent sweep write', async () => {
    const w = subsystemWorld();
    await w.tick();
    const store = new StateWardenStateStore(w.k.kernel.state);
    await store.write({});
    w.restart();
    await w.tick();
    expect(await w.sent('b')).toHaveLength(1);
    const memory = new StateMachineMembers(w.k.kernel.state, 'wait-list');
    // The episode and the wait's own receipt entry.
    expect(Object.keys(await memory.read())).toHaveLength(2);
    w.stop();
  });
  it('Mailbox deduplicates an interrupted receipt write with the durable episode id', async () => {
    const w = subsystemWorld();
    w.stop();
    const memory = new StateMachineMembers(w.k.kernel.state, 'wait-list');
    let crash = true;
    const make = () =>
      new WardenWaitList({
        read: async () =>
          await readWaitList(w.board, [
            { ...fleet[0]!, config: { ...fleet[0]!.config, parent: 'b' } },
            { ...fleet[1]!, config: { ...fleet[1]!.config, parent: 'top' } },
            fleet[2]!,
          ]),
        allowed: async () => true,
        held: async () => undefined,
        mask: async message => message,
        memory: {
          read: () => memory.read(),
          write: async value => {
            if (crash && Object.values(value).some(entry => entry.some(word => word.startsWith('done:nudge'))))
              throw new Error('receipt crash');
            await memory.write(value);
          },
        },
        token: () => 'durable-token',
        nowMs: () => Date.parse(START),
        unled: () => {},
        send: async (id, message, sendId) => {
          const receipt = await w.conversation.send(
            ferretId(id),
            { kind: 'warden', delivery: 'live-lead' },
            { message, sendId, label: 'action' },
          );
          return receipt.ok && receipt.value.fate === 'delivered' ? 'sent' : 'unknown';
        },
      });
    await expect(make().look()).rejects.toThrow('receipt crash');
    crash = false;
    await make().look();
    expect(await w.sent('b')).toHaveLength(1);
    expect(await w.sent('top')).toHaveLength(1);
  });
  it('refuses damaged wait memory and preserves other state namespaces', async () => {
    const w = subsystemWorld();
    w.stop();
    const memory = new StateWaitList(w.k.kernel.state);
    expect(await memory.read()).toEqual({});
    await w.k.kernel.state.write(WARDEN_STATE, { format: 1, machineNotices: { other: { a: ['kept'] } } });
    expect(await memory.read()).toEqual({});
    await memory.write({ edge: ['episode', 'done:nudge'] });
    expect(await memory.read()).toEqual({ edge: ['episode', 'done:nudge'] });
    expect(await new StateMachineMembers(w.k.kernel.state, 'other').read()).toEqual({ a: ['kept'] });
    await w.k.kernel.state.write(WARDEN_STATE, { format: 1, machineNotices: 'damaged' });
    await expect(memory.read()).rejects.toThrow();
    const broken = {
      ...w.k.kernel.state,
      read: async () => ({ ok: false, error: { sentence: 'disk damaged' } }),
    } as never;
    await expect(new StateWaitList(broken).read()).rejects.toThrow('disk damaged');
  });
});

for (const network of NETWORKS)
  it('offline wait-list through late.outage: ' + network, async () => {
    const w = subsystemWorld(network);
    try {
      const before = await new StateWaitList(w.k.kernel.state).read();
      await w.tick();
      await w.tick();
      expect((await w.sent('b')).length + (await w.sent('top')).length).toBe(network === 'refused' ? 0 : 2);
      if (network === 'refused') expect(await new StateWaitList(w.k.kernel.state).read()).toEqual(before);
    } finally {
      w.stop();
    }
  });

it('r1-5 an outage discovered by the final recipient hold returns the claim without a failed-send journal', async () => {
  const { default: feature } = await import('../../daemon/features/180-wait-list.feature.ts');
  const k = fakeKernel({ start: START });
  const w = boardWorld();
  let down = false;
  let holds = 0;
  let sends = 0;
  const serving = feature.register({
    host: { board: () => w.board },
    kernel: k.kernel,
    fleetNow: async () => fleet,
    boundedHold: async (read: Promise<string | undefined>) => await read,
    ladderHeld: async () => {
      if (++holds === 3) {
        down = true;
        return 'held';
      }
      return undefined;
    },
    currentConfig: async () => ({ enabled: true, mayActAlone: { nudge: true } }),
    conversation: {
      send: async () => {
        sends++;
        throw Error('unexpected send');
      },
    },
    nowMs: () => k.kernel.clock.nowMs(),
    late: { outage: { offlineNow: async () => down } },
  } as never);
  const armed = serving.arm!(() => false);
  try {
    await k.clock.advance(30_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(holds).toBe(3);
    expect(sends).toBe(0);
    expect(await new StateWaitList(k.kernel.state).read()).toEqual({});
    expect(k.logged).toEqual([]);
  } finally {
    armed.stopTick?.();
  }
});

import { NETWORKS, offlineGate } from '../support/offline.ts';
import { describe, expect, it } from 'bun:test';
import { peerWait, waitLive, waitLoops, waitNotices, type FerretWait } from '../../daemon/lib/wait-list.ts';
import { WardenWaitList, type WaitListPorts, type WaitListSnapshot } from '../../daemon/lib/wait-list-service.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';

const NOW = 3_600_000;
const ferret = (id: string, parent?: string): WardenSessionView => ({
  config: { id, mode: 'auto', ...(parent === undefined ? {} : { parent }) },
  state: { status: 'running', turnState: 'your-turn' },
  hasLiveMonitor: true,
});
const a = ferret('a', 'b');
const b = ferret('b', 'top');
const top = ferret('top');
const edge = (from = 'a', to = 'b'): FerretWait => ({ key: `${from}-${to}`, from, to, card: 'F1', on: 'F2', since: 0 });
const snapshot = (): WaitListSnapshot => ({ waits: [edge()], fleet: [a, b, top] });

describe('wait deadlines and loop routing', () => {
  it('waits until exactly fifteen minutes, then names both ferrets and cards', () => {
    expect(waitNotices([edge()], [a, b, top], 899_999)).toEqual([]);
    const notices = waitNotices([edge()], [a, b, top], 900_000);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ step: 'nudge', to: 'b' });
    expect(notices[0]!.message).toContain('a on &F1 waits for b on &F2');
    expect(waitNotices([edge()], [a, b, top], 2_699_999)).toHaveLength(1);
    expect(waitNotices([edge()], [a, b, top], 2_700_000).map(notice => [notice.step, notice.to])).toEqual([
      ['nudge', 'b'],
      ['lead', 'top'],
    ]);
  });
  it('refuses missing, dead, unreadable, finished, interactive, working and input-waiting targets', () => {
    expect(waitNotices([edge()], [a], NOW)).toEqual([]);
    for (const target of [
      { ...b, hasLiveMonitor: false },
      { ...b, state: { ...b.state, status: 'stopped' as const } },
      { ...b, state: { ...b.state, finishedAt: '2026-12-20T00:00:00Z' } },
    ])
      expect(waitNotices([edge()], [a, target, top], NOW)).toEqual([]);
    for (const target of [
      { ...b, config: { ...b.config, mode: 'interactive' as const } },
      { ...b, state: { ...b.state, turnState: 'working' as const } },
      { ...b, state: { ...b.state, turnState: 'needs-input' as const } },
      { ...b, state: { status: 'running' as const } },
    ])
      expect(waitNotices([edge()], [a, target, top], NOW).map(notice => notice.step)).toEqual(['lead']);
    expect(waitNotices([edge()], [{ ...a, hasLiveMonitor: false }, b], NOW)).toEqual([]);
    expect(waitLive({ ...a, state: { status: 'starting' } })).toBe(false);
    expect(waitNotices([edge()], [a, b, top], NOW)).toHaveLength(2);
  });
  it('ignores self waits and unknown or future wait instants', () => {
    for (const wait of [edge('a', 'a'), { ...edge(), since: NaN }, { ...edge(), since: NOW + 1 }])
      expect(waitNotices([wait], [a, b, top], NOW)).toEqual([]);
    expect(waitNotices([edge()], [a, b, top], NOW)).toHaveLength(2);
  });
  it('never falls back to the owner when a lead is absent or has no live monitor, and tells one the owner chats with', () => {
    for (const fleet of [
      [a, ferret('b')],
      [a, b],
      [a, b, { ...top, hasLiveMonitor: false }],
    ])
      expect(
        waitNotices([edge()], fleet, NOW)
          .filter(notice => notice.to !== undefined)
          .map(notice => notice.step),
      ).toEqual(['nudge']);
    const chat = { ...top, config: { ...top.config, mode: 'interactive' as const } };
    expect(waitNotices([edge()], [a, b, chat], NOW).map(notice => [notice.step, notice.to])).toEqual([
      ['nudge', 'b'],
      ['lead', 'top'],
    ]);
  });
  it('reports a two-ferret loop within one sweep, to the shared lead, without a deadline', () => {
    const waits = [edge(), edge('b', 'a')];
    const notices = waitNotices(waits, [a, b, top], 0);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ step: 'cycle', to: 'top' });
    expect(notices[0]!.message).toContain('a on &F1 waits for b on &F2');
    expect(notices[0]!.message).toContain('b on &F1 waits for a on &F2');
    expect(waitNotices(waits.toReversed(), [a, b, top], 0)[0]!.key).toBe(notices[0]!.key);
  });
  it('groups overlapping cycles and ignores tails and acyclic waits', () => {
    const waits = [edge(), edge('b', 'a'), edge('b', 'c'), edge('c', 'b'), edge('c', 'd'), edge('e', 'f')];
    expect(waitLoops(waits)).toEqual([waits.slice(0, 4)]);
    expect(waitLoops([])).toEqual([]);
  });
  it('chooses the nearest shared lead, else a deterministic top-most lead', () => {
    const waits = [edge(), edge('b', 'a')];
    expect(waitNotices(waits, [a, b, ferret('top', 'grand'), ferret('grand')], 0)[0]!.to).toBe('top');
    const apart = [
      ferret('a', 'left'),
      ferret('b', 'right'),
      ferret('left', 'highest'),
      ferret('right'),
      ferret('highest'),
    ];
    expect(waitNotices(waits, apart, 0)[0]!.to).toBe('highest');
    expect(waitNotices(waits, [ferret('a'), ferret('b')], 0)[0]?.to).toBeUndefined();
  });
  it('walks past a stopped lead and bounds cyclic lineages', () => {
    const fleet = [a, b, { ...ferret('top', 'grand'), state: { status: 'stopped' as const } }, ferret('grand')];
    expect(waitNotices([edge()], fleet, NOW)[1]!.to).toBe('grand');
    expect(waitNotices([edge()], [a, b, ferret('top', 'b')], NOW)).toHaveLength(2);
  });
});

/** A send id without its digest of the recipient and waits. */
const stem = (id: string): string => id.replace(/-[0-9a-f]{16}$/u, '');

function world() {
  let memory: Record<string, readonly string[]> = {};
  let current: WaitListSnapshot | undefined = snapshot();
  let number = 0;
  const sent: { to: string; message: string; id: string }[] = [];
  const unled: string[] = [];
  const ports: WaitListPorts = {
    read: async () => current,
    allowed: async () => true,
    held: async () => undefined,
    mask: async message => message,
    send: async (to, message, id) => {
      sent.push({ to, message, id });
      return 'sent';
    },
    memory: {
      read: async () => memory,
      write: async value => {
        memory = value;
      },
    },
    token: () => `token-${++number}`,
    nowMs: () => NOW,
    unled: message => {
      unled.push(message);
    },
  };
  return {
    ports,
    sent,
    unled,
    memory: () => memory,
    set: (value: WaitListSnapshot | undefined) => {
      current = value;
    },
    look: async () => await new WardenWaitList(ports).look(),
  };
}

describe('a loop is judged on every open wait, not only the live ones', () => {
  const c = ferret('c', 'top');
  const ring = [edge(), edge('b', 'c'), edge('c', 'a')];
  it('tells the lead of a loop only while every member is live, under one stable key', () => {
    const whole = waitNotices(ring, [a, b, c, top], 0);
    expect(whole.map(notice => notice.step)).toEqual(['cycle']);
    const gone = waitNotices(ring, [a, b, { ...c, hasLiveMonitor: false }, top], 0);
    expect(gone).toEqual([]);
    expect(whole[0]!.key).toBe(JSON.stringify(['cycle', ring.map(wait => wait.key).sort()]));
  });
  it('does not make a smaller loop of the live members while a third member is away', () => {
    const waits = [edge(), edge('b', 'a'), edge('b', 'c'), edge('c', 'b')];
    expect(waitNotices(waits, [a, b, c, top], 0).map(notice => notice.step)).toEqual(['cycle']);
    expect(waitNotices(waits, [a, b, { ...c, state: { status: 'starting' as const } }, top], 0)).toEqual([]);
  });
});

describe('durable wait episodes', () => {
  it('sends each step once across a restart, retaining masked text and a stable send id', async () => {
    const w = world();
    w.ports.mask = async message => `masked: ${message}`;
    await w.look();
    await w.look();
    expect(w.sent.map(send => [send.to, stem(send.id)])).toEqual([
      ['b', 'warden-wait-token-1-nudge'],
      ['top', 'warden-wait-token-1-lead'],
    ]);
    expect(w.sent.every(send => send.message.startsWith('masked: '))).toBe(true);
  });
  it('retires receipts only when a wait closes and starts a new episode when it reopens', async () => {
    const w = world();
    await w.look();
    w.set({ ...snapshot(), waits: [] });
    await w.look();
    expect(w.memory()).toEqual({});
    w.set(snapshot());
    await w.look();
    expect(w.sent.map(send => stem(send.id))).toEqual([
      'warden-wait-token-1-nudge',
      'warden-wait-token-1-lead',
      'warden-wait-token-2-nudge',
      'warden-wait-token-2-lead',
    ]);
  });
  it('keeps one episode while a ferret is briefly away, for a wait and for a loop', async () => {
    const w = world();
    await w.look();
    const away = { ...b, hasLiveMonitor: false };
    w.set({ ...snapshot(), fleet: [a, away, top] });
    await w.look();
    w.set(snapshot());
    await w.look();
    w.ports.nowMs = () => 0;
    const waits = [edge(), edge('b', 'a'), edge('b', 'c'), edge('c', 'b')];
    const c = ferret('c', 'top');
    w.set({ waits, fleet: [a, b, c, top] });
    await w.look();
    w.set({ waits, fleet: [a, b, { ...c, hasLiveMonitor: false }, top] });
    await w.look();
    w.set({ waits, fleet: [a, b, c, top] });
    await w.look();
    expect(w.sent.map(send => stem(send.id))).toEqual([
      'warden-wait-token-1-nudge',
      'warden-wait-token-1-lead',
      'warden-wait-token-2-cycle',
    ]);
  });
  it('does nothing when disabled, unreadable or the screen is held, including unknown holds', async () => {
    const w = world();
    w.ports.allowed = async () => false;
    await w.look();
    w.ports.allowed = async () => true;
    w.set(undefined);
    await w.look();
    w.set(snapshot());
    w.ports.held = async () => 'held or unknown';
    await w.look();
    expect(w.sent).toEqual([]);
    expect(w.memory()).toEqual({});
    w.ports.held = async () => undefined;
    await w.look();
    expect(w.sent).toHaveLength(2);
  });
  it('refuses stale waits, recipients and settings after asynchronous masking', async () => {
    for (const change of ['closed', 'missing', 'working', 'disabled', 'held']) {
      const w = world();
      w.ports.mask = async message => {
        if (change === 'closed') w.set({ ...snapshot(), waits: [] });
        if (change === 'missing') w.set(undefined);
        if (change === 'working')
          w.set({ ...snapshot(), fleet: [a, { ...b, state: { ...b.state, turnState: 'working' } }, top] });
        if (change === 'disabled') w.ports.allowed = async () => false;
        if (change === 'held') w.ports.held = async () => 'a person took it';
        return message;
      };
      await w.look();
      // A blocker that went back to work is no longer nudged, but its lead is still due its notice.
      expect(w.sent.map(send => send.to)).toEqual(change === 'working' ? ['top'] : []);
      w.ports.mask = async message => message;
      w.ports.allowed = async () => true;
      w.ports.held = async () => undefined;
      w.set(snapshot());
      await w.look();
      expect(w.sent).toHaveLength(2);
    }
  });
  it('fails closed on damaged memory, state I/O, board I/O and failed redaction', async () => {
    for (const point of ['parse', 'read', 'write', 'board', 'mask']) {
      const w = world();
      const fail = async (): Promise<never> => {
        throw new Error(point);
      };
      if (point === 'parse') w.ports.memory.read = async () => ({ corrupt: [] });
      if (point === 'read') w.ports.memory.read = fail;
      if (point === 'write') w.ports.memory.write = fail;
      if (point === 'board') w.ports.read = fail;
      if (point === 'mask') w.ports.mask = fail;
      await expect(w.look()).rejects.toThrow();
      expect(w.sent).toEqual([]);
    }
  });
  it('retries failed sends using their durable pending id and recipient', async () => {
    const w = world();
    w.ports.send = async (to, message, id) => {
      w.sent.push({ to, message, id });
      return 'unknown';
    };
    await w.look();
    await w.look();
    expect(w.sent[0]!.id).toBe(w.sent[2]!.id);
    expect(w.sent[1]!.id).toBe(w.sent[3]!.id);
    w.set({ ...snapshot(), fleet: [a, ferret('b', 'new'), ferret('new')] });
    await w.look();
    expect(w.sent.some(send => send.to === 'new')).toBe(false);
  });
  it('replays a send whose receipt write crashed without inventing a new id', async () => {
    const w = world();
    const write = w.ports.memory.write;
    let fail = true;
    w.ports.memory.write = async value => {
      if (fail && Object.values(value).some(entry => entry.some(word => word.startsWith('done:nudge'))))
        throw new Error('crash');
      await write(value);
    };
    await expect(w.look()).rejects.toThrow('crash');
    fail = false;
    await w.look();
    expect(w.sent[0]!.id).toBe(w.sent[1]!.id);
    expect(w.sent).toHaveLength(3);
  });
  it('rechecks waits after the durable pending write, before any send', async () => {
    const w = world();
    const write = w.ports.memory.write;
    w.ports.memory.write = async value => {
      await write(value);
      w.set({ ...snapshot(), waits: [] });
    };
    await w.look();
    expect(w.sent).toEqual([]);
    w.ports.memory.write = write;
    w.set(snapshot());
    await w.look();
    expect(w.sent).toHaveLength(2);
  });
  it('keeps one loop receipt across sweeps, restarts, and temporarily missing leads', async () => {
    const w = world();
    w.ports.nowMs = () => 0;
    w.set({ ...snapshot(), waits: [edge(), edge('b', 'a')] });
    await w.look();
    await w.look();
    w.set({ waits: [edge(), edge('b', 'a')], fleet: [a, b] });
    await w.look();
    w.set({ ...snapshot(), waits: [edge(), edge('b', 'a')] });
    await w.look();
    expect(w.sent).toHaveLength(1);
    expect(stem(w.sent[0]!.id)).toEndWith('-cycle');
  });
  it('logs a missing lead once, with masked words and no owner fallback, and can deliver when a lead appears', async () => {
    const w = world();
    w.ports.mask = async message => `masked: ${message}`;
    w.set({ ...snapshot(), fleet: [a, b] });
    await w.look();
    await w.look();
    expect(w.unled).toHaveLength(1);
    expect(w.unled[0]).toStartWith('masked: ');
    expect(w.sent.map(send => send.to)).toEqual(['b']);
    w.set(snapshot());
    await w.look();
    expect(w.sent.map(send => send.to)).toEqual(['b', 'top']);
  });
  it('serializes overlapping sweeps and releases the guard after a failed read', async () => {
    const w = world();
    let release!: () => void;
    const blocked = new Promise<void>(resolve => {
      release = resolve;
    });
    const allowed = w.ports.allowed;
    w.ports.allowed = async () => {
      await blocked;
      return true;
    };
    const service = new WardenWaitList(w.ports);
    const first = service.look();
    await service.look();
    expect(w.sent).toEqual([]);
    release();
    await first;
    w.ports.allowed = allowed;
    await service.look();
    expect(w.sent).toHaveLength(2);
  });
  it('releases its in-flight guard after an unreadable board', async () => {
    const w = world();
    const read = w.ports.read;
    w.ports.read = async () => {
      throw new Error('board unreadable');
    };
    const service = new WardenWaitList(w.ports);
    await expect(service.look()).rejects.toThrow('board unreadable');
    w.ports.read = read;
    await service.look();
    expect(w.sent).toHaveLength(2);
  });
  it('keeps every receipt when an already observed board becomes unreadable', async () => {
    const w = world();
    await w.look();
    const before = structuredClone(w.memory());
    const read = w.ports.read;
    w.ports.read = async () => {
      throw new Error('snapshot unavailable');
    };
    await expect(w.look()).rejects.toThrow('snapshot unavailable');
    expect(w.memory()).toEqual(before);
    w.ports.read = read;
    await w.look();
    expect(w.sent).toHaveLength(2);
  });
});

const MINUTE = 60_000;
const peerLane = ['p1', 'p2', 'p3', 'p4'].map(id => ferret(id, 'top'));
const peerWaits = peerLane.map(
  ({ config }, index): FerretWait => ({
    key: `w${index}`,
    from: config.id,
    to: 'b',
    card: `F${index}`,
    on: 'F9',
    since: 0,
  }),
);
const peerFleet = [...peerLane, b, top];
const toldAt = (waits: readonly FerretWait[], fleet: readonly WardenSessionView[], minutes: number) =>
  waitNotices(waits, fleet, minutes * MINUTE).map(notice => [notice.step, notice.to]);

describe('who is a peer', () => {
  const view = (sessions: readonly WardenSessionView[]) => new Map(sessions.map(s => [s.config.id, s]));
  const wait = (from: string, to: string): FerretWait => ({
    key: `${from}-${to}`,
    from,
    to,
    card: 'F1',
    on: 'F2',
    since: 0,
  });
  it('is true when neither ferret is an ancestor of the other, however deep', () => {
    expect(peerWait(wait('a', 'b'), view([ferret('a', 'top'), b, top]))).toBe(true);
    const cousins = [ferret('x', 'm1'), ferret('m1', 'top'), ferret('y', 'm2'), ferret('m2', 'top'), top];
    expect(peerWait(wait('x', 'y'), view(cousins))).toBe(true);
    const unequal = [ferret('x', 'm1'), ferret('m1', 'top'), ferret('y', 'top'), top];
    expect(peerWait(wait('x', 'y'), view(unequal))).toBe(true);
  });
  it('is false for a lead waiting on a descendant, a descendant on an ancestor, and a grandparent on a grandchild', () => {
    const line = view([ferret('child', 'parent'), ferret('parent', 'grand'), ferret('grand')]);
    for (const [from, to] of [
      ['parent', 'child'],
      ['child', 'parent'],
      ['grand', 'child'],
      ['child', 'grand'],
    ] as const)
      expect(peerWait(wait(from, to), line)).toBe(false);
  });
  it('is false when either lineage cannot be read in full: a missing record, a loop, or too many generations', () => {
    expect(peerWait(wait('a', 'b'), view([ferret('a', 'gone'), b, top]))).toBe(false);
    expect(peerWait(wait('a', 'b'), view([a, ferret('b', 'a')]))).toBe(false);
    expect(peerWait(wait('a', 'b'), view([ferret('a', 'a'), b, top]))).toBe(false);
    expect(peerWait(wait('a', 'missing'), view([a, b, top]))).toBe(false);
    const deep = Array.from({ length: 20 }, (_, index) => ferret(`g${index}`, `g${index + 1}`));
    expect(peerWait(wait('g0', 'b'), view([...deep, b, top]))).toBe(false);
  });
});

describe('peer waits are one message per step (people case 3, #peer)', () => {
  it('batches four sibling waits: one message to the peer at 15 minutes, one to the top lead at 60, none at 45', () => {
    expect(toldAt(peerWaits, peerFleet, 14.99)).toEqual([]);
    const first = waitNotices(peerWaits, peerFleet, 15 * MINUTE);
    expect(first.map(notice => [notice.step, notice.to])).toEqual([['nudge', 'b']]);
    expect(first[0]!.message).toContain('4 waits on b');
    for (const { config } of peerLane) expect(first[0]!.message).toContain(`${config.id} on &F`);
    expect(first[0]!.key).toBe(JSON.stringify(['peer', 'b']));
    expect(toldAt(peerWaits, peerFleet, 45)).toEqual([['nudge', 'b']]);
    expect(toldAt(peerWaits, peerFleet, 59)).toEqual([['nudge', 'b']]);
    const hour = waitNotices(peerWaits, peerFleet, 60 * MINUTE);
    expect(hour.map(notice => [notice.step, notice.to])).toEqual([
      ['nudge', 'b'],
      ['top', 'top'],
    ]);
    expect(hour[1]!.message).toContain('top lead above b');
  });
  it('batches per target and names only the waits that are due', () => {
    const split = [peerWaits[0]!, { ...peerWaits[1]!, since: 10 * MINUTE }, { ...peerWaits[2]!, to: 'c' }];
    const notices = waitNotices(split, [...peerFleet, ferret('c', 'top')], 15 * MINUTE);
    expect(notices.map(notice => [notice.step, notice.to])).toEqual([
      ['nudge', 'b'],
      ['nudge', 'c'],
    ]);
    expect(notices[0]!.message).toContain('1 wait on b');
    expect(notices[0]!.message).not.toContain('p2');
    expect(notices[0]!.compose([notices[0]!.members[0]!])).toBe(notices[0]!.message);
  });
  it('sends nested peers to the top-most live lead, one the owner chats with too, and nobody when no lead is live', () => {
    const nested = [
      ferret('x', 'm1'),
      ferret('m1', 'top'),
      ferret('y', 'm2'),
      ferret('m2', 'grand'),
      ferret('grand'),
      top,
    ];
    const wait: FerretWait = { key: 'x-y', from: 'x', to: 'y', card: 'F1', on: 'F2', since: 0 };
    expect(toldAt([wait], nested, 60)).toEqual([
      ['nudge', 'y'],
      ['top', 'grand'],
    ]);
    const unled = [ferret('x'), ferret('y')];
    expect(toldAt([wait], unled, 60)).toEqual([
      ['nudge', 'y'],
      ['top', undefined],
    ]);
    const chat = [{ ...top, config: { ...top.config, mode: 'interactive' as const } }, ...peerLane, b];
    expect(toldAt(peerWaits, chat, 60).filter(([step]) => step === 'top')).toEqual([['top', 'top']]);
  });
  it('treats a lead and its descendants as the ordinary wait, and never tells a lead about its own wait', () => {
    const line = [ferret('child', 'parent'), ferret('parent', 'grand'), ferret('grand')];
    const wait = (from: string, to: string): FerretWait => ({
      key: `${from}-${to}`,
      from,
      to,
      card: 'F1',
      on: 'F2',
      since: 0,
    });
    expect(toldAt([wait('grand', 'child')], line, 60)).toEqual([
      ['nudge', 'child'],
      ['lead', 'parent'],
    ]);
    // The waiter is the nearest lead of the ferret it waits on: it is poked, never told about itself.
    expect(toldAt([wait('parent', 'child')], line, 60)).toEqual([['nudge', 'child']]);
    // A lineage that cannot be read in full is today's wait: poked, then its (absent) lead is logged.
    expect(toldAt([wait('a', 'b')], [ferret('a', 'gone'), b, top], 60)).toEqual([
      ['nudge', 'b'],
      ['lead', 'top'],
    ]);
  });
});

describe('the peer batch is one durable episode', () => {
  const batchWorld = () => {
    const w = world();
    w.set({ waits: peerWaits, fleet: peerFleet });
    return w;
  };
  const ids = (w: ReturnType<typeof world>) => w.sent.map(send => [send.to, stem(send.id)]);

  it('sends four waits on one peer as one nudge and one top notice, once across sweeps and restarts', async () => {
    const w = batchWorld();
    w.ports.nowMs = () => 15 * MINUTE;
    await w.look();
    await w.look();
    w.ports.nowMs = () => 60 * MINUTE;
    await w.look();
    await w.look();
    expect(ids(w)).toEqual([
      ['b', 'warden-wait-token-1-nudge'],
      ['top', 'warden-wait-token-1-top'],
    ]);
    expect(w.sent[0]!.message).toContain('4 waits on b');
  });
  it('keeps the episode while any wait on the peer is open and starts a new one when all have closed', async () => {
    const w = batchWorld();
    await w.look();
    w.set({ waits: peerWaits.slice(0, 1), fleet: peerFleet });
    await w.look();
    expect(Object.keys(w.memory()).sort()).toEqual(
      [JSON.stringify(['peer', 'b']), JSON.stringify(['told', 'w0'])].sort(),
    );
    expect(w.sent).toHaveLength(2);
    w.set({ waits: [], fleet: peerFleet });
    await w.look();
    expect(w.memory()).toEqual({});
    w.set({ waits: peerWaits, fleet: peerFleet });
    await w.look();
    expect(w.sent.map(send => stem(send.id))).toEqual([
      'warden-wait-token-1-nudge',
      'warden-wait-token-1-top',
      'warden-wait-token-2-nudge',
      'warden-wait-token-2-top',
    ]);
  });
  it('spends the receipt only for the members named: a wait that joins later is named alone, under its own id', async () => {
    const w = batchWorld();
    await w.look();
    const late: FerretWait = { ...peerWaits[0]!, key: 'late', from: 'p5', card: 'F5' };
    w.set({ waits: [...peerWaits, late], fleet: [...peerFleet, ferret('p5', 'top')] });
    await w.look();
    await w.look();
    const nudges = w.sent.filter(send => send.to === 'b');
    expect(nudges.map(send => stem(send.id))).toEqual(['warden-wait-token-1-nudge', 'warden-wait-token-1-nudge']);
    expect(nudges[1]!.id).not.toBe(nudges[0]!.id);
    expect(nudges[1]!.message).toContain('1 wait on b');
    expect(nudges[1]!.message).not.toContain('p1 on');
  });
  it('re-plans on the next look when the member set changed while the send was prepared, never naming a closed card', async () => {
    const w = batchWorld();
    w.ports.nowMs = () => 15 * MINUTE;
    let once = true;
    w.ports.mask = async message => {
      if (once) {
        once = false;
        w.set({ waits: peerWaits.slice(1), fleet: peerFleet });
      }
      return message;
    };
    await w.look();
    expect(w.sent).toEqual([]);
    expect(w.memory()[JSON.stringify(['peer', 'b'])]!.some(word => word.startsWith('nudge@'))).toBe(false);
    await w.look();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]!.message).toContain('3 waits on b');
    expect(w.sent[0]!.message).not.toContain('p1 on');
  });
  it('leaves the waits of a send written down for someone else alone', async () => {
    const w = batchWorld();
    w.ports.nowMs = () => 15 * MINUTE;
    await w.ports.memory.write({ [JSON.stringify(['peer', 'b'])]: ['token-9', 'nudge@["elsewhere",["w0"]]'] });
    await w.look();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]!.message).toContain('3 waits on b');
    expect(w.sent[0]!.message).not.toContain('p1 on');
  });
  it('plans nothing while a written-down send does not read', async () => {
    for (const pending of ['nudge@not json', 'nudge@["b",[]]']) {
      const w = batchWorld();
      w.ports.nowMs = () => 15 * MINUTE;
      await w.ports.memory.write({ [JSON.stringify(['peer', 'b'])]: ['token-9', pending] });
      await w.look();
      expect(w.sent).toEqual([]);
    }
  });
  it('tells the top lead once whoever was live: a lead that returns later is never told again', async () => {
    const w = world();
    w.ports.nowMs = () => 60 * MINUTE;
    const chain = [...peerLane, ferret('b', 'mid'), ferret('mid', 'top')];
    w.set({ waits: peerWaits, fleet: [...chain, { ...top, hasLiveMonitor: false }] });
    await w.look();
    expect(w.sent.filter(send => stem(send.id).endsWith('-top')).map(send => [send.to, stem(send.id)])).toEqual([
      ['mid', 'warden-wait-token-1-top'],
    ]);
    w.set({ waits: peerWaits, fleet: [...chain, top] });
    await w.look();
    expect(w.sent.filter(send => stem(send.id).endsWith('-top'))).toHaveLength(1);
  });
  it('stays quiet while the peer or the top lead is held by a person', async () => {
    const w = batchWorld();
    w.ports.nowMs = () => 60 * MINUTE;
    w.ports.held = async id => (id === 'b' || id === 'top' ? 'a person holds it' : undefined);
    await w.look();
    expect(w.sent).toEqual([]);
    expect(w.memory()).toEqual({});
  });
  it('logs a top lead that does not exist once, never to the owner', async () => {
    const w = world();
    w.ports.nowMs = () => 60 * MINUTE;
    w.set({ waits: peerWaits, fleet: [ferret('p1'), ferret('p2'), ferret('p3'), ferret('p4'), ferret('b')] });
    await w.look();
    await w.look();
    expect(w.unled).toHaveLength(1);
    expect(w.sent.map(send => send.to)).toEqual(['b']);
  });
});

describe('a send id names one recipient and one set of waits', () => {
  const key = JSON.stringify(['peer', 'b']);
  /** Mailbox keeps the first message of a (recipient, id) and answers every repeat as delivered without keeping it. */
  const mailbox = () => {
    const w = world();
    w.set({ waits: peerWaits, fleet: peerFleet });
    w.ports.nowMs = () => 15 * MINUTE;
    const kept = new Map<string, string>();
    w.ports.send = async (to, message, id) => {
      w.sent.push({ to, message, id });
      const receipt = JSON.stringify([to, id]);
      if (!kept.has(receipt)) kept.set(receipt, message);
      return 'sent';
    };
    const crashBeforeReceipt = async () => {
      const write = w.ports.memory.write;
      w.ports.memory.write = async value => {
        if (Object.values(value).some(entry => entry.some(word => word.startsWith('done:')))) throw new Error('crash');
        await write(value);
      };
      await expect(w.look()).rejects.toThrow('crash');
      w.ports.memory.write = write;
    };
    const told = () => [...kept.values()];
    const spent = () =>
      Object.values(w.memory())
        .flat()
        .filter(word => word.startsWith('done:'))
        .sort();
    return { w, told, spent, crashBeforeReceipt };
  };
  const offline = (id: string) => peerFleet.map(s => (s.config.id === id ? { ...s, hasLiveMonitor: false } : s));
  const two = peerWaits.slice(0, 2);

  it('waits for a briefly offline ferret and replays exactly what it wrote down', async () => {
    const { w, told, spent, crashBeforeReceipt } = mailbox();
    w.set({ waits: two, fleet: peerFleet });
    await crashBeforeReceipt();
    w.set({ waits: two, fleet: offline('p1') });
    await w.look();
    expect(spent()).toEqual([]);
    expect(w.sent).toHaveLength(1);
    w.set({ waits: two, fleet: peerFleet });
    await w.look();
    await w.look();
    expect(w.sent.map(send => send.id)).toEqual([w.sent[0]!.id, w.sent[0]!.id]);
    expect(told()).toHaveLength(1);
    expect(spent()).toEqual(['done:nudge:w0', 'done:nudge:w1']);
  });
  it('delivers a wait that falls due after the written-down one closed, under its own id', async () => {
    const { w, told, spent, crashBeforeReceipt } = mailbox();
    w.set({ waits: [two[0]!], fleet: peerFleet });
    await crashBeforeReceipt();
    w.set({ waits: [two[1]!], fleet: peerFleet });
    await w.look();
    expect(told()).toHaveLength(2);
    expect(told()[1]).toContain('p2 on &F1');
    expect(spent()).toEqual(['done:nudge:w1']);
  });
  it('never tells a wait again when its written-down send can no longer be replayed exactly', async () => {
    const { w, told, spent, crashBeforeReceipt } = mailbox();
    w.set({ waits: two, fleet: peerFleet });
    await crashBeforeReceipt();
    const extra: FerretWait = peerWaits[2]!;
    w.set({ waits: [two[1]!, extra], fleet: peerFleet });
    await w.look();
    await w.look();
    expect(w.sent).toHaveLength(2);
    expect(told()[1]).toContain('1 wait on b');
    expect(told()[1]).toContain('p3 on &F2');
    expect(spent()).toEqual(['done:nudge:w2']);
  });
  it('tells the current top lead about a new wait while a send to an offline lead is still written down', async () => {
    const chain = [...peerLane, ferret('b', 'mid'), ferret('mid', 'top')];
    for (const open of [[peerWaits[2]!], [peerWaits[0]!, peerWaits[2]!]]) {
      const { w, told, crashBeforeReceipt } = mailbox();
      w.ports.nowMs = () => 60 * MINUTE;
      w.ports.held = async id => (id === 'b' ? 'a person holds it' : undefined);
      w.set({ waits: [peerWaits[0]!], fleet: [...chain, top] });
      await crashBeforeReceipt();
      w.set({ waits: open, fleet: [...chain, { ...top, hasLiveMonitor: false }] });
      await w.look();
      await w.look();
      expect(w.sent.map(send => send.to)).toEqual(['top', 'mid']);
      expect(told()[1]).toContain('p3 on &F2');
      expect(told()[1]).not.toContain('p1 on');
    }
  });
  it('forgets a send Mailbox refused, so a wait closing later never silences the others', async () => {
    const { w, told } = mailbox();
    const send = w.ports.send;
    w.ports.send = async () => 'refused';
    w.set({ waits: two, fleet: peerFleet });
    await w.look();
    expect(w.memory()[key]).toEqual(['token-1']);
    w.ports.send = send;
    w.set({ waits: [two[1]!], fleet: peerFleet });
    await w.look();
    expect(told()).toHaveLength(1);
    expect(told()[0]).toContain('p2 on &F1');
  });
});

describe('one receipt per wait, whichever route names it (blocker r4-2)', () => {
  /** `gone` is not in the roster: the waiter's lineage cannot be read, so the wait is told as a plain one. */
  const waiter = ferret('w1', 'gone');
  const wait: FerretWait = { key: 'w0', from: 'w1', to: 'b', card: 'F1', on: 'F9', since: 0 };
  const orphaned = [waiter, b, top];
  const restored = [waiter, ferret('gone'), b, top];
  const at15 = () => {
    const w = world();
    w.ports.nowMs = () => 15 * MINUTE;
    return w;
  };

  it('is told as a plain wait and as a peer wait in the two lineages', () => {
    expect(waitNotices([wait], orphaned, 15 * MINUTE).map(notice => notice.key)).toEqual(['w0']);
    expect(waitNotices([wait], restored, 15 * MINUTE).map(notice => notice.key)).toEqual([
      JSON.stringify(['peer', 'b']),
    ]);
  });
  it('never tells a plain-told wait again when its lineage is restored and Warden restarts', async () => {
    const w = at15();
    w.set({ waits: [wait], fleet: orphaned });
    await w.look();
    w.set({ waits: [wait], fleet: restored });
    await w.look();
    expect(w.sent).toHaveLength(1);
    w.set({ waits: [wait], fleet: orphaned });
    await w.look();
    expect(w.sent).toHaveLength(1);
  });
  it('never tells a peer-told wait again when its lineage is lost', async () => {
    const w = at15();
    w.set({ waits: [wait], fleet: restored });
    await w.look();
    w.set({ waits: [wait], fleet: orphaned });
    await w.look();
    expect(w.sent).toHaveLength(1);
  });
  it('counts the plain lead step and the peer top step as one lead receipt', async () => {
    const w = world();
    w.ports.nowMs = () => 60 * MINUTE;
    w.set({ waits: [wait], fleet: orphaned });
    await w.look();
    expect(w.sent.map(send => send.to)).toEqual(['b', 'top']);
    w.set({ waits: [wait], fleet: restored });
    await w.look();
    expect(w.sent).toHaveLength(2);
  });
  it('replays a plain send that may have arrived under its own id after the lineage changes, never a new one', async () => {
    const w = at15();
    w.ports.send = async (to, message, id) => {
      w.sent.push({ to, message, id });
      return 'unknown';
    };
    w.set({ waits: [wait], fleet: orphaned });
    await w.look();
    w.set({ waits: [wait], fleet: restored });
    await w.look();
    expect(w.sent).toHaveLength(2);
    expect(w.sent[1]!.id).toBe(w.sent[0]!.id);
    expect(w.sent[1]!.to).toBe('b');
  });
  it('drops a wait’s receipt with the wait', async () => {
    const w = at15();
    w.set({ waits: [wait], fleet: orphaned });
    await w.look();
    expect(Object.keys(w.memory())).toContain(JSON.stringify(['told', 'w0']));
    w.set({ waits: [], fleet: orphaned });
    await w.look();
    expect(w.memory()).toEqual({});
  });
});

describe('a send that is not provably refused stays written down (blocker r4-1)', () => {
  const key = JSON.stringify(['peer', 'b']);
  it('never re-sends the members of an ambiguous send under a new id when one of them closes', async () => {
    const w = world();
    w.set({ waits: peerWaits.slice(0, 2), fleet: peerFleet });
    w.ports.nowMs = () => 15 * MINUTE;
    w.ports.send = async (to, message, id) => {
      w.sent.push({ to, message, id });
      return 'unknown';
    };
    await w.look();
    w.set({ waits: peerWaits.slice(1, 2), fleet: peerFleet });
    await w.look();
    await w.look();
    expect(w.sent).toHaveLength(1);
    expect(w.memory()[key]!.some(word => word.startsWith('nudge@'))).toBe(true);
  });
});

describe('a replay is never forgotten, and a loop is written down like any wait (blockers r5-1, r5-2)', () => {
  const key = JSON.stringify(['peer', 'b']);
  it('keeps the written-down send when its replay is refused, since the first attempt may have arrived', async () => {
    const w = world();
    w.ports.nowMs = () => 15 * MINUTE;
    w.set({ waits: peerWaits.slice(0, 2), fleet: peerFleet });
    w.ports.send = async (to, message, id) => {
      w.sent.push({ to, message, id });
      return 'unknown';
    };
    await w.look();
    w.ports.send = async () => 'refused';
    await w.look();
    expect(w.memory()[key]!.some(word => word.startsWith('nudge@'))).toBe(true);
    w.ports.send = async (to, message, id) => {
      w.sent.push({ to, message, id });
      return 'sent';
    };
    await w.look();
    expect(w.sent.map(send => send.id)).toEqual([w.sent[0]!.id, w.sent[0]!.id]);
    expect(w.memory()[key]!.some(word => word.startsWith('nudge@'))).toBe(false);
  });
  it('never tells the next lead about a loop whose send to the nearest lead may have arrived', async () => {
    const mid = ferret('mid', 'top');
    const crew = [ferret('a', 'mid'), ferret('b', 'mid'), mid, top];
    const waits = [edge(), edge('b', 'a')];
    const w = world();
    w.ports.nowMs = () => 0;
    w.ports.send = async (to, message, id) => {
      w.sent.push({ to, message, id });
      return 'unknown';
    };
    w.set({ waits, fleet: crew });
    await w.look();
    expect(w.sent.map(send => send.to)).toEqual(['mid']);
    expect(
      Object.values(w.memory())
        .flat()
        .some(word => word.startsWith('cycle@')),
    ).toBe(true);
    // The nearest lead goes away and Warden restarts: the next lead must not be told under a different id.
    w.set({ waits, fleet: [...crew.slice(0, 2), { ...mid, state: { status: 'stopped' as const } }, top] });
    await w.look();
    expect(w.sent.map(send => send.to)).toEqual(['mid']);
    // When the nearest lead is back, the very same send is repeated exactly.
    w.set({ waits, fleet: crew });
    await w.look();
    expect(w.sent.map(send => [send.to, send.id])).toEqual([
      ['mid', w.sent[0]!.id],
      ['mid', w.sent[0]!.id],
    ]);
  });
});

for (const network of NETWORKS)
  it('offline wait-list: ' + network, async () => {
    const w = world();
    Object.assign(w.ports, { offlineNow: offlineGate(network) });
    await w.look();
    expect(w.sent.length).toBe(network === 'refused' ? 0 : 2);
    if (network === 'refused') expect(w.memory()).toEqual({});
  });
it('wait-list holds a send when masking discovers an outage, without claiming it', async () => {
  const w = world();
  let down = false;
  Object.assign(w.ports, { offlineNow: async () => down });
  w.ports.mask = async text => {
    down = true;
    return text;
  };
  await w.look();
  expect(w.sent).toEqual([]);
  expect(w.memory()).toEqual({});
});

it('returns a wait-list claim when the outage starts during the durable write', async () => {
  const w = world();
  let down = false;
  Object.assign(w.ports, { offlineNow: async () => down });
  const write = w.ports.memory.write;
  let first = true;
  w.ports.memory.write = async value => {
    await write(value);
    if (first) {
      first = false;
      down = true;
    }
  };
  await w.look();
  expect(w.sent).toEqual([]);
  expect(w.memory()).toEqual({});
});

it('the final send port can report an outage without consuming a wait-list claim', async () => {
  const w = world();
  w.ports.send = async () => 'offline';
  await w.look();
  expect(w.memory()).toEqual({});
  expect(w.sent).toEqual([]);
});

it('r1-5 leaves unled history and journal untouched if masking discovers the outage', async () => {
  const w = world();
  w.set({ ...snapshot(), fleet: [a, b] });
  w.ports.held = async () => 'held';
  let down = false;
  Object.assign(w.ports, { offlineNow: async () => down });
  w.ports.mask = async text => {
    down = true;
    return text;
  };
  await w.look();
  expect(w.memory()).toEqual({});
  expect(w.unled).toEqual([]);
});

it('r1-5 an outage give-back write failure does not become a failed look journal', async () => {
  const w = world();
  let down = false;
  Object.assign(w.ports, { offlineNow: async () => down });
  w.ports.send = async () => {
    down = true;
    w.ports.memory.write = async () => {
      throw Error('disk refused rollback');
    };
    return 'offline';
  };
  await expect(w.look()).resolves.toBeUndefined();
  expect(w.sent).toEqual([]);
});

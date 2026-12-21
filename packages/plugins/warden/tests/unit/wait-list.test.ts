import { describe, expect, it } from 'bun:test';
import { waitLive, waitLoops, waitNotices, type FerretWait } from '../../daemon/lib/wait-list.ts';
import { WardenWaitList, type WaitListPorts, type WaitListSnapshot } from '../../daemon/lib/wait-list-service.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';

const NOW = 3_600_000;
const ferret = (id: string, parent?: string): WardenSessionView => ({
  config: { id, mode: 'auto', ...(parent === undefined ? {} : { parent }) },
  state: { status: 'running', turnState: 'your-turn' },
  hasLiveMonitor: true,
});
const a = ferret('a', 'top');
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
  it('never falls back to the owner when a lead is absent, interactive or has no live monitor', () => {
    for (const fleet of [
      [a, ferret('b')],
      [a, b],
      [a, b, { ...top, config: { ...top.config, mode: 'interactive' as const } }],
      [a, b, { ...top, hasLiveMonitor: false }],
    ])
      expect(
        waitNotices([edge()], fleet, NOW)
          .filter(notice => notice.to !== undefined)
          .map(notice => notice.step),
      ).toEqual(['nudge']);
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
      return true;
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
    expect(w.sent.map(send => [send.to, send.id])).toEqual([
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
    expect(w.sent.map(send => send.id)).toEqual([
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
    expect(w.sent.map(send => send.id)).toEqual([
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
      return false;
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
      if (fail && Object.values(value).some(entry => entry.includes('done:nudge'))) throw new Error('crash');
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
    expect(w.sent[0]!.id).toEndWith('-cycle');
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

describe('waits on one ferret are one message per step (people case 3, #peer)', () => {
  const lane = ['p1', 'p2', 'p3', 'p4'].map(id => ferret(id, 'top'));
  const waits = lane.map(
    ({ config }, index): FerretWait => ({
      key: `w${index}`,
      from: config.id,
      to: 'b',
      card: `F${index}`,
      on: 'F9',
      since: 0,
    }),
  );
  const fleet = [...lane, b, top];

  it('batches four waits on one peer into ONE message to it, ONE to its lead', () => {
    const notices = waitNotices(waits, fleet, 45 * 60_000);
    expect(notices.map(notice => [notice.step, notice.to])).toEqual([
      ['nudge', 'b'],
      ['lead', 'top'],
    ]);
    for (const notice of notices) {
      expect(notice.key).toBe(JSON.stringify(['group', 'b']));
      for (const { config } of lane) expect(notice.message).toContain(`${config.id} on &F`);
      expect(notice.message).toContain('4 waits on b');
    }
  });
  it('batches per target: two peers are two messages, one each', () => {
    const other = ferret('c', 'top');
    const split = [waits[0]!, waits[1]!, { ...waits[2]!, to: 'c' }];
    const notices = waitNotices(split, [...fleet, other], 15 * 60_000);
    expect(notices.map(notice => [notice.step, notice.to])).toEqual([
      ['nudge', 'b'],
      ['nudge', 'c'],
    ]);
    expect(notices[0]!.message).toContain('2 waits on b');
    expect(notices[1]!.message).toContain('1 wait on c');
  });
  it('names only the waits that are due, and nothing before fifteen minutes', () => {
    const young = [waits[0]!, { ...waits[1]!, since: 10 * 60_000 }];
    expect(waitNotices(young, fleet, 14 * 60_000 + 59_999)).toEqual([]);
    const notices = waitNotices(young, fleet, 15 * 60_000);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.message).toContain('1 wait on b');
    expect(notices[0]!.message).not.toContain('p2');
  });
  it('tells the top lead once after one hour, and only when a lead stands above the nearest one', () => {
    const chain = [...lane, ferret('b', 'mid'), ferret('mid', 'top'), top];
    expect(waitNotices(waits, chain, 3_599_999).map(notice => [notice.step, notice.to])).toEqual([
      ['nudge', 'b'],
      ['lead', 'mid'],
    ]);
    const hour = waitNotices(waits, chain, 3_600_000);
    expect(hour.map(notice => [notice.step, notice.to])).toEqual([
      ['nudge', 'b'],
      ['lead', 'mid'],
      ['top', 'top'],
    ]);
    expect(hour[2]!.message).toContain('top lead above b');
    // One level of lead: the lead was already told at 45 minutes, so nobody is told twice.
    expect(waitNotices(waits, fleet, 3_600_000).map(notice => notice.step)).toEqual(['nudge', 'lead']);
    // No lead above a lone lead, no live lead, an interactive top: nothing is said, and nobody is invented.
    for (const stale of [
      [...lane, ferret('b', 'mid'), ferret('mid')],
      [
        ...lane,
        ferret('b', 'mid'),
        { ...ferret('mid', 'top'), hasLiveMonitor: false },
        { ...top, hasLiveMonitor: false },
      ],
      [
        ...lane,
        ferret('b', 'mid'),
        ferret('mid', 'top'),
        { ...top, config: { ...top.config, mode: 'interactive' as const } },
      ],
    ])
      expect(waitNotices(waits, stale, 3_600_000).filter(notice => notice.step === 'top')).toEqual([]);
  });
});

describe('the batch is one durable episode', () => {
  const lane = ['p1', 'p2', 'p3', 'p4'].map(id => ferret(id, 'top'));
  const waits = lane.map(
    ({ config }, index): FerretWait => ({
      key: `w${index}`,
      from: config.id,
      to: 'b',
      card: `F${index}`,
      on: 'F9',
      since: 0,
    }),
  );
  const batchWorld = () => {
    const w = world();
    w.set({ waits, fleet: [...lane, b, top] });
    return w;
  };

  it('sends four waits on one peer as one nudge and one lead notice, once across sweeps', async () => {
    const w = batchWorld();
    await w.look();
    await w.look();
    expect(w.sent.map(send => [send.to, send.id])).toEqual([
      ['b', 'warden-wait-token-1-nudge'],
      ['top', 'warden-wait-token-1-lead'],
    ]);
    expect(w.sent[0]!.message).toContain('4 waits on b');
  });
  it('keeps the episode while any wait on the peer is open and starts a new one when all have closed', async () => {
    const w = batchWorld();
    await w.look();
    w.set({ waits: waits.slice(0, 1), fleet: [...lane, b, top] });
    await w.look();
    expect(Object.keys(w.memory())).toEqual([JSON.stringify(['group', 'b'])]);
    expect(w.sent).toHaveLength(2);
    w.set({ waits: [], fleet: [...lane, b, top] });
    await w.look();
    expect(w.memory()).toEqual({});
    w.set({ waits, fleet: [...lane, b, top] });
    await w.look();
    expect(w.sent.map(send => send.id)).toEqual([
      'warden-wait-token-1-nudge',
      'warden-wait-token-1-lead',
      'warden-wait-token-2-nudge',
      'warden-wait-token-2-lead',
    ]);
  });
  it('does not announce a wait that joins after the batch went out, alone', async () => {
    const w = batchWorld();
    await w.look();
    const late = { ...waits[0]!, key: 'late', from: 'p5', card: 'F5' };
    w.set({ waits: [...waits, late], fleet: [...lane, ferret('p5', 'top'), b, top] });
    await w.look();
    expect(w.sent).toHaveLength(2);
  });
  it('tells the top lead exactly once, in one message, however many sweeps pass', async () => {
    const w = batchWorld();
    w.ports.nowMs = () => 3_600_000;
    w.set({ waits, fleet: [...lane, ferret('b', 'mid'), ferret('mid', 'top'), top] });
    await w.look();
    await w.look();
    expect(w.sent.map(send => [send.to, send.id.replace(/token-\d+/u, 'token')])).toEqual([
      ['b', 'warden-wait-token-nudge'],
      ['mid', 'warden-wait-token-lead'],
      ['top', 'warden-wait-token-top'],
    ]);
  });
  it('stays quiet while the peer is held by a person', async () => {
    const w = batchWorld();
    w.ports.held = async id => (id === 'b' ? 'a person holds it' : undefined);
    await w.look();
    expect(w.sent.map(send => send.to)).toEqual(['top']);
  });
});

import { describe, expect, test } from 'bun:test';
import type { MachineHold, MachineStrain } from '@ferretry/kernel/contract';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import type { ListedNoticesStore, MachineAgendaPort, MachineRaise } from '../../daemon/lib/machine-notices.ts';
import {
  MACHINE_PRESSURE_END_AFTER_MS,
  MACHINE_PRESSURE_INDEX,
  MACHINE_PRESSURE_START_AFTER_MS,
  MachinePressureNotice,
} from '../../daemon/lib/machine-pressure-notice.ts';
import { wardenAsks } from '../support/asks.ts';

const healthy: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };
const held: MachineHold = { shedOptional: true, holdStarts: true, reason: 'disk' };
const fullDisk: MachineStrain = { disk: 0.03 };
const MIN = 60_000;
const GIB = 1024 ** 3;

function memoryStore(): ListedNoticesStore & { readonly members: Map<string, readonly string[]> } {
  const members = new Map<string, readonly string[]>();
  return {
    members,
    read: async ref => new Set(members.get(ref) ?? []),
    write: async (ref, next) => void members.set(ref, next),
    forget: async ref => void members.delete(ref),
  };
}

function rig(options: { armed?: () => boolean } = {}) {
  const raised: { ref: string; request: MachineRaise; members: readonly string[] | undefined }[] = [];
  const resolved: string[] = [];
  const store = memoryStore();
  const notices: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request, members) => void raised.push({ ref, request, members }),
    resolve: async ref => void resolved.push(ref),
  };
  let now = 1_000_000;
  const boot = () =>
    new MachinePressureNotice({
      notices,
      index: store,
      armed: async () => options.armed?.() ?? true,
      nowMs: () => now,
    });
  return {
    raised,
    resolved,
    store,
    boot,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('a notice only for pressure that lasts', () => {
  test('a spike that is gone at the next look raises nothing, and a later one starts its own hold time', async () => {
    const world = rig();
    const notice = world.boot();
    await notice.sync(held, fullDisk);
    world.advance(MIN);
    await notice.sync(healthy, {});
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(held, fullDisk);
    expect(world.raised).toHaveLength(0);
    expect(world.store.members.size).toBe(0);
  });

  test('pressure still there past the hold time raises ONE notice, and every later look is the same item', async () => {
    const world = rig();
    const notice = world.boot();
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS - 1);
    await notice.sync(held, fullDisk);
    expect(world.raised).toHaveLength(0);
    world.advance(1);
    await notice.sync(held, fullDisk);
    expect(world.raised).toHaveLength(1);
    for (let look = 0; look < 5; look++) {
      world.advance(30_000);
      await notice.sync(held, fullDisk);
    }
    expect(world.raised).toHaveLength(1);
    const [first] = world.raised;
    expect(first?.request.notice).toBe(true);
    expect(first?.request.ping).toBeUndefined();
    expect(first?.ref).toStartWith('warden:pressure:');
    expect(first?.members).toEqual([String(first?.ref).slice('warden:pressure:'.length)]);
  });

  test('a missing reading neither starts the hold time nor ends an episode', async () => {
    const world = rig();
    const notice = world.boot();
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync({ shedOptional: true, holdStarts: false, reason: 'unknown' }, {});
    await notice.sync(held, fullDisk);
    expect(world.raised).toHaveLength(0);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(held, fullDisk);
    expect(world.raised).toHaveLength(1);
    world.advance(MACHINE_PRESSURE_END_AFTER_MS);
    await notice.sync({ shedOptional: true, holdStarts: false, reason: 'unknown' }, {});
    world.advance(MACHINE_PRESSURE_END_AFTER_MS);
    await notice.sync({ shedOptional: true, holdStarts: false, reason: 'unknown' }, {});
    expect(world.resolved).toHaveLength(0);
    await notice.sync(undefined, undefined);
    expect(world.resolved).toHaveLength(0);
  });
});

describe('the words come from the guard and follow the pressure', () => {
  async function lasting(hold: MachineHold, strain: MachineStrain) {
    const world = rig();
    const notice = world.boot();
    await notice.sync(hold, strain);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(hold, strain);
    return { world, notice, request: world.raised[0]?.request as MachineRaise };
  }

  test('a full disk says how full, what Ferretry did, and what the person can do', async () => {
    const { request } = await lasting(held, { disk: 0.03 });
    expect(request.title).toBe('The disk is nearly full');
    expect(request.subject).toContain('97% full');
    expect(request.subject).toContain('3% free');
    expect(request.why).toContain('holding new automatic ferret starts');
    expect(request.why.length).toBeLessThanOrEqual(160);
    expect(request.context).toContain('you start yourself still goes through');
    expect(request.context).toContain('paused its extra checks');
    expect(request.context).toContain('already running');
    expect(request.howToResolve).toContain('Free disk space');
    expect(request.howToResolve).toContain('closes by itself');
  });

  test('a big disk says what is free and what new ferrets wait for, and is said anew when two GB have gone', async () => {
    const on = (free: number): MachineHold => ({ ...held, disk: { freeBytes: free * GIB, wantBytes: 24 * GIB } });
    const { world, notice, request } = await lasting(on(19), { disk: 0.01 });
    expect(request.subject).toBe('Disk: 99% full (1% free). 19.0 GB are free, new automatic ferrets wait for 24.0 GB.');
    await notice.sync(on(17.5), { disk: 0.009 });
    expect(world.raised).toHaveLength(1);
    await notice.sync(on(16.9), { disk: 0.009 });
    expect(world.raised.at(-1)?.request.subject).toContain('16.9 GB are free');
  });

  test('what Ferretry did is read from the hold, never assumed', async () => {
    const { request } = await lasting({ shedOptional: false, holdStarts: false, reason: 'healthy' }, { disk: 0.03 });
    expect(request.why).not.toContain('holding new automatic ferret starts');
    expect(request.why).toContain('New automatic starts are still allowed');
  });

  test('disk and memory together are one item that names both', async () => {
    const { world, request } = await lasting(
      { shedOptional: true, holdStarts: true, reason: 'memory' },
      { disk: 0.04, memory: 0.02 },
    );
    expect(world.raised).toHaveLength(1);
    expect(request.title).toBe('The machine is under strain');
    expect(request.subject).toContain('Disk');
    expect(request.subject).toContain('Memory');
    expect(request.howToResolve).toContain('Free disk space');
    expect(request.howToResolve).toContain('stop ferrets');
  });

  test("Ferretry's own memory is named in GiB", async () => {
    const { request } = await lasting(
      { shedOptional: true, holdStarts: true, reason: 'daemon-memory' },
      { daemonMemoryBytes: 5.2 * 1024 ** 3 },
    );
    expect(request.title).toBe('Ferretry is using a lot of memory');
    expect(request.subject).toContain('5.2 GiB');
  });

  test('worse is the SAME item with new words; a small wobble writes nothing', async () => {
    const { world, notice } = await lasting(held, { disk: 0.04 });
    world.advance(30_000);
    await notice.sync(held, { disk: 0.035 });
    expect(world.raised).toHaveLength(1);
    world.advance(30_000);
    await notice.sync(held, { disk: 0.01 });
    expect(world.raised).toHaveLength(2);
    expect(world.raised[1]?.ref).toBe(world.raised[0]?.ref as string);
    expect(world.raised[1]?.request.subject).toContain('99% full');
    world.advance(30_000);
    await notice.sync({ shedOptional: true, holdStarts: true, reason: 'memory' }, { disk: 0.01, memory: 0.04 });
    expect(world.raised).toHaveLength(3);
    expect(world.raised[2]?.ref).toBe(world.raised[0]?.ref as string);
  });
});

describe("the words follow memory and Ferretry's own size too", () => {
  test('a memory reading that moves, and a daemon size that grows, re-word the same item', async () => {
    const mem: MachineHold = { shedOptional: true, holdStarts: true, reason: 'memory' };
    const world = rig();
    const notice = world.boot();
    await notice.sync(mem, { memory: 0.04, daemonMemoryBytes: 4.2 * 1024 ** 3 });
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(mem, { memory: 0.04, daemonMemoryBytes: 4.2 * 1024 ** 3 });
    expect(world.raised).toHaveLength(1);
    await notice.sync(mem, { memory: 0.035, daemonMemoryBytes: 4.4 * 1024 ** 3 });
    expect(world.raised).toHaveLength(1);
    await notice.sync(mem, { memory: 0.01, daemonMemoryBytes: 4.4 * 1024 ** 3 });
    expect(world.raised).toHaveLength(2);
    await notice.sync(mem, { memory: 0.01, daemonMemoryBytes: 5 * 1024 ** 3 });
    expect(world.raised).toHaveLength(3);
    expect(world.raised[2]?.request.subject).toContain('5.0 GiB');
    await notice.sync(mem, { memory: 0.01 });
    expect(world.raised).toHaveLength(4);
    await notice.sync(mem, { daemonMemoryBytes: 5 * 1024 ** 3 });
    expect(world.raised).toHaveLength(5);
  });
});

describe('the title names exactly the pressures that are set', () => {
  const memory: MachineHold = { shedOptional: true, holdStarts: true, reason: 'memory' };
  const GIB5 = 5 * 1024 ** 3;
  async function titleOf(strain: MachineStrain): Promise<string | undefined> {
    const world = rig();
    const notice = world.boot();
    await notice.sync(memory, strain);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(memory, strain);
    return world.raised[0]?.request.title;
  }

  test("memory and Ferretry's own size do not claim the disk is short (the disk is fine)", async () => {
    expect(await titleOf({ memory: 0.02, daemonMemoryBytes: GIB5 })).toBe('The machine is under strain');
  });

  test("disk with Ferretry's own size, and all three", async () => {
    expect(await titleOf({ disk: 0.03, daemonMemoryBytes: GIB5 })).toBe('The machine is under strain');
    expect(await titleOf({ disk: 0.03, memory: 0.02, daemonMemoryBytes: GIB5 })).toBe('The machine is under strain');
  });

  test('a percentage and its free share always add up to a hundred', async () => {
    for (const free of [0.035, 0.045, 0.025, 0.015, 0.005]) {
      const world = rig();
      const notice = world.boot();
      await notice.sync(held, { disk: free });
      world.advance(MACHINE_PRESSURE_START_AFTER_MS);
      await notice.sync(held, { disk: free });
      const match = /(\d+)% full \((\d+)% free\)/.exec(world.raised[0]?.request.subject ?? '');
      expect(Number(match?.[1]) + Number(match?.[2])).toBe(100);
    }
  });
});

describe('a disk that cannot be read is no opinion', () => {
  const unread: MachineStrain = { diskUnread: true };

  async function withDiskItem() {
    const world = rig();
    const notice = world.boot();
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(held, fullDisk);
    return { world, notice };
  }

  test('it never ends an episode that named the disk, and the disk coming back is the same item', async () => {
    const { world, notice } = await withDiskItem();
    for (let look = 0; look < 12; look++) {
      world.advance(30_000);
      await notice.sync(healthy, unread);
    }
    expect(world.resolved).toEqual([]);
    world.advance(30_000);
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(held, fullDisk);
    expect(world.raised).toHaveLength(1);
  });

  test('it does not restart the hold time of disk pressure that is still pending', async () => {
    const world = rig();
    const notice = world.boot();
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS - 60_000);
    await notice.sync(healthy, unread);
    world.advance(60_000);
    await notice.sync(held, fullDisk);
    expect(world.raised).toHaveLength(1);
  });

  test('it is kept across a restart, so a restarted Warden cannot close the episode on it either', async () => {
    const { world } = await withDiskItem();
    const restarted = world.boot();
    for (let look = 0; look < 12; look++) {
      world.advance(30_000);
      await restarted.sync(healthy, unread);
    }
    expect(world.resolved).toEqual([]);
  });

  test('memory pressure with an unread disk keeps the disk line the item already says', async () => {
    const { world, notice } = await withDiskItem();
    world.advance(30_000);
    await notice.sync({ shedOptional: true, holdStarts: true, reason: 'memory' }, { memory: 0.03, diskUnread: true });
    const last = world.raised.at(-1)?.request;
    expect(last?.subject).toContain('Disk: 97% full');
    expect(last?.title).toBe('The machine is under strain');
  });

  test('an episode that never named the disk ends normally on a host that cannot read it', async () => {
    const world = rig();
    const notice = world.boot();
    const memory: MachineHold = { shedOptional: true, holdStarts: true, reason: 'memory' };
    await notice.sync(memory, { memory: 0.02, diskUnread: true });
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(memory, { memory: 0.02, diskUnread: true });
    await notice.sync(healthy, unread);
    world.advance(MACHINE_PRESSURE_END_AFTER_MS);
    await notice.sync(healthy, unread);
    expect(world.resolved).toHaveLength(1);
  });

  test('a disk that joins an episode already running is remembered with it', async () => {
    const world = rig();
    const notice = world.boot();
    const memory: MachineHold = { shedOptional: true, holdStarts: true, reason: 'memory' };
    await notice.sync(memory, { memory: 0.02 });
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(memory, { memory: 0.02 });
    world.advance(30_000);
    await notice.sync(memory, { memory: 0.02, disk: 0.03 });
    const restarted = world.boot();
    for (let look = 0; look < 12; look++) {
      world.advance(30_000);
      await restarted.sync(healthy, unread);
    }
    expect(world.resolved).toEqual([]);
  });
});

describe('the end of the pressure', () => {
  test('closes the item only after the pressure has stayed gone, and forgets the episode', async () => {
    const world = rig();
    const notice = world.boot();
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(held, fullDisk);
    const ref = world.raised[0]?.ref as string;
    world.advance(30_000);
    await notice.sync(healthy, {});
    world.advance(MACHINE_PRESSURE_END_AFTER_MS - 1);
    await notice.sync(healthy, {});
    expect(world.resolved).toHaveLength(0);
    world.advance(1);
    await notice.sync(healthy, {});
    expect(world.resolved).toEqual([ref]);
    expect(world.store.members.has(MACHINE_PRESSURE_INDEX)).toBe(false);
  });

  test('a dip shorter than the clear time is the same episode, not a second item', async () => {
    const world = rig();
    const notice = world.boot();
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(held, fullDisk);
    world.advance(30_000);
    await notice.sync(healthy, {});
    world.advance(30_000);
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_END_AFTER_MS);
    await notice.sync(held, fullDisk);
    expect(world.raised).toHaveLength(1);
    expect(world.resolved).toHaveLength(0);
  });

  test('a new episode after the end is a new key', async () => {
    const world = rig();
    const notice = world.boot();
    const episode = async () => {
      await notice.sync(held, fullDisk);
      world.advance(MACHINE_PRESSURE_START_AFTER_MS);
      await notice.sync(held, fullDisk);
      await notice.sync(healthy, {});
      world.advance(MACHINE_PRESSURE_END_AFTER_MS);
      await notice.sync(healthy, {});
      world.advance(MIN);
    };
    await episode();
    await episode();
    expect(world.raised).toHaveLength(2);
    expect(world.raised[0]?.ref).not.toBe(world.raised[1]?.ref);
    expect(world.resolved).toEqual([world.raised[0]?.ref as string, world.raised[1]?.ref as string]);
  });
});

describe('Warden armed is the last thing checked before raising', () => {
  test('a Warden that is off raises nothing, then raises once when it is armed', async () => {
    let armed = false;
    const world = rig({ armed: () => armed });
    const notice = world.boot();
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(held, fullDisk);
    expect(world.raised).toHaveLength(0);
    armed = true;
    world.advance(30_000);
    await notice.sync(held, fullDisk);
    expect(world.raised).toHaveLength(1);
  });

  test('it is read after every other wait, in the step right before the raise', async () => {
    const order: string[] = [];
    const store = memoryStore();
    const read = store.read;
    store.read = async ref => {
      order.push('read');
      return await read(ref);
    };
    const notice = new MachinePressureNotice({
      notices: { raiseOrUpdate: async () => void order.push('raise'), resolve: async () => undefined },
      index: store,
      armed: async () => {
        order.push('armed');
        return true;
      },
      nowMs: () => now,
    });
    let now = 0;
    await notice.sync(held, fullDisk);
    now = MACHINE_PRESSURE_START_AFTER_MS;
    await notice.sync(held, fullDisk);
    expect(order.slice(-2)).toEqual(['armed', 'raise']);
  });
});

describe('a refused write is retried, never counted as delivered', () => {
  test('a refused raise is tried again on the next look and lands once', async () => {
    let fail = true;
    const raised: string[] = [];
    const store = memoryStore();
    let now = 0;
    const notice = new MachinePressureNotice({
      notices: {
        raiseOrUpdate: async ref => {
          if (fail) throw new Error('board full');
          raised.push(ref);
        },
        resolve: async () => undefined,
      },
      index: store,
      armed: async () => true,
      nowMs: () => now,
    });
    await notice.sync(held, fullDisk);
    now += MACHINE_PRESSURE_START_AFTER_MS;
    await expect(notice.sync(held, fullDisk)).rejects.toThrow('board full');
    fail = false;
    now += 30_000;
    await notice.sync(held, fullDisk);
    now += 30_000;
    await notice.sync(held, fullDisk);
    expect(raised).toHaveLength(1);
  });

  test('a refused close is retried and the episode is kept until it lands', async () => {
    let fail = false;
    const resolved: string[] = [];
    const store = memoryStore();
    let now = 0;
    const notice = new MachinePressureNotice({
      notices: {
        raiseOrUpdate: async () => undefined,
        resolve: async ref => {
          if (fail) throw new Error('store unavailable');
          resolved.push(ref);
        },
      },
      index: store,
      armed: async () => true,
      nowMs: () => now,
    });
    await notice.sync(held, fullDisk);
    now += MACHINE_PRESSURE_START_AFTER_MS;
    await notice.sync(held, fullDisk);
    now += 30_000;
    await notice.sync(healthy, {});
    now += MACHINE_PRESSURE_END_AFTER_MS;
    fail = true;
    await expect(notice.sync(healthy, {})).rejects.toThrow('store unavailable');
    expect(store.members.has(MACHINE_PRESSURE_INDEX)).toBe(true);
    fail = false;
    await notice.sync(healthy, {});
    expect(resolved).toHaveLength(1);
    expect(store.members.has(MACHINE_PRESSURE_INDEX)).toBe(false);
  });

  test('overlapping looks (the tick and the sweep) are one at a time', async () => {
    const world = rig();
    const notice = world.boot();
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await Promise.all([notice.sync(held, fullDisk), notice.sync(held, fullDisk), notice.sync(held, fullDisk)]);
    expect(world.raised).toHaveLength(1);
  });
});

describe('over the real Asks', () => {
  function realWorld() {
    const { asks, store } = wardenAsks();
    const members = new Map<string, readonly string[]>();
    const index: ListedNoticesStore = {
      read: async ref => new Set(members.get(ref) ?? []),
      write: async (ref, next) => void members.set(ref, next),
      forget: async ref => void members.delete(ref),
    };
    let now = 5_000_000;
    // A restart is a new object over the same persisted files and the same Asks.
    const boot = () =>
      new MachinePressureNotice({
        notices: new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices(index),
        index,
        armed: async () => true,
        nowMs: () => now,
      });
    const open = () => findAll(asks, { in: 'machine', state: ['open'] });
    return {
      store,
      boot,
      open,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  test('spike = none; lasting = one; worse = the same item re-worded; ends = closed', async () => {
    const world = realWorld();
    const notice = world.boot();
    await notice.sync(held, { disk: 0.04 });
    world.advance(MIN);
    await notice.sync(healthy, {});
    expect(await world.open()).toHaveLength(0);
    await notice.sync(held, { disk: 0.04 });
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(held, { disk: 0.04 });
    const [one] = await world.open();
    expect(one?.title).toBe('The disk is nearly full');
    world.advance(30_000);
    await notice.sync(held, { disk: 0.01 });
    const after = await world.open();
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(one?.id as never);
    world.advance(30_000);
    await notice.sync(healthy, {});
    world.advance(MACHINE_PRESSURE_END_AFTER_MS);
    await notice.sync(healthy, {});
    expect(await world.open()).toHaveLength(0);
  });

  test('a restart in the middle of the episode is still one item, and so is a restart that finds it over', async () => {
    const world = realWorld();
    const first = world.boot();
    await first.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await first.sync(held, fullDisk);
    const [one] = await world.open();
    const second = world.boot();
    await second.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await second.sync(held, { disk: 0.01 });
    const open = await world.open();
    expect(open).toHaveLength(1);
    expect(open[0]?.id).toBe(one?.id as never);
    const third = world.boot();
    await third.sync(healthy, {});
    world.advance(MACHINE_PRESSURE_END_AFTER_MS);
    await third.sync(healthy, {});
    expect(await world.open()).toHaveLength(0);
  });

  test('an item the owner closed is not raised again for the same episode', async () => {
    const world = realWorld();
    const notice = world.boot();
    await notice.sync(held, fullDisk);
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(held, fullDisk);
    const [one] = await world.open();
    await world.store
      .view('agenda')
      .close(one?.id as never, { reason: 'dismissed' }, { requestId: 'owner', by: 'host' });
    world.advance(30_000);
    await world.boot().sync(held, { disk: 0.01 });
    expect(await world.open()).toHaveLength(0);
  });
});

describe('who waits for the room', () => {
  test('one notice for an hour says how many wait and who uses the most, changes in place, and goes away by itself', async () => {
    const world = rig();
    const notice = world.boot();
    const lowMemory: MachineHold = { ...held, reason: 'memory' };
    const most = { name: 'Nova', bytes: 6.2 * GIB };
    for (let minute = 0; minute <= 60; minute += 1) {
      await notice.sync(lowMemory, { memory: 0.04 }, { waiting: minute < 30 ? 3 : 1, most });
      world.advance(MIN);
    }
    expect(new Set(world.raised.map(({ ref }) => ref)).size).toBe(1);
    expect(world.raised.map(({ request }) => request.why)).toEqual([
      'Ferretry is holding new automatic ferret starts: 3 wait. Free some room to get them going.',
      'Ferretry is holding new automatic ferret starts: 1 waits. Free some room to get them going.',
    ]);
    expect(world.raised[0]?.request.subject).toContain('Nova uses the most: 6.2 GiB.');
    await notice.sync(healthy, {}, { waiting: 0 });
    world.advance(MACHINE_PRESSURE_END_AFTER_MS);
    await notice.sync(healthy, {}, { waiting: 0 });
    expect(world.resolved).toHaveLength(1);
  });

  test('with nobody waiting, and with nothing read, it says nothing of either', async () => {
    const world = rig();
    const notice = world.boot();
    await notice.sync(held, fullDisk, { waiting: 0 });
    world.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await notice.sync(held, fullDisk);
    expect(world.raised[0]?.request.why).toBe(
      'Ferretry is holding new automatic ferret starts. Free some room to get them going.',
    );
    expect(world.raised[0]?.request.subject).not.toContain('uses the most');
  });
});

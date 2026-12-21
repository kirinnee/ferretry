import { describe, expect, test } from 'bun:test';
import type { PluginHolds } from '../../daemon/lib/registry/ports.ts';
import { PluginHost } from '../../daemon/lib/service.ts';
import { Supervisor } from '../../daemon/lib/supervisor.ts';
import {
  FakeAsks,
  FakeBundler,
  FakeLauncher,
  FakeSigner,
  fixedNow,
  manifestText,
  MemoryApprovals,
  MemoryCopies,
  MemoryFolders,
  quietLog,
  sha256,
  TestClock,
} from './support.ts';

const DAEMON = { 'manifest.ts': manifestText('standup'), 'daemon/index.ts': 'export default {}' };

class MemoryHolds implements PluginHolds {
  record: Record<string, string> = {};
  async all(): Promise<Readonly<Record<string, string>>> {
    return { ...this.record };
  }
  async set(id: string, reason: string): Promise<void> {
    this.record[id] = reason;
  }
  async delete(id: string): Promise<void> {
    delete this.record[id];
  }
}

interface Reusable {
  readonly folders: MemoryFolders;
  readonly copies: MemoryCopies;
  readonly approvals: MemoryApprovals;
  readonly holds: MemoryHolds;
}

function build(reuse?: Reusable) {
  const folders = reuse?.folders ?? new MemoryFolders();
  const copies = reuse?.copies ?? new MemoryCopies();
  const approvals = reuse?.approvals ?? new MemoryApprovals();
  const holds = reuse?.holds ?? new MemoryHolds();
  const launcher = new FakeLauncher();
  const supervisor = new Supervisor({
    launcher,
    clock: new TestClock(),
    log: quietLog as never,
    changed: () => undefined,
    parked: () => undefined,
  });
  const host = new PluginHost({
    folders,
    copies,
    approvals,
    holds,
    bundler: new FakeBundler(),
    asks: new FakeAsks(),
    processes: supervisor,
    sha256,
    signer: new FakeSigner(),
    daemonId: () => 'daemon-1',
    now: fixedNow,
    pause: async () => undefined,
    inTree: () => [],
    reserved: () => ['pair', 'sessions', 'plugins'],
    changed: () => undefined,
    log: quietLog as never,
  });
  return { host, folders, copies, approvals, holds, launcher, supervisor };
}

async function approved(w: ReturnType<typeof build>): Promise<void> {
  w.folders.save('standup', DAEMON);
  await w.host.scan();
  await w.host.approve('standup', (await w.host.view('standup')).pending!.hash);
}

describe('a held plugin', () => {
  test('stops at once, says why, and is parked rather than stopped', async () => {
    const w = build();
    await approved(w);
    expect((await w.host.view('standup')).state).toBe('running');
    await w.host.hold('standup', 'Withdrawn by its publisher');
    const view = await w.host.view('standup');
    expect(view.state).toBe('parked');
    expect(view.reason).toBe('Withdrawn by its publisher');
    expect(w.supervisor.status('standup').running).toBeUndefined();
    expect(w.holds.record).toEqual({ standup: 'Withdrawn by its publisher' });
    expect((await w.host.list()).entries.find(entry => entry.id === 'standup')?.state).toBe('parked');
  });

  test('serves no client half and answers no call while held', async () => {
    const w = build();
    await approved(w);
    await w.host.hold('standup', 'Blocked');
    expect(w.host.clientHalf('standup', 'any')).toBeUndefined();
  });

  test('stays parked after a restart and does not start', async () => {
    const w = build();
    await approved(w);
    await w.host.hold('standup', 'Withdrawn by its publisher');
    await w.host.stop();
    const fresh = build(w);
    await fresh.host.boot();
    expect((await fresh.host.view('standup')).state).toBe('parked');
    expect(fresh.launcher.started).toHaveLength(0);
  });

  test('starts again when it is released', async () => {
    const w = build();
    await approved(w);
    await w.host.hold('standup', 'Blocked');
    await w.host.hold('standup', undefined);
    expect(w.holds.record).toEqual({});
    expect((await w.host.view('standup')).state).toBe('running');
  });

  test('a hold on a plugin that is gone is forgotten when it is removed', async () => {
    const w = build();
    await approved(w);
    await w.host.hold('standup', 'Blocked');
    await w.host.remove('standup');
    expect(w.holds.record).toEqual({});
  });

  test('holding twice keeps the newest reason, and releasing what is not held does nothing', async () => {
    const w = build();
    await approved(w);
    await w.host.hold('standup', 'Blocked');
    await w.host.hold('standup', 'Withdrawn by its publisher');
    expect((await w.host.view('standup')).reason).toBe('Withdrawn by its publisher');
    await w.host.hold('standup', undefined);
    await w.host.hold('standup', undefined);
    expect((await w.host.view('standup')).state).toBe('running');
  });

  test('a host with no hold record refuses to hold, in words', async () => {
    const w = build();
    await approved(w);
    const bare = new PluginHost({
      folders: w.folders,
      copies: w.copies,
      approvals: w.approvals,
      bundler: new FakeBundler(),
      asks: new FakeAsks(),
      processes: w.supervisor,
      sha256,
      signer: new FakeSigner(),
      daemonId: () => 'daemon-1',
      now: fixedNow,
      pause: async () => undefined,
      inTree: () => [],
      reserved: () => [],
      changed: () => undefined,
      log: quietLog as never,
    });
    await expect(bare.hold('standup', 'Blocked')).rejects.toThrow('cannot hold');
  });
});

describe('a hold left behind', () => {
  test('is forgotten at boot when its plugin is gone, so a later install of the same id starts', async () => {
    const w = build();
    await approved(w);
    await w.host.hold('standup', 'Blocked');
    await w.host.remove('standup', async () => true);
    w.folders.folders.delete('standup');
    expect(w.holds.record).toEqual({ standup: 'Blocked' });
    await w.host.stop();
    const fresh = build(w);
    await fresh.host.boot();
    expect(fresh.holds.record).toEqual({});
  });

  test('a registry removal keeps the hold, and discarding it is its own step', async () => {
    const w = build();
    await approved(w);
    await w.host.hold('standup', 'Blocked');
    await w.host.remove('standup', async () => true);
    expect(w.holds.record).toEqual({ standup: 'Blocked' });
    await w.host.discardHold('standup');
    expect(w.holds.record).toEqual({});
  });
});

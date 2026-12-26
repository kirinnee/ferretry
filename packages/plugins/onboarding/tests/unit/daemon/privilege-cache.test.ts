import { describe, expect, test } from 'bun:test';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import type { HostProbe } from '../../../daemon/lib/host-tools.ts';
import { PRIVILEGE_KEPT, privilegeCache } from '../../../daemon/lib/privilege-cache.ts';
import { type InstallChild, ToolsInstaller } from '../../../daemon/lib/tools-install.ts';
import { type Privilege, readTools } from '../../../daemon/lib/tools-read.ts';

/** Every ask is a line in the computer's security log (and, for an account not in sudoers, a mail to root). */
function counted(answer: Privilege = 'free') {
  let at = 1_700_000_000_000;
  let busy = false;
  const box = { asks: 0 };
  const cache = privilegeCache({
    ask: async () => {
      box.asks += 1;
      return answer;
    },
    now: (): Instant => instantFromEpochMs(at),
    busy: () => busy,
  });
  return {
    box,
    cache,
    advance: (ms: number) => {
      at += ms;
    },
    setBusy: (on: boolean) => {
      busy = on;
    },
  };
}

describe('the kept answer about sudo', () => {
  test('ten reads before any job are ONE ask', async () => {
    const { cache, box } = counted();
    for (let i = 0; i < 10; i += 1) expect(await cache.get()).toBe('free');
    expect(box.asks).toBe(1);
  });

  test('60 reads while a job runs are ZERO asks (the answer kept before, or "unknown" when none was kept)', async () => {
    const kept = counted();
    await kept.cache.get();
    kept.setBusy(true);
    for (let i = 0; i < 60; i += 1) expect(await kept.cache.get()).toBe('free');
    expect(kept.box.asks).toBe(1);
    const none = counted();
    none.setBusy(true);
    for (let i = 0; i < 60; i += 1) expect(await none.cache.get()).toBe('unknown');
    expect(none.box.asks).toBe(0);
  });

  test('the answer is kept ten minutes, then asked anew; a press always asks anew', async () => {
    const { cache, box, advance } = counted();
    await cache.get();
    advance(PRIVILEGE_KEPT - 1);
    await cache.get();
    expect(box.asks).toBe(1);
    advance(2);
    await cache.get();
    expect(box.asks).toBe(2);
    await cache.fresh();
    expect(box.asks).toBe(3);
  });

  test('two reads at once share one ask', async () => {
    const { cache, box } = counted();
    await Promise.all([cache.get(), cache.get(), cache.fresh()]);
    expect(box.asks).toBe(1);
  });

  test('an ask that throws answers unknown and is not kept', async () => {
    let calls = 0;
    const cache = privilegeCache({
      ask: async () => {
        calls += 1;
        throw new Error('no sudo');
      },
      now: () => instantFromEpochMs(0),
      busy: () => false,
    });
    expect(await cache.get()).toBe('unknown');
    expect(await cache.get()).toBe('unknown');
    expect(calls).toBe(2);
  });
});

describe('the installer with the kept answer', () => {
  /** A child whose output stays open until the test lets it end. */
  function slowChild() {
    let finish: () => void = () => undefined;
    const open = new Promise<void>(resolve => {
      finish = resolve;
    });
    const child: InstallChild = {
      stdout: new ReadableStream({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode('@@begin\n@@start tmux\n'));
          await open;
          controller.close();
        },
      }),
      stderr: new ReadableStream({ start: controller => controller.close() }),
      exited: open.then(() => 0),
    };
    return { child, finish: () => finish() };
  }

  test('a press asks once; while the job runs 60 reads (the page, and the installer after each marker) ask nothing', async () => {
    const programs: Record<string, string> = { 'apt-get': '/usr/bin/apt-get' };
    const probe: HostProbe = {
      platform: 'linux',
      which: async name => programs[name],
      cloudflared: async () => 'absent',
      isDirectory: async () => false,
      home: () => '/home/sam',
      commandLineTools: async () => 'installed',
    };
    const { cache, box } = counted();
    const slow = slowChild();
    const installer: ToolsInstaller = new ToolsInstaller({
      now: () => instantFromEpochMs(0),
      start: () => slow.child,
      read: async () => await readTools({ probe, privilege: cache.get, fonts: async () => 'present' }),
      privilege: cache.fresh,
      audit: async () => undefined,
    });
    // the same wiring as the daemon: nothing is asked while the installer's job runs
    const busyCache = privilegeCache({
      ask: async () => {
        box.asks += 1;
        return 'free';
      },
      now: () => instantFromEpochMs(0),
      busy: () => installer.current()?.state === 'running',
    });
    const reads = async () => await readTools({ probe, privilege: busyCache.get, fonts: async () => 'present' });
    for (let i = 0; i < 10; i += 1) await reads();
    expect(box.asks).toBe(1);
    const before = box.asks;
    const started = await installer.start(['tmux'], { kind: 'host' });
    expect(started.state).toBe('running');
    const afterPress = box.asks;
    expect(afterPress).toBeLessThanOrEqual(before + 2);
    for (let i = 0; i < 60; i += 1) await reads();
    expect(box.asks).toBe(afterPress);
    programs.tmux = '/usr/bin/tmux';
    slow.finish();
    for (let i = 0; i < 200 && installer.current()?.state !== 'finished'; i += 1)
      await new Promise(resolve => setTimeout(resolve, 5));
    expect(installer.current()?.tools[0]?.state).toBe('here');
  });

  test('a press for a tool that is already there answers "here" with no child and no install (Try again after a hand-run)', async () => {
    const programs: Record<string, string> = { 'apt-get': '/usr/bin/apt-get', tmux: '/usr/bin/tmux' };
    const probe: HostProbe = {
      platform: 'linux',
      which: async name => programs[name],
      cloudflared: async () => 'absent',
      isDirectory: async () => false,
      home: () => '/home/sam',
      commandLineTools: async () => 'installed',
    };
    let started = 0;
    const installer = new ToolsInstaller({
      now: () => instantFromEpochMs(0),
      start: () => {
        started += 1;
        return slowChild().child;
      },
      read: async () => await readTools({ probe, privilege: async () => 'free', fonts: async () => 'present' }),
      privilege: async () => 'free',
      audit: async () => undefined,
    });
    const job = await installer.start(['tmux'], { kind: 'host' });
    expect(job.state).toBe('finished');
    expect(job.tools).toEqual([{ id: 'tmux', state: 'here' }]);
    expect(started).toBe(0);
  });

  test('a running job and a second browser: both presses and both reads see the same job, one child', async () => {
    const programs: Record<string, string> = { 'apt-get': '/usr/bin/apt-get' };
    const probe: HostProbe = {
      platform: 'linux',
      which: async name => programs[name],
      cloudflared: async () => 'absent',
      isDirectory: async () => false,
      home: () => '/home/sam',
      commandLineTools: async () => 'installed',
    };
    let children = 0;
    const slow = slowChild();
    const installer = new ToolsInstaller({
      now: () => instantFromEpochMs(0),
      start: () => {
        children += 1;
        return slow.child;
      },
      read: async () => await readTools({ probe, privilege: async () => 'free', fonts: async () => 'present' }),
      privilege: async () => 'free',
      audit: async () => undefined,
    });
    const [first, second] = await Promise.all([
      installer.start(['tmux'], { kind: 'device', deviceId: 'a' }),
      installer.start(['tmux'], { kind: 'device', deviceId: 'b' }),
    ]);
    expect(second.id).toBe(first.id);
    expect(installer.current()?.id).toBe(first.id);
    expect((await installer.start(['git'], { kind: 'device', deviceId: 'b' })).id).toBe(first.id);
    expect(children).toBe(1);
    programs.tmux = '/usr/bin/tmux';
    slow.finish();
  });
});

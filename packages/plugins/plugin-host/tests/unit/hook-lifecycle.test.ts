import { describe, expect, test } from 'bun:test';
import { readDaemonHooks } from '../../daemon/lib/daemon-hooks.ts';
import { LiveDaemonHooks } from '../../daemon/lib/live-hooks.ts';
import { Supervisor } from '../../daemon/lib/supervisor.ts';
import { FakeLauncher, quietLog, TestClock } from './support.ts';

const hooks = readDaemonHooks('standup', {
  actions: { agentTools: [{ name: 'standup_read', summary: 'Read' }] },
  jobs: [{ id: 'poll', everyMs: 1000 }],
});
const spec = (hash: string) => ({
  id: 'standup',
  version: '1.0.0',
  hash,
  entry: `/approved/${hash}.js`,
  cwd: `/approved/${hash}` as never,
  load: async () => new Uint8Array(),
  hooks,
  approved: async () => true,
});
const settle = async () => {
  for (let n = 0; n < 12; n += 1) await Promise.resolve();
};

describe('approved hook lifecycle follows the process supervisor', () => {
  test('replacement jobs wait until the previous child has finished draining', async () => {
    const clock = new TestClock();
    const live = new LiveDaemonHooks(clock, quietLog);
    const launcher = new FakeLauncher();
    launcher.plan.push(channel => {
      channel.autoStop = false;
    });
    const subject = new Supervisor({
      clock,
      hooks: live,
      launcher,
      log: quietLog,
      changed: () => {},
      parked: () => {},
    });
    await subject.activate(spec('a'));
    clock.tick(1000);
    await settle();
    const previous = launcher.started[0]!.channel;
    expect(previous.sent.filter(message => message.t === 'req')).toHaveLength(1);

    const switching = subject.activate(spec('b'));
    await settle();
    expect(subject.status('standup').running?.hash).toBe('b');
    const next = launcher.started[1]!.channel;
    clock.tick(1000);
    await settle();
    expect(next.sent.filter(message => message.t === 'req')).toHaveLength(0);

    previous.answerNext(200, 'null');
    previous.end('stopped');
    await switching;
    await settle();
    clock.tick(1000);
    await settle();
    expect(next.sent.filter(message => message.t === 'req')).toHaveLength(1);
    next.answerNext(200, 'null');
    await subject.stopAll();
  });

  test('rechecks approval on each call and refuses a replaced version after the check completes', async () => {
    const clock = new TestClock();
    const live = new LiveDaemonHooks(clock, quietLog);
    const launcher = new FakeLauncher();
    let allowed = true;
    let checks = 0;
    let release: ((allowed: boolean) => void) | undefined;
    const subject = new Supervisor({
      clock,
      hooks: live,
      launcher,
      log: quietLog,
      changed: () => {},
      parked: () => {},
    });
    await subject.activate({
      ...spec('a'),
      approved: async () => {
        checks += 1;
        return allowed;
      },
    });
    const call = { kind: 'tool', name: 'standup_read', input: {} } as const;
    const first = live.tool('standup', call);
    await settle();
    launcher.started[0]!.channel.answerNext(200, JSON.stringify({ text: 'approved' }));
    expect(await first).toEqual({ text: 'approved' });
    allowed = false;
    await expect(live.tool('standup', call)).rejects.toThrow('approved running version');
    expect(checks).toBe(2);
    clock.tick(1000);
    await settle();
    expect(checks).toBe(3);
    expect(launcher.started[0]!.channel.sent.filter(message => message.t === 'req')).toHaveLength(1);
    await subject.activate({
      ...spec('b'),
      approved: () =>
        new Promise(resolve => {
          release = resolve;
        }),
    });
    const stale = live.tool('standup', call);
    await subject.activate(spec('c'));
    release!(true);
    await expect(stale).rejects.toThrow('approved running version');
    await subject.activate({ ...spec('d'), approved: undefined });
    await expect(live.tool('standup', call)).rejects.toThrow('approved running version');
    await subject.stopAll();
  });
  test('keeps old hooks on a failed candidate, switches on readiness, removes on crash and stop', async () => {
    const clock = new TestClock();
    const live = new LiveDaemonHooks(clock, quietLog);
    const launcher = new FakeLauncher();
    const subject = new Supervisor({
      clock,
      hooks: live,
      launcher,
      log: quietLog,
      changed: () => {},
      parked: () => {},
    });
    expect(live.declarations()).toEqual([]);
    await subject.activate(spec('a'));
    expect(live.declarations()).toHaveLength(1);
    launcher.failWith = 'fake failed candidate';
    await subject.activate(spec('b'));
    expect(subject.status('standup').running?.hash).toBe('a');
    const answer = live.tool('standup', { kind: 'tool', name: 'standup_read', input: {} });
    await settle();
    launcher.started[0]!.channel.answerNext(200, JSON.stringify({ text: 'old version' }));
    expect(await answer).toEqual({ text: 'old version' });
    launcher.failWith = undefined;
    await subject.activate({ ...spec('b'), hooks: { commands: [], tools: [], jobs: [] } });
    expect(live.declarations()[0]?.hooks.tools).toHaveLength(0);
    launcher.started.at(-1)!.channel.end('crashed');
    await settle();
    expect(live.declarations()).toHaveLength(0);
    clock.tick(1000);
    await settle();
    expect(live.declarations()).toHaveLength(1);
    await subject.stopAll();
    expect(live.declarations()).toEqual([]);
    expect(clock.pending).toBe(0);
  });

  test('a candidate with a conflicting tool name leaves the previous plugin untouched', async () => {
    const clock = new TestClock();
    const live = new LiveDaemonHooks(clock, quietLog);
    const launcher = new FakeLauncher();
    const subject = new Supervisor({
      clock,
      hooks: live,
      launcher,
      log: quietLog,
      changed: () => {},
      parked: () => {},
    });
    await subject.activate(spec('a'));
    await subject.activate({ ...spec('other'), id: 'other' });
    expect(subject.status('other').running).toBeUndefined();
    expect(subject.status('other').error).toContain('already running');
    expect(live.declarations().map(entry => entry.id)).toEqual(['standup']);
    await subject.stopAll();
  });
});

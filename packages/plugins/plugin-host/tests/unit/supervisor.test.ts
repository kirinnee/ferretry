import { describe, expect, test } from 'bun:test';
import { NotRunningError, Supervisor } from '../../daemon/lib/supervisor.ts';
import { FakeLauncher, quietLog, TestClock } from './support.ts';

const spec = (hash: string, version = '1.0.0') => ({
  id: 'standup',
  version,
  hash,
  entry: `/approved/standup/${hash}.daemon.js`,
  cwd: `/approved/standup/${hash}` as never,
  load: async () => new Uint8Array(),
});
const request = { method: 'GET', path: '/v1/standup/x', query: '', headers: {} } as const;

function build() {
  const launcher = new FakeLauncher();
  const clock = new TestClock();
  const parked: string[] = [];
  let changes = 0;
  const supervisor = new Supervisor({
    launcher,
    clock,
    log: quietLog as never,
    changed: () => {
      changes += 1;
    },
    parked: (id, reason) => parked.push(`${id}: ${reason}`),
  });
  return { supervisor, launcher, clock, parked, changes: () => changes };
}

const settle = async (): Promise<void> => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

describe('the supervisor', () => {
  test('starts a version, reports it, and answers requests through it', async () => {
    const { supervisor, launcher, changes } = build();
    await supervisor.activate(spec('a'));
    expect(supervisor.status('standup')).toEqual({ running: { version: '1.0.0', hash: 'a' }, crashes: 0 });
    const asked = supervisor.request('standup', request);
    await settle();
    launcher.started[0]!.channel.answerNext(200, 'ok');
    expect((await asked).body).toBe('ok');
    expect(changes()).toBeGreaterThan(0);
    expect(supervisor.logs('standup')).toEqual([]);
    expect(supervisor.logs('none')).toEqual([]);
  });

  test('a request for a plugin that is not running fails with a name for it', async () => {
    await expect(build().supervisor.request('standup', request)).rejects.toBeInstanceOf(NotRunningError);
  });

  test('requests bind the admitted hash and recheck the child after durable approval returns', async () => {
    const { supervisor, launcher } = build();
    let release!: (allowed: boolean) => void;
    await supervisor.activate({
      ...spec('a'),
      approved: () =>
        new Promise(resolve => {
          release = resolve;
        }),
    });
    await expect(supervisor.request('standup', request, 'wrong')).rejects.toThrow('changed while the request');
    const denied = supervisor.request('standup', request, 'a');
    release(false);
    await expect(denied).rejects.toThrow('no longer approved');
    const stale = supervisor.request('standup', request, 'a');
    await supervisor.activate(spec('b'));
    release(true);
    await expect(stale).rejects.toThrow('changed while approval');
    expect(launcher.started.every(start => start.channel.sent.every(m => m.t !== 'req'))).toBe(true);
    await supervisor.stopAll();
  });

  test('activating the version already running starts nothing', async () => {
    const { supervisor, launcher } = build();
    await supervisor.activate(spec('a'));
    await supervisor.activate(spec('a'));
    expect(launcher.started).toHaveLength(1);
  });

  test('a new version starts beside the old one and the old one is stopped only after', async () => {
    const { supervisor, launcher } = build();
    await supervisor.activate(spec('a'));
    await supervisor.activate(spec('b', '1.1.0'));
    expect(launcher.started).toHaveLength(2);
    expect(supervisor.status('standup').running?.hash).toBe('b');
    expect(launcher.started[0]!.channel.sent.at(-1)).toEqual({ t: 'stop' });
    expect(launcher.started[1]!.channel.sent.some(message => message.t === 'stop')).toBe(false);
    expect(supervisor.status('standup').crashes).toBe(0);
  });

  test('a new version that fails to start leaves the old one running, with the error on the row and no crash counted', async () => {
    const { supervisor, launcher } = build();
    await supervisor.activate(spec('a'));
    launcher.failWith = 'no such file';
    await supervisor.activate(spec('b', '1.1.0'));
    launcher.failWith = undefined;
    const status = supervisor.status('standup');
    expect(status.running?.hash).toBe('a');
    expect(status.error).toContain('version 1.1.0 did not start: no such file');
    expect(status.crashes).toBe(0);
    expect(launcher.started[0]!.channel.closedByHost).toBe(false);
  });

  test('a process that ends by itself is restarted after a delay', async () => {
    const { supervisor, launcher, clock } = build();
    await supervisor.activate(spec('a'));
    launcher.started[0]!.channel.end('exit 1');
    await settle();
    expect(supervisor.status('standup')).toMatchObject({ crashes: 1, error: 'the plugin ended: exit 1' });
    expect(supervisor.status('standup').running).toBeUndefined();
    clock.tick(1000);
    await settle();
    expect(launcher.started).toHaveLength(2);
    expect(supervisor.status('standup').running?.hash).toBe('a');
  });

  test('the third crash in ten minutes PARKS it, says why once, and does not restart it', async () => {
    const { supervisor, launcher, clock, parked } = build();
    await supervisor.activate(spec('a'));
    for (let crash = 0; crash < 3; crash += 1) {
      launcher.started.at(-1)!.channel.end(`exit ${String(crash)}`);
      await settle();
      clock.tick(1000);
      await settle();
    }
    const status = supervisor.status('standup');
    expect(status.parked).toContain('parked after 3 crashes in 10 minutes');
    expect(parked).toHaveLength(1);
    expect(launcher.started).toHaveLength(3);
    expect(clock.pending).toBe(0);
    await expect(supervisor.request('standup', request)).rejects.toBeInstanceOf(NotRunningError);
  });

  test('crashes older than the window are forgotten', async () => {
    const { supervisor, launcher, clock } = build();
    await supervisor.activate(spec('a'));
    for (let crash = 0; crash < 2; crash += 1) {
      launcher.started.at(-1)!.channel.end('x');
      await settle();
      clock.tick(1000);
      await settle();
    }
    clock.tick(11 * 60_000);
    launcher.started.at(-1)!.channel.end('x');
    await settle();
    expect(supervisor.status('standup').parked).toBeUndefined();
    expect(supervisor.status('standup').crashes).toBe(1);
  });

  test('a newer approval clears a parking', async () => {
    const { supervisor, launcher, clock } = build();
    await supervisor.activate(spec('a'));
    for (let crash = 0; crash < 3; crash += 1) {
      launcher.started.at(-1)!.channel.end('x');
      await settle();
      clock.tick(1000);
      await settle();
    }
    expect(supervisor.status('standup').parked).toBeDefined();
    await supervisor.activate(spec('b', '1.1.0'));
    expect(supervisor.status('standup').parked).toBeUndefined();
    expect(supervisor.status('standup').running?.hash).toBe('b');
  });

  test('a start that fails with nothing running counts as a crash and is retried', async () => {
    const { supervisor, launcher, clock } = build();
    launcher.failWith = 'boom';
    await supervisor.activate(spec('a'));
    expect(supervisor.status('standup').crashes).toBe(1);
    launcher.failWith = undefined;
    clock.tick(1000);
    await settle();
    expect(supervisor.status('standup').running?.hash).toBe('a');
  });

  test('a candidate ending in the same turn as ready is refused', async () => {
    const { supervisor, launcher } = build();
    launcher.plan.push(channel => {
      channel.autoReady = false;
    });
    const starting = supervisor.activate(spec('a'));
    await settle();
    launcher.started[0]!.channel.emit({ t: 'ready' });
    launcher.started[0]!.channel.end('ended beside ready');
    await starting;
    expect(supervisor.status('standup').error).toContain('ended as it became ready');
    expect(supervisor.status('standup').running).toBeUndefined();
    await supervisor.stopAll();
  });

  test('stop ends it, forgets it and cancels a restart that was waiting', async () => {
    const { supervisor, launcher, clock } = build();
    await supervisor.activate(spec('a'));
    launcher.started[0]!.channel.end('x');
    await settle();
    expect(clock.pending).toBe(1);
    await supervisor.stop('standup');
    expect(clock.pending).toBe(0);
    expect(supervisor.status('standup')).toEqual({ crashes: 0 });
    await supervisor.stop('never-was');
    await supervisor.activate(spec('a'));
    await supervisor.stopAll();
    expect(launcher.started.at(-1)!.channel.sent.at(-1)).toEqual({ t: 'stop' });
  });

  test('an old version that ends after a switch is not a crash', async () => {
    const { supervisor, launcher } = build();
    await supervisor.activate(spec('a'));
    await supervisor.activate(spec('b', '1.1.0'));
    launcher.started[0]!.channel.end('late');
    await settle();
    expect(supervisor.status('standup').crashes).toBe(0);
    expect(supervisor.status('standup').running?.hash).toBe('b');
  });

  test.each(['switch', 'stop'] as const)('a retry queued behind readiness cannot undo a %s', async action => {
    const { supervisor, launcher, clock } = build();
    await supervisor.activate(spec('a'));
    launcher.plan.push(channel => {
      channel.autoReady = false;
    });
    const switching = supervisor.activate(spec('b'));
    await settle();
    launcher.started[0]!.channel.end('old leader crashed during replacement');
    await settle();
    // The retry enters the queue while b is still waiting to become ready.
    clock.tick(1000);
    await settle();
    const stopping = action === 'stop' ? supervisor.stop('standup') : undefined;
    launcher.started[1]!.channel.emit({ t: 'ready' });
    await switching;
    await stopping;
    await settle();
    expect(launcher.started.map(start => start.spec.hash)).toEqual(['a', 'b']);
    expect(supervisor.status('standup').running?.hash).toBe(action === 'switch' ? 'b' : undefined);
    await supervisor.stopAll();
    expect(
      launcher.started
        .slice(1)
        .every(start => start.channel.closedByHost || start.channel.sent.some(m => m.t === 'stop')),
    ).toBe(true);
  });

  test.each(['approved', 'revoked'] as const)(
    'a failed swap recovers the proven launch through its %s gate after the old child dies',
    async approval => {
      const { supervisor, launcher, clock } = build();
      let loads = 0;
      let publishes = 0;
      let allowed = true;
      await supervisor.activate(
        {
          ...spec('a'),
          load: async () => {
            loads += 1;
            if (!allowed) throw new Error('proven approval was withdrawn');
            return new Uint8Array();
          },
        },
        () => {
          publishes += 1;
        },
      );
      launcher.plan.push(channel => {
        channel.autoReady = false;
      });
      const switching = supervisor.activate(spec('b', '2.0.0'));
      await settle();
      launcher.started[0]!.channel.end('proven process died during swap');
      await settle();
      allowed = approval === 'approved';
      launcher.started[1]!.channel.end('replacement failed readiness');
      await switching;
      clock.tick(1000);
      await settle();
      expect(loads).toBe(2);
      expect(launcher.started.map(start => start.spec.hash)).toEqual(allowed ? ['a', 'b', 'a'] : ['a', 'b']);
      expect(supervisor.status('standup').running?.hash).toBe(allowed ? 'a' : undefined);
      expect(publishes).toBe(allowed ? 2 : 1);
      await supervisor.stopAll();
    },
  );

  test('a stop forgets the proven fallback even when another activation already holds the slot', async () => {
    const { supervisor, launcher, clock } = build();
    await supervisor.activate(spec('a'));
    const stopping = supervisor.stop('standup');
    launcher.failWith = 'new start failed';
    const starting = supervisor.activate(spec('b'));
    await stopping;
    await starting;
    launcher.failWith = undefined;
    clock.tick(1000);
    await settle();
    expect(launcher.started.map(start => start.spec.hash)).toEqual(['a', 'b']);
    await supervisor.stopAll();
  });

  test('a stop invalidates a retry already queued behind the previous child draining', async () => {
    const { supervisor, launcher, clock } = build();
    launcher.plan.push(channel => {
      channel.autoStop = false;
    });
    await supervisor.activate(spec('a'));
    const switching = supervisor.activate(spec('b'));
    await settle();
    launcher.started[1]!.channel.end('new child crashed while the old one drains');
    await settle();
    clock.tick(1000);
    await settle();
    const stopping = supervisor.stop('standup');
    launcher.started[0]!.channel.end('old child finished');
    await switching;
    await stopping;
    await settle();
    expect(launcher.started.map(start => start.spec.hash)).toEqual(['a', 'b']);
    expect(supervisor.status('standup')).toEqual({ crashes: 0 });
  });

  test('an activation queued after a stop uses the slot without reviving any older retry', async () => {
    const { supervisor, launcher } = build();
    await supervisor.activate(spec('a'));
    const stopping = supervisor.stop('standup');
    const starting = supervisor.activate(spec('b'));
    await stopping;
    await starting;
    expect(supervisor.status('standup').running?.hash).toBe('b');
    expect(launcher.started.map(start => start.spec.hash)).toEqual(['a', 'b']);
    await supervisor.stopAll();
  });

  test('cancelling a launch while its durable gate awaits never starts the superseded executable', async () => {
    const { supervisor, launcher } = build();
    let release!: (bytes: Uint8Array) => void;
    const starting = supervisor.activate({
      ...spec('a'),
      load: () =>
        new Promise(resolve => {
          release = resolve;
        }),
    });
    await settle();
    const stopping = supervisor.stop('standup');
    release(new Uint8Array());
    await starting;
    await stopping;
    expect(launcher.started).toHaveLength(0);
    expect(supervisor.status('standup')).toEqual({ crashes: 0 });
  });
});

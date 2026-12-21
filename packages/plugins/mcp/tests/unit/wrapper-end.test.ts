import { describe, expect, test } from 'bun:test';
import {
  WRAPPER_END_WAIT_MS,
  WrapperLane,
  type WrapperLauncher,
  type WrapperTokens,
} from '../../daemon/lib/wrapper/lane.ts';
import { McpWrappers } from '../../daemon/lib/wrapper/directory.ts';
import { credentialDigest } from '../../daemon/lib/wrapper/digest.ts';
import { HostOrSpawnLauncher, MCP_LINK_END_WAIT_MS } from '../../daemon/lib/tail/link-wrapper.ts';
import { linkRig, refusedBy } from '../support/tail-link-rig.ts';
import { FakeClock, FakeLauncher, type FakeWrapperProcess, settle } from '../support/wrapper-fakes.ts';

/** Invented values only. */
const TOKEN = 'invented-token-0123456789';
const credentialOf = (n: number): string => String(n).padStart(43, 'k');

type Held = Awaited<ReturnType<WrapperTokens['current']>>;

/** A lane whose store the test controls: what it holds, and whether reading it waits to be released. */
function laneOver(launcher: WrapperLauncher, clock: FakeClock) {
  let held: Held = { token: TOKEN };
  const reads: Array<(answer: Held) => void> = [];
  let hang = false;
  let issued = 0;
  const lane = new WrapperLane({
    upstream: 'https://mcp.example.test/mcp',
    address: () => ({ host: '127.0.0.1', port: 0 }),
    launcher,
    clock,
    credential: () => {
      issued += 1;
      return credentialOf(issued);
    },
    tokens: {
      renew: async () => undefined,
      current: () => (hang ? new Promise<Held>(resolve => reads.push(resolve)) : Promise.resolve(held)),
    },
  });
  return {
    lane,
    signOutInStore: () => {
      held = { unavailable: 'sign in again' };
    },
    hang: (on: boolean) => {
      hang = on;
    },
    /** Answers a read that was waiting with what the store held when it was ASKED (the token), as a slow store would. */
    release: () => {
      for (const answer of reads.splice(0)) answer({ token: TOKEN });
    },
  };
}

const tokensSentTo = (process: FakeWrapperProcess) => process.ofType('token').map(command => command.token);
const unavailableSentTo = (process: FakeWrapperProcess) => process.ofType('unavailable').length;

describe('a sign-out ENDS the wrapper, over the daemon’s own launcher', () => {
  test('is not told but ended, waited for, and replaced by a wrapper on the same port that holds no token', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const t = laneOver(launcher, clock);
    const url = await t.lane.endpoint('f1');
    const [old] = launcher.processes;
    expect(tokensSentTo(old as FakeWrapperProcess)).toEqual([TOKEN]);
    t.signOutInStore();
    expect(await t.lane.signedOut()).toBe(true);
    await settle();
    const [, fresh] = launcher.processes;
    expect(old?.killed).toBe(1);
    expect(launcher.processes).toHaveLength(2);
    expect(fresh?.ofType('configure')[0]?.port).toBe(41_000);
    expect(tokensSentTo(fresh as FakeWrapperProcess)).toEqual([]);
    expect(unavailableSentTo(fresh as FakeWrapperProcess)).toBe(1);
    // A launch that comes after the sign-out is a new launch: its own address, on the same wrapper and port.
    expect(await t.lane.endpoint('f1')).toBe(`http://127.0.0.1:41000/w/${credentialOf(2)}`);
    expect(url).toBe(`http://127.0.0.1:41000/w/${credentialOf(1)}`);
    // The end was on purpose: it is no crash, so the lane is not near its limit and is not parked.
    expect(t.lane.status()).toEqual({ state: 'running' });
  });

  test('a token being fetched while the sign-out happens is never handed to anyone', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const t = laneOver(launcher, clock);
    await t.lane.endpoint('f1');
    const [old] = launcher.processes as [FakeWrapperProcess];
    // A renew is in flight: the store is being read for the old wrapper.
    t.hang(true);
    old.emit({ type: 'renew', reason: 'ahead' });
    await settle();
    t.signOutInStore();
    t.hang(false);
    const signedOut = t.lane.signedOut();
    await settle();
    // The slow read now answers with the token it read BEFORE the sign-out.
    t.release();
    expect(await signedOut).toBe(true);
    await settle();
    expect(tokensSentTo(old)).toEqual([TOKEN]);
    expect(old.ofType('token')).toHaveLength(1);
    for (const process of launcher.processes.slice(1)) expect(tokensSentTo(process)).toEqual([]);
  });

  test('a late answer for a wrapper that was ending when it was asked is dropped, not sent to the next one', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const t = laneOver(launcher, clock);
    await t.lane.endpoint('f1');
    t.hang(true);
    const changed = t.lane.changed();
    await settle();
    t.signOutInStore();
    t.hang(false);
    expect(await t.lane.signedOut()).toBe(true);
    t.release();
    await changed;
    await settle();
    expect(launcher.processes.flatMap(tokensSentTo).filter(token => token === TOKEN)).toHaveLength(1);
    expect(tokensSentTo(launcher.processes[1] as FakeWrapperProcess)).toEqual([]);
  });

  test('an old wrapper that does not exit at once holds the replacement back, then says it was not confirmed, and goes on', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const t = laneOver(launcher, clock);
    await t.lane.endpoint('f1');
    const [old] = launcher.processes as [FakeWrapperProcess];
    old.holdKill = true;
    t.signOutInStore();
    const result = t.lane.signedOut();
    await settle();
    expect(launcher.processes).toHaveLength(1);
    await clock.advance(WRAPPER_END_WAIT_MS);
    expect(await result).toBe(false);
    // Nothing started beside the old one; it is killed again until it is gone.
    expect(launcher.processes).toHaveLength(1);
    await clock.advance(3_000);
    expect(old.killed).toBeGreaterThan(2);
    old.crash(null);
    await settle();
    await clock.advance(1_000);
    expect(launcher.processes).toHaveLength(2);
    expect(tokensSentTo(launcher.processes[1] as FakeWrapperProcess)).toEqual([]);
    expect(t.lane.status()).toEqual({ state: 'running' });
  });

  test('a lane with no wrapper running, a wrapper that crashes meanwhile, and a daemon that stops are all settled', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const idle = laneOver(launcher, clock);
    expect(await idle.lane.signedOut()).toBe(true);
    expect(launcher.processes).toHaveLength(0);
    const t = laneOver(launcher, clock);
    await t.lane.endpoint('f1');
    const [old] = launcher.processes as [FakeWrapperProcess];
    old.holdKill = true;
    const result = t.lane.signedOut();
    await settle();
    t.lane.stop();
    old.crash(null);
    expect(await result).toBe(true);
    await settle();
    expect(launcher.processes).toHaveLength(1);
  });
});

describe('a ferret that starts while the old wrapper is being ended', () => {
  test('waits for the end: still one process, then exactly one new one, both ferrets get an address, no crash is counted', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const t = laneOver(launcher, clock);
    const first = await t.lane.endpoint('f1');
    const [old] = launcher.processes as [FakeWrapperProcess];
    old.holdKill = true;
    t.signOutInStore();
    const signedOut = t.lane.signedOut();
    await settle();
    const second = t.lane.endpoint('f2');
    await clock.advance(1_000);
    await settle();
    expect(launcher.processes).toHaveLength(1);
    old.crash(null);
    expect(await signedOut).toBe(true);
    const url = await second;
    expect(launcher.processes).toHaveLength(2);
    expect(url).toBe(`http://127.0.0.1:41000/w/${credentialOf(2)}`);
    expect(first).toBe(`http://127.0.0.1:41000/w/${credentialOf(1)}`);
    expect(t.lane.status()).toEqual({ state: 'running' });
    // Both ferrets are granted on the one new wrapper, which holds no token.
    expect(new Set((launcher.processes[1] as FakeWrapperProcess).ofType('grant').map(grant => grant.digest))).toEqual(
      new Set([credentialDigest(credentialOf(2))]),
    );
    expect(tokensSentTo(launcher.processes[1] as FakeWrapperProcess)).toEqual([]);
    await clock.advance(10_000);
    expect(launcher.processes).toHaveLength(2);
  });
});

describe('a second sign-out while the first still waits', () => {
  test('is not confirmed while the old wrapper is still being ended, and is once it is gone', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const t = laneOver(launcher, clock);
    await t.lane.endpoint('f1');
    const [old] = launcher.processes as [FakeWrapperProcess];
    old.holdKill = true;
    t.signOutInStore();
    const first = t.lane.signedOut();
    await settle();
    expect(await t.lane.signedOut()).toBe(false);
    old.crash(null);
    expect(await first).toBe(true);
    await settle();
    expect(launcher.processes).toHaveLength(2);
    // With nothing pending, a sign-out is confirmed as usual.
    expect(await t.lane.signedOut()).toBe(true);
  });
});

describe('the same over the Tail host, and when the host is gone', () => {
  const hostEnds = (t: ReturnType<typeof linkRig>) => t.calls.filter(call => call.method === 'mcp.wrapper.kill');
  const wrapperOf = (t: ReturnType<typeof linkRig>) =>
    (t.calls.find(call => call.method === 'mcp.wrapper.start') as { body: { wrapper: string } }).body.wrapper;

  function hostLane() {
    const t = linkRig();
    const fallback = new FakeLauncher();
    const lane = laneOver(new HostOrSpawnLauncher(t.launcher, fallback), t.clock);
    return { t, fallback, ...lane, lane: lane.lane };
  }

  test('sign-out with a full pipe: the token waiting to be written is never written, and the host’s word that it is gone is awaited', async () => {
    const t = linkRig();
    const slow = (): Promise<never> => new Promise(() => undefined);
    // Every send to the host waits forever: the wrapper's pipe is full the whole time.
    t.byMethod.set('mcp.wrapper.send', () => slow() as never);
    const lane = laneOver(t.launcher, t.clock);
    void lane.lane.endpoint('f1');
    await t.settle();
    const wrapper = wrapperOf(t);
    t.emit('mcp.wrapper.event', { wrapper, event: { type: 'ready', port: 4321 } });
    await t.settle();
    lane.signOutInStore();
    let done: boolean | undefined;
    void lane.lane.signedOut().then(result => (done = result));
    await t.settle();
    expect(hostEnds(t)).toHaveLength(1);
    expect(done).toBeUndefined();
    t.emit('mcp.wrapper.exit', { wrapper, code: null });
    await t.settle();
    expect(done).toBe(true);
    // The token that was waiting behind the stuck write was dropped with the wrapper: nothing after the end carries it.
    const sends = t.calls.filter(call => call.method === 'mcp.wrapper.send');
    const afterKill = t.calls.slice(t.calls.findIndex(call => call.method === 'mcp.wrapper.kill'));
    expect(
      afterKill.filter(call => call.method === 'mcp.wrapper.send' && JSON.stringify(call.body).includes(TOKEN)),
    ).toEqual([]);
    expect(sends.length).toBeGreaterThan(0);
  });

  test('the host going away settles the end, and the replacement starts on the fallback with no token', async () => {
    const t = hostLane();
    void t.lane.endpoint('f1');
    await t.t.settle();
    const wrapper = wrapperOf(t.t);
    t.t.emit('mcp.wrapper.event', { wrapper, event: { type: 'ready', port: 4321 } });
    await t.t.settle();
    t.signOutInStore();
    let done: boolean | undefined;
    void t.lane.signedOut().then(result => (done = result));
    await t.t.settle();
    expect(done).toBeUndefined();
    t.t.state('stopped');
    await t.t.settle();
    expect(done).toBe(true);
    await t.t.clock.advance(1_000);
    expect(t.fallback.processes).toHaveLength(1);
    expect(tokensSentTo(t.fallback.processes[0] as FakeWrapperProcess)).toEqual([]);
    expect(unavailableSentTo(t.fallback.processes[0] as FakeWrapperProcess)).toBe(1);
  });

  test('a host that never answers settles the end after the wait, saying so, and goes on being told to end it', async () => {
    const t = linkRig();
    const lane = laneOver(t.launcher, t.clock);
    void lane.lane.endpoint('f1');
    await t.settle();
    const wrapper = wrapperOf(t);
    t.emit('mcp.wrapper.event', { wrapper, event: { type: 'ready', port: 4321 } });
    await t.settle();
    lane.signOutInStore();
    let done: boolean | undefined;
    void lane.lane.signedOut().then(result => (done = result));
    await t.settle();
    expect(done).toBeUndefined();
    await t.clock.advance(MCP_LINK_END_WAIT_MS);
    expect(done).toBe(false);
    expect(t.said.some(line => line.includes('not confirmed'))).toBe(true);
  });
});

describe('"I do not know" is not a confirmed end, whichever timer runs out first', () => {
  test('an unconfirmed ordinary exit parks the lane until a separate real exit arrives', async () => {
    const clock = new FakeClock();
    const fallback = new FakeLauncher();
    let uncertain!: () => void;
    let gone!: () => void;
    let starts = 0;
    const launcher: WrapperLauncher = {
      start: onEvent => {
        starts += 1;
        if (starts > 1) return fallback.start(onEvent);
        return {
          send: command => {
            if (command.type === 'configure') queueMicrotask(() => onEvent({ type: 'ready', port: 4321 }));
          },
          kill: () => undefined,
          exited: new Promise(resolve => {
            uncertain = () => resolve('unconfirmed');
          }),
          confirmed: new Promise(resolve => {
            gone = () => resolve(null);
          }),
        };
      },
    };
    const t = laneOver(launcher, clock);
    await t.lane.endpoint('f1');
    uncertain();
    await settle();
    expect(t.lane.status().state).toBe('parked');
    expect(await t.lane.signedOut()).toBe(false);
    await t.lane.changed();
    await clock.advance(11 * 60_000);
    expect(t.lane.heal()).toBe(false);
    expect(starts).toBe(1);
    gone();
    await settle();
    expect(starts).toBe(2);
    t.lane.stop();
    await t.lane.changed();
    expect(starts).toBe(2);
  });
  const wrapperOf = (t: ReturnType<typeof linkRig>) =>
    (t.calls.find(call => call.method === 'mcp.wrapper.start') as { body: { wrapper: string } }).body.wrapper;
  const starts = (t: ReturnType<typeof linkRig>) => t.calls.filter(call => call.method === 'mcp.wrapper.start').length;

  async function running(t: ReturnType<typeof linkRig>) {
    const lane = laneOver(t.launcher, t.clock);
    void lane.lane.endpoint('f1');
    await t.settle();
    t.emit('mcp.wrapper.event', { wrapper: wrapperOf(t), event: { type: 'ready', port: 4321 } });
    await t.settle();
    return lane;
  }

  test('the sign-out’s wait runs out first: false, and replacement waits for confirmed exit', async () => {
    const t = linkRig();
    const lane = await running(t);
    lane.signOutInStore();
    let done: boolean | undefined;
    void lane.lane.signedOut().then(result => (done = result));
    await t.settle();
    const waiting = lane.lane.endpoint('f2');
    await t.clock.advance(WRAPPER_END_WAIT_MS);
    expect(done).toBe(false);
    expect(starts(t)).toBe(1);
    expect(lane.lane.status().state).toBe('parked');
    await lane.lane.changed();
    await t.clock.advance(11 * 60_000);
    expect(lane.lane.heal()).toBe(false);
    expect(starts(t)).toBe(1);
    t.emit('mcp.wrapper.exit', { wrapper: wrapperOf(t), code: null });
    await t.settle();
    const newStart = t.calls.filter(call => call.method === 'mcp.wrapper.start')[1];
    if (newStart === undefined) throw new Error('the replacement never started after confirmed exit');
    const newWrapper = (newStart.body as { wrapper: string }).wrapper;
    t.emit('mcp.wrapper.event', { wrapper: newWrapper, event: { type: 'ready', port: 4321 } });
    expect(await waiting).toBeDefined();
    expect(starts(t)).toBe(2);
  });

  test('the host’s wait runs out first (an end that began before the sign-out): false as well, never true with nothing confirmed', async () => {
    const t = linkRig();
    // Every command the host is sent is refused: the first one ends the wrapper (the end begins now, its wait is 5 s long).
    t.byMethod.set('mcp.wrapper.send', () => refusedBy('no'));
    const lane = await running(t);
    await t.clock.advance(2_000);
    lane.signOutInStore();
    let done: boolean | undefined;
    void lane.lane.signedOut().then(result => (done = result));
    await t.settle();
    expect(done).toBeUndefined();
    await t.clock.advance(3_000);
    expect(done).toBe(false);
    expect(starts(t)).toBe(1);
    t.state('stopped');
    await t.settle();
  });

  test('a real exit within the wait is the only thing that answers true', async () => {
    const t = linkRig();
    const lane = await running(t);
    lane.signOutInStore();
    let done: boolean | undefined;
    void lane.lane.signedOut().then(result => (done = result));
    await t.settle();
    t.emit('mcp.wrapper.exit', { wrapper: wrapperOf(t), code: 0 });
    await t.settle();
    expect(done).toBe(true);
  });
});

describe('the directory', () => {
  test('a URL change stays refused after an unconfirmed Tail exit; only real exit allows the next wrapper', async () => {
    const t = linkRig();
    const wrappers = new McpWrappers({
      launcher: t.launcher,
      clock: t.clock,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      credential: () => credentialOf(1),
      tokens: () => ({ renew: async () => undefined, current: async () => ({ token: TOKEN }) }),
    });
    const req = { server: 's', url: 'https://old.example.test/mcp', access: 'a', ferret: 'f1' };
    const first = wrappers.endpoint(req);
    await t.settle();
    const old = (t.calls.find(call => call.method === 'mcp.wrapper.start')!.body as { wrapper: string }).wrapper;
    t.emit('mcp.wrapper.event', { wrapper: old, event: { type: 'ready', port: 4321 } });
    await first;
    const changed = { ...req, url: 'https://next.example.test/mcp' };
    const replacing = wrappers.endpoint(changed);
    await t.settle();
    await t.clock.advance(5_000);
    expect(await replacing).toBeUndefined();
    expect(await wrappers.endpoint(changed)).toBeUndefined();
    await wrappers.signInChanged('s');
    wrappers.heal();
    expect(t.calls.filter(call => call.method === 'mcp.wrapper.start')).toHaveLength(1);
    t.emit('mcp.wrapper.exit', { wrapper: old, code: 0 });
    await t.settle();
    const fresh = wrappers.endpoint(changed);
    await t.settle();
    const started = t.calls.filter(call => call.method === 'mcp.wrapper.start');
    expect(started).toHaveLength(2);
    const next = (started[1]!.body as { wrapper: string }).wrapper;
    t.emit('mcp.wrapper.event', { wrapper: next, event: { type: 'ready', port: 4322 } });
    expect(await fresh).toContain(':4322/');
    wrappers.stopAll();
    t.launcher.close();
  });
  test('answers true for a server with no wrapper, and the lane’s answer for one with', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const wrappers = new McpWrappers({
      launcher,
      clock,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      credential: () => credentialOf(1),
      tokens: () => ({ renew: async () => undefined, current: async () => ({ token: TOKEN }) }),
    });
    expect(await wrappers.signedOut('nothing')).toBe(true);
    await wrappers.endpoint({ server: 's', url: 'https://mcp.example.test/mcp', access: 'a', ferret: 'f1' });
    const [old] = launcher.processes as [FakeWrapperProcess];
    old.holdKill = true;
    const result = wrappers.signedOut('s');
    await settle();
    await clock.advance(WRAPPER_END_WAIT_MS);
    expect(await result).toBe(false);
  });
});

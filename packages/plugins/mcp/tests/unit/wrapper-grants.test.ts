import { describe, expect, test } from 'bun:test';
import { MCP_WRAPPER_CRASH_LIMIT, type McpWrapperCommand } from '../../contract/index.ts';
import { credentialDigest, upstreamDigest } from '../../daemon/lib/wrapper/digest.ts';
import { McpWrappers } from '../../daemon/lib/wrapper/directory.ts';
import {
  WRAPPER_END_WAIT_MS,
  WRAPPER_RESTART_DELAY_MS,
  WrapperLane,
  type WrapperProcess,
} from '../../daemon/lib/wrapper/lane.ts';
import { WrapperProxy } from '../../daemon/lib/wrapper/proxy.ts';
import { FakeClock, FakeLauncher, type FakeWrapperProcess, settle } from '../support/wrapper-fakes.ts';

/** Fake values only, built at run time. */
const credentialOf = (n: number): string => String(n).padStart(43, 'k');
const UPSTREAM = 'https://mcp.example.test/mcp';
const WINDOW = MCP_WRAPPER_CRASH_LIMIT.windowMs;

function lanes(options: { port?: number } = {}) {
  const clock = new FakeClock();
  const launcher = new FakeLauncher();
  const behind: string[] = [];
  const address = { host: '127.0.0.1', port: options.port ?? 0 };
  let issued = 0;
  let changed = 0;
  const lane = new WrapperLane({
    upstream: UPSTREAM,
    address: () => address,
    launcher,
    clock,
    credential: () => credentialOf(++issued),
    tokens: { renew: async () => undefined, current: async () => ({ token: 'fake-token-a' }) },
    onChange: () => {
      changed += 1;
    },
    onBehind: reason => behind.push(reason),
  });
  return { lane, clock, launcher, behind, changes: () => changed };
}

/** A launcher whose wrappers are REAL proxies: a grant, a revoke and a token reach a proxy, and a test calls it as a ferret would. */
class ProxyLauncher extends FakeLauncher {
  readonly calls: string[] = [];
  readonly proxies: WrapperProxy[] = [];
  constructor(private readonly clock: FakeClock) {
    super();
  }
  override start(onEvent: Parameters<FakeLauncher['start']>[0]): WrapperProcess {
    const process = super.start(onEvent) as FakeWrapperProcess;
    const proxy = new WrapperProxy({
      upstream: UPSTREAM,
      clock: this.clock,
      ask: () => undefined,
      send: async request => {
        this.calls.push(request.headers.get('authorization') ?? '');
        return new Response('ok');
      },
    });
    this.proxies.push(proxy);
    const send = process.send.bind(process);
    process.send = (command: McpWrapperCommand) => {
      send(command);
      if (command.type === 'grant') proxy.grant(command.digest);
      else if (command.type === 'revoke') proxy.revoke(command.digest);
      else if (command.type === 'token') proxy.setToken(command.token);
    };
    return process;
  }
}

const call = (proxy: WrapperProxy, url: string): Promise<Response> =>
  proxy.handle(new Request(url, { method: 'POST', body: '{}' }));

describe('one launch, one credential', () => {
  test('a refused replacement keeps the running launch credential working', async () => {
    const clock = new FakeClock();
    const launcher = new ProxyLauncher(clock);
    let issued = 0;
    const lane = new WrapperLane({
      upstream: UPSTREAM,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      launcher,
      clock,
      credential: () => credentialOf(++issued),
      tokens: { renew: async () => undefined, current: async () => ({ token: 'fake-token-a' }) },
    });
    const before = (await lane.endpoint('f1'))!;
    await lane.endpoint('f1');
    expect((await call(launcher.proxies[0]!, before)).status).toBe(200);
  });
  test('the credential of the ferret’s previous launch is refused and the server is never contacted', async () => {
    const clock = new FakeClock();
    const launcher = new ProxyLauncher(clock);
    const wrappers = new McpWrappers({
      launcher,
      clock,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      credential: (() => {
        let n = 0;
        return () => credentialOf(++n);
      })(),
      tokens: () => ({ renew: async () => undefined, current: async () => ({ token: 'fake-token-a' }) }),
    });
    const request = { server: 'linear', url: UPSTREAM, access: 'MCP_LINEAR_ACCESS', ferret: 'f1' };
    const before = (await wrappers.endpoint({ ...request, attempt: 'first' })) as string;
    wrappers.commit('f1', 'first', credentialDigest('first-launch'));
    const after = (await wrappers.endpoint({ ...request, attempt: 'next' })) as string;
    const proxy = launcher.proxies[0] as WrapperProxy;
    expect(before).not.toBe(after);
    // A refused replacement leaves the old pane working until another launch really commits.
    expect((await call(proxy, before)).status).toBe(200);
    launcher.calls.length = 0;
    wrappers.commit('f1', 'next', credentialDigest('next-launch'));
    const refused = await call(proxy, before.replace(':41000', ':1'));
    expect(refused.status).toBe(401);
    expect(launcher.calls).toEqual([]);
    expect((await call(proxy, after)).status).toBe(200);
    expect(launcher.calls).toHaveLength(1);
  });

  test('the wrapper is handed digests only: no credential crosses to it', async () => {
    const { lane, launcher } = lanes();
    await lane.endpoint('f1');
    await lane.endpoint('f2');
    expect(JSON.stringify(launcher.processes[0]!.sent)).not.toMatch(/k{30}/u);
    expect(launcher.processes[0]!.ofType('grant').map(grant => grant.digest)).toEqual([
      credentialDigest(credentialOf(1)),
      credentialDigest(credentialOf(2)),
    ]);
  });

  test('a ferret that asks while the wrapper is parked is given nothing', async () => {
    const { lane, launcher } = lanes();
    launcher.failWith = new Error('no program');
    expect(await lane.endpoint('f1')).toBeUndefined();
    expect(await lane.endpoint('f1')).toBeUndefined();
    expect(lane.grantList()).toHaveLength(1);
  });
});

describe('the servers a launch was given', () => {
  test('a launch ends the ferret’s grants on every server it was not given', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const wrappers = new McpWrappers({
      launcher,
      clock,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      credential: (() => {
        let n = 0;
        return () => credentialOf(++n);
      })(),
      tokens: () => ({ renew: async () => undefined, current: async () => ({ token: 't' }) }),
    });
    const ask = (server: string, ferret: string) =>
      wrappers.endpoint({
        server,
        url: `https://${server}.example.test/mcp`,
        access: `A_${server}`,
        ferret,
        attempt: server,
      });
    await ask('linear', 'f1');
    await ask('slack', 'f1');
    await ask('slack', 'f2');
    wrappers.commit('f1', 'linear', credentialDigest('launch'));
    expect(wrappers.grants().map(grant => `${grant.server}:${grant.ferret}`)).toEqual(['linear:f1', 'slack:f2']);
    expect(launcher.processes[1]!.ofType('revoke')).toHaveLength(1);
    wrappers.revokeGrant('slack', 'f2');
    wrappers.revokeGrant('nowhere', 'f2');
    expect(wrappers.grants().map(grant => grant.server)).toEqual(['linear']);
    expect(wrappers.holders('linear').get('f1')).toEqual({ moved: false });
    expect(wrappers.holders('nowhere').size).toBe(0);
    expect(wrappers.refused('linear')).toBe(false);
    expect(wrappers.refused('nowhere')).toBe(false);
  });
});

describe('a wrapper nobody holds', () => {
  test('is stopped and forgotten, one that holds a grant is left alone, and the daemon is told to save', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    let changes = 0;
    const seen: string[] = [];
    const wrappers = new McpWrappers({
      launcher,
      clock,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      credential: () => credentialOf(1),
      tokens: (access, server) => {
        seen.push(`${server}:${access}`);
        return { renew: async () => undefined, current: async () => ({ token: 't' }) };
      },
      onChange: () => {
        changes += 1;
      },
    });
    const ask = (server: string, ferret: string) =>
      wrappers.endpoint({ server, url: `https://${server}.example.test/mcp`, access: `A_${server}`, ferret });
    await ask('linear', 'f1');
    await ask('slack', 'f2');
    // The sign-in store is asked about each server by the name of its secret AND the server's own name.
    expect(seen).toEqual(['linear:A_linear', 'slack:A_slack']);
    wrappers.revokeFerret('f2');
    const before = changes;
    await wrappers.stopIdle();
    expect(launcher.processes[0]!.killed).toBe(0);
    expect(launcher.processes[1]!.killed).toBeGreaterThan(0);
    expect(wrappers.status('slack')).toBeUndefined();
    expect(wrappers.status('linear')?.state).toBe('running');
    expect(changes).toBeGreaterThan(before);
  });
});

describe('idle wrappers retain the confirmed-exit boundary', () => {
  const rig = () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    let issued = 0;
    const wrappers = new McpWrappers({
      clock,
      launcher,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      credential: () => credentialOf(++issued),
      tokens: () => ({ renew: async () => undefined, current: async () => ({ token: 'fake-token' }) }),
    });
    const ask = () => wrappers.endpoint({ server: 'linear', url: UPSTREAM, access: 'ACCESS', ferret: 'f1' });
    return { wrappers, launcher, clock, ask };
  };

  test('switching on again cannot create a second wrapper while an idle one has not exited', async () => {
    const t = rig();
    await t.ask();
    const old = t.launcher.processes[0];
    if (old === undefined) throw new Error('no process');
    old.holdKill = true;
    t.wrappers.revokeFerret('f1');
    const stopping = t.wrappers.stopIdle();
    const next = t.ask();
    await settle();
    const beforeExit = t.launcher.processes.length;
    old.crash(0);
    await stopping;
    await next;
    expect(beforeExit).toBe(1);
    expect(t.launcher.processes).toHaveLength(2);
  });

  test('a timed-out idle retirement refuses new launches until exit is confirmed, then recovers', async () => {
    const t = rig();
    await t.ask();
    const old = t.launcher.processes[0];
    if (old === undefined) throw new Error('no process');
    old.holdKill = true;
    t.wrappers.revokeFerret('f1');
    const stopping = t.wrappers.stopIdle();
    await settle();
    await t.clock.advance(WRAPPER_END_WAIT_MS);
    await stopping;
    const retry = t.ask();
    await settle();
    await t.clock.advance(WRAPPER_END_WAIT_MS);
    expect(await retry).toBeUndefined();
    expect(t.launcher.processes).toHaveLength(1);
    old.crash(0);
    await settle();
    expect(await t.ask()).toContain('/w/');
    expect(t.launcher.processes).toHaveLength(2);
  });
});

describe('the saved grants', () => {
  test('hold digests and ports only: no credential, no token, no address of the server', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    let changes = 0;
    const wrappers = new McpWrappers({
      launcher,
      clock,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      credential: (() => {
        let n = 0;
        return () => credentialOf(++n);
      })(),
      tokens: () => ({ renew: async () => undefined, current: async () => ({ token: 'fake-token-secret' }) }),
      onChange: () => {
        changes += 1;
      },
    });
    expect(wrappers.snapshot()).toEqual({ format: 1, ports: {}, grants: [] });
    const url = (await wrappers.endpoint({
      server: 'linear',
      url: UPSTREAM,
      access: 'A',
      ferret: 'f1',
      attempt: 'launch',
    })) as string;
    wrappers.commit('f1', 'launch', credentialDigest('launch'));
    expect(changes).toBeGreaterThan(0);
    const saved = JSON.stringify(wrappers.snapshot());
    expect(saved).toContain(credentialDigest(url.split('/w/')[1] as string));
    expect(saved).toContain(upstreamDigest(UPSTREAM));
    expect(saved).not.toContain(url.split('/w/')[1] as string);
    // Every string in it is a name or a 64-character digest: nothing 43 characters long (a credential) is there.
    const strings = [...saved.matchAll(/"([^"]+)"/gu)].map(match => match[1] as string);
    expect(strings.filter(text => text.length === 43)).toEqual([]);
    expect(saved).not.toContain('fake-token-secret');
    expect(saved).not.toContain('example.test');
    expect(wrappers.snapshot().ports).toEqual({ linear: 41_000 });
  });

  test('a wrapper from before the restart comes back on its port holding the same launches, and starts at once', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const wrappers = new McpWrappers({
      launcher,
      clock,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      credential: () => credentialOf(9),
      tokens: () => ({ renew: async () => undefined, current: async () => ({ token: 't' }) }),
    });
    wrappers.restore({
      server: 'linear',
      url: UPSTREAM,
      access: 'A',
      port: 43_210,
      grants: [{ ferret: 'f1', digest: credentialDigest(credentialOf(1)), grantedAt: 5 }],
    });
    wrappers.restore({ server: 'linear', url: UPSTREAM, access: 'A', grants: [] });
    await settle();
    expect(launcher.processes).toHaveLength(1);
    const process = launcher.processes[0]!;
    expect(process.ofType('configure')[0]?.port).toBe(43_210);
    expect(process.ofType('grant').map(grant => grant.digest)).toEqual([credentialDigest(credentialOf(1))]);
    expect(process.ofType('token')).toHaveLength(1);
    expect(wrappers.grants()).toEqual([
      {
        version: expect.any(Number),
        server: 'linear',
        ferret: 'f1',
        grantedAt: 5,
        digest: credentialDigest(credentialOf(1)),
        upstreamDigest: upstreamDigest(UPSTREAM),
      },
    ]);
    // A restored wrapper with no remembered port still starts, on whatever the address says.
    wrappers.restore({ server: 'slack', url: 'https://slack.example.test/mcp', access: 'B', grants: [] });
    await settle();
    expect(launcher.processes[1]!.ofType('configure')[0]?.port).toBe(0);
  });

  test('a server whose address changed gets a fresh wrapper and tells the daemon to save', async () => {
    const clock = new FakeClock();
    let changes = 0;
    const wrappers = new McpWrappers({
      launcher: new FakeLauncher(),
      clock,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      credential: () => credentialOf(1),
      tokens: () => ({ renew: async () => undefined, current: async () => ({ token: 't' }) }),
      onChange: () => {
        changes += 1;
      },
    });
    const ask = async (url: string) => {
      await wrappers.endpoint({ server: 'linear', url, access: 'A', ferret: 'f1', attempt: 'launch' });
      wrappers.commit('f1', 'launch', credentialDigest('launch'));
    };
    await ask(UPSTREAM);
    const before = changes;
    await ask('https://other.example.test/mcp');
    expect(changes).toBeGreaterThan(before);
    expect(wrappers.snapshot().grants).toHaveLength(1);
    expect(wrappers.snapshot().grants[0]?.upstreamDigest).toBe(upstreamDigest('https://other.example.test/mcp'));
  });
});

describe('a port another process holds', () => {
  test('the wrapper moves to a new port, is not counted as a crash, and says the launches that held the old one are behind', async () => {
    const { lane, launcher, behind } = lanes();
    launcher.autoReady = false;
    const restored = new WrapperLane({
      upstream: UPSTREAM,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      launcher,
      clock: new FakeClock(),
      credential: () => credentialOf(7),
      tokens: { renew: async () => undefined, current: async () => ({ token: 't' }) },
      restored: { port: 43_210, grants: [{ ferret: 'f1', digest: credentialDigest(credentialOf(1)), grantedAt: 1 }] },
      onBehind: reason => behind.push(reason),
    });
    expect(lane.listening).toBeUndefined();
    restored.warm();
    restored.warm();
    await settle();
    expect(launcher.processes).toHaveLength(1);
    expect(launcher.processes[0]!.ofType('configure')[0]?.port).toBe(43_210);
    const restoredVersion = restored.grantList()[0]!.version;
    launcher.autoReady = true;
    launcher.processes[0]!.emit({ type: 'port-taken' });
    launcher.processes[0]!.crash(1);
    await settle();
    expect(launcher.processes).toHaveLength(2);
    expect(launcher.processes[1]!.ofType('configure')[0]?.port).toBe(0);
    expect(restored.listening).toBe(41_000);
    expect(restored.status()).toEqual({ state: 'running' });
    expect(behind).toEqual(['moved']);
    // The launch that held the old address is marked: it cannot reach the wrapper any more.
    expect(restored.grantList()).toEqual([
      {
        ferret: 'f1',
        digest: credentialDigest(credentialOf(1)),
        grantedAt: 1,
        moved: true,
        version: expect.any(Number),
      },
    ]);
    expect(restored.grantList()[0]!.version).toBeGreaterThan(restoredVersion);
    // No token went to the process that never listened.
    expect(launcher.processes[0]!.ofType('token')).toEqual([]);
    expect(launcher.processes[1]!.ofType('grant')).toEqual([]);
  });

  test('a port the owner fixed in the config cannot move: it is a crash like any other', async () => {
    const { lane, launcher, clock } = lanes({ port: 43_000 });
    launcher.autoReady = false;
    void lane.endpoint('f1');
    await settle();
    launcher.processes[0]!.emit({ type: 'port-taken' });
    launcher.processes[0]!.crash(1);
    await settle();
    await clock.advance(WRAPPER_RESTART_DELAY_MS);
    expect(launcher.processes).toHaveLength(2);
    expect(launcher.processes[1]!.ofType('configure')[0]?.port).toBe(43_000);
  });
});

describe('a parked wrapper', () => {
  async function parked() {
    const rig = lanes();
    await rig.lane.endpoint('f1');
    for (let crash = 0; crash < MCP_WRAPPER_CRASH_LIMIT.crashes; crash++) {
      rig.launcher.processes.at(-1)!.crash(1);
      await settle();
      await rig.clock.advance(WRAPPER_RESTART_DELAY_MS);
    }
    expect(rig.lane.status().state).toBe('parked');
    return rig;
  }

  test('is not started again inside the crash window', async () => {
    const { lane, clock, launcher } = await parked();
    const started = launcher.processes.length;
    await clock.advance(WINDOW - 5_000);
    expect(lane.heal()).toBe(false);
    expect(launcher.processes).toHaveLength(started);
  });

  test('a completed sign-in starts a parked lane immediately, and a failed start stays eligible for healing', async () => {
    const { lane, launcher, clock } = await parked();
    const before = launcher.processes.length;
    await lane.changed();
    await settle();
    expect(launcher.processes).toHaveLength(before + 1);
    launcher.failWith = new Error('start refused');
    for (let n = 0; n < 3; n++) {
      launcher.processes.at(-1)!.crash(1);
      await settle();
      await clock.advance(WRAPPER_RESTART_DELAY_MS);
    }
    await lane.changed();
    expect(lane.status().state).toBe('parked');
    launcher.failWith = undefined;
    await clock.advance(WINDOW);
    expect(lane.heal()).toBe(true);
  });

  test('gets exactly one more start once the window has passed, and a second failure leaves it parked with the same words', async () => {
    const { lane, clock, launcher, behind } = await parked();
    const reason = lane.status().reason;
    const started = launcher.processes.length;
    await clock.advance(WINDOW);
    launcher.autoReady = false;
    expect(lane.heal()).toBe(true);
    expect(lane.heal()).toBe(false);
    await settle();
    expect(launcher.processes).toHaveLength(started + 1);
    launcher.processes.at(-1)!.crash(1);
    await settle();
    await clock.advance(10 * WRAPPER_RESTART_DELAY_MS);
    expect(launcher.processes).toHaveLength(started + 1);
    expect(lane.status()).toEqual({ state: 'parked', reason: reason as string });
    expect(behind).toEqual([]);
    // Not tried again until another window has passed.
    await clock.advance(WINDOW - 30_000);
    expect(lane.heal()).toBe(false);
    await clock.advance(30_000);
    expect(lane.heal()).toBe(true);
  });

  test('comes back when the retry listens, and says the launches it missed are behind', async () => {
    const { lane, clock, behind, launcher } = await parked();
    await clock.advance(WINDOW);
    lane.heal();
    await settle();
    expect(lane.status()).toEqual({ state: 'running' });
    expect(behind).toEqual(['unparked']);
    expect(launcher.processes.at(-1)!.ofType('token')).toHaveLength(1);
    expect(lane.heal()).toBe(false);
  });

  test('a start the program refuses parks it again at once', async () => {
    const { lane, clock, launcher } = await parked();
    await clock.advance(WINDOW);
    launcher.failWith = new Error('still not allowed');
    lane.heal();
    await settle();
    expect(lane.status().reason).toContain('still not allowed');
    expect(lane.heal()).toBe(false);
  });

  test('a wrapper that is running or stopped is never "healed"', async () => {
    const { lane } = lanes();
    expect(lane.heal()).toBe(false);
    lane.stop();
    lane.warm();
    expect(lane.heal()).toBe(false);
  });
});

describe('a refused sign-in', () => {
  test('is remembered through token handover until catch-up is published', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    let held: { token: string } | { unavailable: string } = { unavailable: 'Sign in again.' };
    const lane = new WrapperLane({
      upstream: UPSTREAM,
      address: () => ({ host: '127.0.0.1', port: 0 }),
      launcher,
      clock,
      credential: () => credentialOf(1),
      tokens: { renew: async () => undefined, current: async () => held },
    });
    await lane.endpoint('f1');
    expect(lane.refused).toBe(true);
    held = { token: 'fake-token-b' };
    await lane.changed();
    expect(lane.refused).toBe(true);
    lane.acknowledged(new Set(lane.grantList().map(grant => grant.digest)));
    expect(lane.refused).toBe(false);
  });
});

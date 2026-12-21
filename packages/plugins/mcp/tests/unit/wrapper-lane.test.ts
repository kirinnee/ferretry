import { describe, expect, test } from 'bun:test';
import { MCP_WRAPPER_CRASH_LIMIT } from '../../contract/index.ts';
import {
  WRAPPER_READY_TIMEOUT_MS,
  WRAPPER_RESTART_DELAY_MS,
  WrapperLane,
  type WrapperTokens,
} from '../../daemon/lib/wrapper/lane.ts';
import { credentialDigest } from '../../daemon/lib/wrapper/digest.ts';
import { FakeClock, FakeLauncher, settle } from '../support/wrapper-fakes.ts';

/** Fake values only, built at run time. */
const credentialOf = (n: number): string => String(n).padStart(43, 'k');

function rig(held: Awaited<ReturnType<WrapperTokens['current']>> = { token: 'fake-token-a', expiresAt: 2_000_000 }) {
  const clock = new FakeClock();
  const launcher = new FakeLauncher();
  const renewed: string[] = [];
  let answer = held;
  let issued = 0;
  const lane = new WrapperLane({
    upstream: 'https://mcp.example.test/mcp',
    address: () => ({ host: '127.0.0.1', port: 0 }),
    launcher,
    clock,
    credential: () => credentialOf(++issued),
    tokens: {
      renew: async () => void renewed.push('renew'),
      current: async () => answer,
    },
  });
  return { lane, clock, launcher, renewed, hold: (next: typeof answer) => (answer = next) };
}

describe('a ferret’s address', () => {
  test('a sign-in during an existing start joins that start instead of spawning a second wrapper', async () => {
    const { lane, launcher } = rig();
    const address = lane.endpoint('f1');
    await lane.changed();
    expect(await address).toBeDefined();
    expect(launcher.processes).toHaveLength(1);
  });
  test('starts the wrapper, tells it what to proxy, grants the ferret’s credential and hands it the token', async () => {
    const { lane, launcher } = rig();
    const url = await lane.endpoint('f1');
    expect(url).toBe(`http://127.0.0.1:41000/w/${credentialOf(1)}`);
    const process = launcher.processes[0]!;
    expect(process.ofType('configure')).toEqual([
      { type: 'configure', upstream: 'https://mcp.example.test/mcp', host: '127.0.0.1', port: 0 },
    ]);
    expect(process.ofType('grant').map(grant => grant.digest)).toContain(credentialDigest(credentialOf(1)));
    expect(process.ofType('token')).toEqual([{ type: 'token', token: 'fake-token-a', expiresAt: 2_000_000 }]);
    expect(process.sent.map(command => command.type)).toEqual(['configure', 'grant', 'granted', 'token']);
  });

  test('every launch gets its own address, the ferret’s earlier one stops opening, and one process serves them all', async () => {
    const { lane, launcher } = rig();
    expect(await lane.endpoint('f1')).toBe(`http://127.0.0.1:41000/w/${credentialOf(1)}`);
    expect(await lane.endpoint('f1', 'replacement')).toBe(`http://127.0.0.1:41000/w/${credentialOf(2)}`);
    lane.commit('f1', 'replacement', credentialDigest('committed-launch'));
    expect(await lane.endpoint('f2')).toBe(`http://127.0.0.1:41000/w/${credentialOf(3)}`);
    expect(launcher.processes).toHaveLength(1);
    expect(lane.hasFerret('f2')).toBe(true);
    const process = launcher.processes[0]!;
    // The first launch's credential was revoked when the second took its place; the wrapper holds digests, never a credential.
    expect(process.ofType('revoke').map(revoke => revoke.digest)).toEqual([credentialDigest(credentialOf(1))]);
    expect(lane.grantList().map(grant => grant.digest)).toEqual([
      credentialDigest(credentialOf(2)),
      credentialDigest(credentialOf(3)),
    ]);
    expect(JSON.stringify(process.sent)).not.toContain(credentialOf(1));
  });

  test('two ferrets asking while it starts share the one start', async () => {
    const { lane, launcher } = rig();
    const [a, b] = await Promise.all([lane.endpoint('f1'), lane.endpoint('f2')]);
    expect(a).not.toBe(b);
    expect(launcher.processes).toHaveLength(1);
  });

  test('a ferret that ended has its credential revoked, and gets a new one when it comes back', async () => {
    const { lane, launcher } = rig();
    await lane.endpoint('f1');
    lane.revoke('f1');
    lane.revoke('nobody');
    expect(launcher.processes[0]!.ofType('revoke').map(revoke => revoke.digest)).toEqual([
      credentialDigest(credentialOf(1)),
    ]);
    expect(lane.hasFerret('f1')).toBe(false);
    expect(await lane.endpoint('f1')).toBe(`http://127.0.0.1:41000/w/${credentialOf(2)}`);
  });

  test('the address a ferret dials is the advertised host when there is one, and an IPv6 host is bracketed', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    const lane = new WrapperLane({
      upstream: 'https://mcp.example.test/mcp',
      address: () => ({ host: '0.0.0.0', port: 0, advertise: 'fd00::7' }),
      launcher,
      clock,
      credential: () => credentialOf(1),
      tokens: { renew: async () => undefined, current: async () => ({ token: 't' }) },
    });
    expect(await lane.endpoint('f1')).toBe(`http://[fd00::7]:41000/w/${credentialOf(1)}`);
    expect(launcher.processes[0]!.ofType('configure')[0]?.host).toBe('0.0.0.0');
    expect(launcher.processes[0]!.ofType('token')[0]).toEqual({ type: 'token', token: 't' });
  });
});

describe('the token', () => {
  test('a wrapper that asks gets a renewed token, one renewal at a time', async () => {
    const { lane, launcher, renewed, hold } = rig();
    await lane.endpoint('f1');
    const process = launcher.processes[0]!;
    hold({ token: 'fake-token-b', expiresAt: 3_000_000 });
    process.emit({ type: 'renew', reason: 'ahead' });
    process.emit({ type: 'renew', reason: 'unauthorized' });
    await settle();
    expect(renewed).toEqual(['renew']);
    expect(process.ofType('token').at(-1)).toEqual({ type: 'token', token: 'fake-token-b', expiresAt: 3_000_000 });
    process.emit({ type: 'renew', reason: 'ahead' });
    await settle();
    expect(renewed).toEqual(['renew', 'renew']);
  });

  test('a sign-in the store cannot renew is passed on as a refusal in words', async () => {
    const { lane, launcher, hold } = rig();
    await lane.endpoint('f1');
    hold({ unavailable: 'Sign in again.' });
    launcher.processes[0]!.emit({ type: 'renew', reason: 'unauthorized' });
    await settle();
    expect(launcher.processes[0]!.ofType('unavailable')).toEqual([{ type: 'unavailable', reason: 'Sign in again.' }]);
  });

  test('signing in again gives a running wrapper the store’s token', async () => {
    const { lane, launcher, hold } = rig({ unavailable: 'Sign in again.' });
    await lane.endpoint('f1');
    hold({ token: 'fake-token-c' });
    await lane.changed();
    expect(launcher.processes[0]!.ofType('token')).toEqual([{ type: 'token', token: 'fake-token-c' }]);
  });
});

describe('supervision: crash, restart, park', () => {
  test('an exit after ready from an incomplete replay consumes the normal crash budget', async () => {
    const { lane, launcher, clock } = rig();
    await lane.endpoint('f1');
    for (let crash = 0; crash < MCP_WRAPPER_CRASH_LIMIT.crashes; crash++) {
      const worker = launcher.processes.at(-1)!;
      // The parent startup timer was cancelled at ready; the worker owns the replay deadline and exits with 1.
      await clock.advance(10_000);
      expect(worker.killed).toBe(0);
      worker.crash(1);
      await settle();
      await clock.advance(WRAPPER_RESTART_DELAY_MS);
    }
    expect(lane.status().state).toBe('parked');
    expect(launcher.processes).toHaveLength(MCP_WRAPPER_CRASH_LIMIT.crashes);
  });

  test('a crashed wrapper is started again on the SAME port, with its credentials and token', async () => {
    const { lane, clock, launcher } = rig();
    const url = await lane.endpoint('f1');
    launcher.processes[0]!.crash(1);
    await settle();
    expect(launcher.processes).toHaveLength(1);
    await clock.advance(WRAPPER_RESTART_DELAY_MS);
    await settle();
    expect(launcher.processes).toHaveLength(2);
    const again = launcher.processes[1]!;
    expect(again.ofType('configure')[0]?.port).toBe(41_000);
    expect(again.ofType('grant').map(grant => grant.digest)).toEqual([credentialDigest(credentialOf(1))]);
    expect(again.sent.map(command => command.type)).toEqual(['configure', 'grant', 'granted', 'token']);
    expect(again.ofType('token')).toHaveLength(1);
    expect(url).toBe(`http://127.0.0.1:41000/w/${credentialOf(1)}`);
    expect(lane.status()).toEqual({ state: 'running' });
  });

  test('three crashes in ten minutes park it, with the reason, and nothing more is started', async () => {
    const { lane, clock, launcher } = rig();
    await lane.endpoint('f1');
    for (let crash = 0; crash < MCP_WRAPPER_CRASH_LIMIT.crashes - 1; crash++) {
      launcher.processes.at(-1)!.crash(7);
      await settle();
      await clock.advance(WRAPPER_RESTART_DELAY_MS);
      await settle();
    }
    expect(launcher.processes).toHaveLength(MCP_WRAPPER_CRASH_LIMIT.crashes);
    launcher.processes.at(-1)!.crash(7);
    await settle();
    const status = lane.status();
    expect(status.state).toBe('parked');
    expect(status.reason).toContain('stopped 3 times in 10 minutes');
    expect(status.reason).toContain('exit code 7');
    await clock.advance(WRAPPER_RESTART_DELAY_MS * 10);
    expect(launcher.processes).toHaveLength(MCP_WRAPPER_CRASH_LIMIT.crashes);
    expect(await lane.endpoint('f1')).toBeUndefined();
  });

  test('crashes more than ten minutes apart are not counted together', async () => {
    const { lane, clock, launcher } = rig();
    await lane.endpoint('f1');
    for (let crash = 0; crash < 5; crash++) {
      launcher.processes.at(-1)!.crash(1);
      await settle();
      await clock.advance(MCP_WRAPPER_CRASH_LIMIT.windowMs);
      await settle();
    }
    expect(launcher.processes).toHaveLength(6);
    expect(lane.status()).toEqual({ state: 'running' });
  });

  test('a signal that ended it is said so, and signing in again lets a parked wrapper start', async () => {
    const { lane, clock, launcher } = rig();
    await lane.endpoint('f1');
    for (let crash = 0; crash < 3; crash++) {
      launcher.processes.at(-1)!.crash(null);
      await settle();
      await clock.advance(WRAPPER_RESTART_DELAY_MS);
      await settle();
    }
    expect(lane.status().reason).toContain('by a signal');
    await lane.changed();
    expect(lane.status()).toEqual({ state: 'running' });
    expect(await lane.endpoint('f1')).toBe(`http://127.0.0.1:41000/w/${credentialOf(2)}`);
    expect(launcher.processes).toHaveLength(4);
  });

  test('a wrapper that never says it is listening is stopped and counts as a crash', async () => {
    const { lane, clock, launcher } = rig();
    launcher.autoReady = false;
    const pending = lane.endpoint('f1');
    await settle();
    await clock.advance(WRAPPER_READY_TIMEOUT_MS);
    expect(await pending).toBeUndefined();
    expect(launcher.processes[0]!.killed).toBeGreaterThan(0);
  });

  test('a program that cannot be started parks it at once, saying why', async () => {
    const { lane, launcher } = rig();
    launcher.failWith = new Error('the program is not allowed');
    expect(await lane.endpoint('f1')).toBeUndefined();
    expect(lane.status().state).toBe('parked');
    expect(lane.status().reason).toContain('the program is not allowed');
  });

  test('a non-error refusal is still a sentence', async () => {
    const { lane, launcher } = rig();
    launcher.start = () => {
      throw 'refused';
    };
    expect(await lane.endpoint('f1')).toBeUndefined();
    expect(lane.status().reason).toContain('unknown error');
  });

  test('stopping it ends the process and a stopped lane starts nothing and counts nothing', async () => {
    const { lane, clock, launcher } = rig();
    await lane.endpoint('f1');
    lane.stop();
    await settle();
    await clock.advance(WRAPPER_RESTART_DELAY_MS * 3);
    expect(launcher.processes[0]!.killed).toBeGreaterThan(0);
    expect(launcher.processes).toHaveLength(1);
    expect(lane.status()).toEqual({ state: 'running' });
    expect(await lane.endpoint('f1')).toBeUndefined();
    lane.revoke('f1');
  });

  test('a call during the restart delay starts it at once on the same port, and the delayed start finds it done', async () => {
    const { lane, clock, launcher } = rig();
    await lane.endpoint('f1');
    launcher.processes[0]!.crash(1);
    await settle();
    expect(await lane.endpoint('f1')).toBe(`http://127.0.0.1:41000/w/${credentialOf(2)}`);
    await clock.advance(WRAPPER_RESTART_DELAY_MS);
    expect(launcher.processes).toHaveLength(2);
  });

  test('an old process that ends late is not counted against the new one', async () => {
    const { lane, clock, launcher } = rig();
    await lane.endpoint('f1');
    const first = launcher.processes[0]!;
    first.crash(1);
    await settle();
    await clock.advance(WRAPPER_RESTART_DELAY_MS);
    await settle();
    first.crash(1);
    await settle();
    expect(launcher.processes).toHaveLength(2);
    expect(lane.status()).toEqual({ state: 'running' });
  });
});

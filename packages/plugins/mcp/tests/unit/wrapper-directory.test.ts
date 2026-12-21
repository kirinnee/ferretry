import { describe, expect, test } from 'bun:test';
import { McpWrappers } from '../../daemon/lib/wrapper/directory.ts';
import { WRAPPER_END_WAIT_MS } from '../../daemon/lib/wrapper/lane.ts';
import { FakeClock, FakeLauncher, settle } from '../support/wrapper-fakes.ts';
import { credentialDigest } from '../../daemon/lib/wrapper/digest.ts';

const credentialOf = (n: number): string => String(n).padStart(43, 'k');

function rig() {
  const launcher = new FakeLauncher();
  let issued = 0;
  const accessSeen: string[] = [];
  const clock = new FakeClock();
  const wrappers = new McpWrappers({
    launcher,
    clock,
    address: () => ({ host: '127.0.0.1', port: 0 }),
    credential: () => credentialOf(++issued),
    tokens: access => {
      accessSeen.push(access);
      return { renew: async () => undefined, current: async () => ({ token: `fake-${access}` }) };
    },
  });
  return { wrappers, launcher, accessSeen, clock };
}

const request = (server: string, ferret: string, url = `https://${server}.example.test/mcp`) => ({
  server,
  url,
  access: `MCP_${server.toUpperCase()}_ACCESS`,
  ferret,
});

describe('one wrapper per server', () => {
  test('a timed-out URL change followed by a revert replaces the retired lane only after confirmed exit', async () => {
    const { wrappers, launcher, clock } = rig();
    await wrappers.endpoint(request('linear', 'f1'));
    const old = launcher.processes[0]!;
    old.holdKill = true;
    const changed = wrappers.endpoint(request('linear', 'f1', 'https://linear2.example.test/mcp'));
    await settle();
    await clock.advance(WRAPPER_END_WAIT_MS);
    expect(await changed).toBeUndefined();
    const reverted = wrappers.endpoint(request('linear', 'f2'));
    await settle();
    await clock.advance(WRAPPER_END_WAIT_MS);
    expect(await reverted).toBeUndefined();
    expect(launcher.processes).toHaveLength(1);
    old.crash(0);
    await settle();
    expect(await wrappers.endpoint(request('linear', 'f1'))).toBeDefined();
    expect(launcher.processes).toHaveLength(2);
    expect(launcher.processes[1]!.ofType('configure')[0]?.upstream).toBe(request('linear', 'f1').url);
  });

  test('a stale version cannot revoke a grant rewritten with the same launch identity', async () => {
    const { wrappers } = rig();
    await wrappers.endpoint({ ...request('linear', 'f1'), attempt: 'pending' });
    const launch = credentialDigest('committed');
    wrappers.commit('f1', 'pending', launch);
    const inspected = wrappers.grants()[0]!;
    wrappers.commit('f1', 'pending', launch);
    wrappers.revokeGrant('linear', 'f1', inspected.digest, inspected);
    expect(wrappers.grants()).toHaveLength(1);
  });

  test('revocation requires the captured launch identity as well as its digest', async () => {
    const { wrappers } = rig();
    await wrappers.endpoint({ ...request('linear', 'f1'), attempt: 'pending' });
    const inspected = wrappers.grants()[0]!;
    wrappers.commit('f1', 'pending', credentialDigest('committed'));
    wrappers.revokeGrant('linear', 'f1', inspected.digest, inspected);
    expect(wrappers.grants()).toHaveLength(1);
    const current = wrappers.grants()[0]!;
    wrappers.revokeGrant('linear', 'f1', current.digest, current);
    expect(wrappers.grants()).toEqual([]);
  });
  test('each server has its own process, under its own name, with its own token', async () => {
    const { wrappers, launcher, accessSeen } = rig();
    const linear = await wrappers.endpoint(request('linear', 'f1'));
    const slack = await wrappers.endpoint(request('slack', 'f1'));
    expect(linear).not.toBe(slack);
    expect(launcher.processes).toHaveLength(2);
    expect(launcher.processes.map(process => process.ofType('configure')[0]?.upstream)).toEqual([
      'https://linear.example.test/mcp',
      'https://slack.example.test/mcp',
    ]);
    expect(launcher.processes.map(process => process.ofType('token')[0]?.token)).toEqual([
      'fake-MCP_LINEAR_ACCESS',
      'fake-MCP_SLACK_ACCESS',
    ]);
    expect(accessSeen).toEqual(['MCP_LINEAR_ACCESS', 'MCP_SLACK_ACCESS']);
  });

  test('a server whose address moved gets a new wrapper, and the old one is stopped', async () => {
    const { wrappers, launcher } = rig();
    await wrappers.endpoint(request('linear', 'f1'));
    await wrappers.endpoint(request('linear', 'f1', 'https://linear2.example.test/mcp'));
    expect(launcher.processes[0]!.killed).toBeGreaterThan(0);
    expect(launcher.processes[1]!.ofType('configure')[0]?.upstream).toBe('https://linear2.example.test/mcp');
  });

  test('a URL change cannot start a replacement until the old wrapper confirms exit, including concurrent callers', async () => {
    const { wrappers, launcher } = rig();
    await wrappers.endpoint(request('linear', 'f1'));
    const old = launcher.processes[0]!;
    old.holdKill = true;
    const a = wrappers.endpoint(request('linear', 'f1', 'https://linear2.example.test/mcp'));
    const b = wrappers.endpoint(request('linear', 'f2', 'https://linear2.example.test/mcp'));
    await settle();
    expect(old.killed).toBeGreaterThan(0);
    expect(launcher.processes).toHaveLength(1);
    old.crash(0);
    expect(await a).toBeDefined();
    expect(await b).toBeDefined();
    expect(launcher.processes).toHaveLength(2);
  });

  test('a ferret that ended is revoked on every wrapper it held', async () => {
    const { wrappers, launcher } = rig();
    await wrappers.endpoint(request('linear', 'f1'));
    await wrappers.endpoint(request('slack', 'f1'));
    wrappers.revokeFerret('f1');
    expect(launcher.processes.map(process => process.ofType('revoke').length)).toEqual([1, 1]);
  });

  test('a row reads its wrapper’s status, and nothing before one was started', async () => {
    const { wrappers, launcher } = rig();
    expect(wrappers.status('linear')).toBeUndefined();
    launcher.failWith = new Error('no program');
    await wrappers.endpoint(request('linear', 'f1'));
    expect(wrappers.status('linear')?.state).toBe('parked');
    launcher.failWith = undefined;
    await wrappers.signInChanged('linear');
    await wrappers.signInChanged('never-started');
    expect(wrappers.status('linear')).toEqual({ state: 'running' });
  });

  test('the daemon stopping stops every wrapper', async () => {
    const { wrappers, launcher } = rig();
    await wrappers.endpoint(request('linear', 'f1'));
    await wrappers.endpoint(request('slack', 'f1'));
    wrappers.stopAll();
    await settle();
    expect(launcher.processes.map(process => process.killed > 0)).toEqual([true, true]);
    expect(wrappers.status('linear')).toBeUndefined();
  });
});

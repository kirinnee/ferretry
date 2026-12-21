import { describe, expect, test } from 'bun:test';
import { McpWrappers } from '../../daemon/lib/wrapper/directory.ts';
import { FakeClock, FakeLauncher, settle } from '../support/wrapper-fakes.ts';

const credentialOf = (n: number): string => String(n).padStart(43, 'k');

function rig() {
  const launcher = new FakeLauncher();
  let issued = 0;
  const accessSeen: string[] = [];
  const wrappers = new McpWrappers({
    launcher,
    clock: new FakeClock(),
    address: () => ({ host: '127.0.0.1', port: 0 }),
    credential: () => credentialOf(++issued),
    tokens: access => {
      accessSeen.push(access);
      return { renew: async () => undefined, current: async () => ({ token: `fake-${access}` }) };
    },
  });
  return { wrappers, launcher, accessSeen };
}

const request = (server: string, ferret: string, url = `https://${server}.example.test/mcp`) => ({
  server,
  url,
  access: `MCP_${server.toUpperCase()}_ACCESS`,
  ferret,
});

describe('one wrapper per server', () => {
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

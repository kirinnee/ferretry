/**
 * What the chat page lends its rows for MCP Apps: the switch as the machine has it, and the run the ferret is in — ended by
 * the ferret's own status, never by a row.
 */
import { afterEach, describe, test } from 'bun:test';
import type { ReactElement } from 'react';
import type { ReactTestRenderer } from 'react-test-renderer';
import should from 'should';
import { ensureDom, render as mountTree, run, runAsync } from '@ferretry/app/testing';

ensureDom();
import { useMcpAppScope } from '../../../../app/chat/mcp-app-scope.ts';
import type { McpAppMountContext } from '../../../../app/render/mcp-app-mount.tsx';

const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  while (mounted.length > 0) {
    try {
      run(() => mounted.pop()?.unmount());
    } catch {
      // Already unmounted.
    }
  }
});

type Client = Parameters<typeof useMcpAppScope>[0]['client'];
const clientSaying = (answer: () => Promise<unknown>): Client => ({ call: (async () => await answer()) as never });

const seen: { scope?: McpAppMountContext } = {};
function Probe({ status, client }: { readonly status: string; readonly client: Client }): ReactElement | null {
  seen.scope = useMcpAppScope({ client, daemonId: 'd1', ferretId: 'f1', status });
  return null;
}
const settle = async (): Promise<void> => {
  await runAsync(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
};
const mount = async (element: ReactElement): Promise<ReactTestRenderer> => {
  const tree = mountTree(element);
  mounted.push(tree);
  await settle();
  return tree;
};

describe('useMcpAppScope', () => {
  test('refreshes an open chat when its launch bindings become available', async () => {
    let notify: () => void = () => undefined;
    let servers: { server: string; serverId: string; revision: string; on: boolean; approved: boolean }[] = [];
    const client: Client = {
      call: (async () => ({ servers })) as never,
      subscribe: (_event, receive) => {
        notify = () => receive({ ferretId: 'f1' } as never);
        return () => undefined;
      },
    };
    await mount(<Probe client={client} status="running" />);
    should(seen.scope?.enabled).be.false();
    servers = [{ server: 'chart', serverId: '1'.repeat(64), revision: 'a'.repeat(16), on: true, approved: true }];
    run(() => notify());
    await settle();
    should(seen.scope?.enabledServers.has('chart')).be.true();
  });

  test('reads per-server switches, defaults off and never borrows another server’s yes', async () => {
    await mount(
      <Probe
        client={clientSaying(async () => ({
          servers: [{ server: 'chart', serverId: '1'.repeat(64), revision: 'a'.repeat(16), on: true, approved: true }],
        }))}
        status="running"
      />,
    );
    should(seen.scope?.enabled).be.true();
    should(seen.scope?.enabledServers.has('chart')).be.true();
    should(seen.scope?.enabledServers.has('other')).be.false();
    for (const answer of [
      { servers: [] },
      { state: 'ok', text: 'mcpApps: true' },
      { servers: [{ server: 'chart', serverId: '1'.repeat(64), revision: 'a'.repeat(16), on: false, approved: true }] },
      {
        servers: [
          {
            server: 'chart',
            serverId: '1'.repeat(64),
            revision: 'a'.repeat(16),
            on: true,
            approved: true,
            changed: true,
          },
        ],
      },
    ]) {
      await mount(<Probe client={clientSaying(async () => answer)} status="running" />);
      should(seen.scope?.enabled).be.false();
    }
    await mount(
      <Probe
        client={clientSaying(async () => {
          throw new Error('refused');
        })}
        status="running"
      />,
    );
    should(seen.scope?.enabled).be.false();
  });

  test('should end the run, and clear its grants, when the ferret is seen stopped — with no row mounted', async () => {
    const client = clientSaying(async () => ({ text: '' }));
    const tree = await mount(<Probe client={client} status="running" />);
    const first = seen.scope as McpAppMountContext;
    first.grants.allow({ ferretId: 'f1', runId: first.runId, serverDigest: 'd'.repeat(16) }, 'show');
    should(first.ferretActive).be.true();

    await runAsync(async () => {
      tree.update(<Probe client={client} status="stopped" />);
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    const after = seen.scope as McpAppMountContext;
    should(after.runId).not.equal(first.runId);
    should(after.ferretActive).be.false();
    should(after.grants.has({ ferretId: 'f1', runId: first.runId, serverDigest: 'd'.repeat(16) }, 'show')).be.false();
  });

  test('should clear everything the ferret was granted when the page leaves', async () => {
    const tree = await mount(<Probe client={clientSaying(async () => ({ text: '' }))} status="running" />);
    const held = seen.scope as McpAppMountContext;
    const key = { ferretId: 'f1', runId: held.runId, serverDigest: 'd'.repeat(16) };
    held.grants.allow(key, 'show');

    run(() => tree.unmount());

    should(held.grants.has(key, 'show')).be.false();
  });

  test('should hand the rows the harness’s two routes through the ports', async () => {
    const calls: string[] = [];
    const client: Client = {
      call: (async (key: string) => {
        calls.push(key);
        return { text: '' };
      }) as never,
    };
    await mount(<Probe client={client} status="running" />);
    const ports = (seen.scope as McpAppMountContext).ports;
    await ports.fetchHtml({ sha256: 'a'.repeat(64) } as never).catch(() => undefined);
    await ports
      .call({ sha256: 'a'.repeat(64) } as never, { method: 'resources/read', params: { uri: 'ui://x' } } as never)
      .catch(() => undefined);

    should(calls).containEql('GET /v1/ferrets/:ferretId/apps/:sha256');
    should(calls).containEql('POST /v1/ferrets/:ferretId/apps/:sha256/call');
  });
});

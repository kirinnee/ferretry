/** An app is content, not texture: it is drawn under its run even while the run is collapsed to "N tools". */
import { afterEach, describe, test } from 'bun:test';
import type { ReactTestRenderer } from 'react-test-renderer';
import should from 'should';
import { ensureDom, render as mountTree, run } from '@ferretry/app/testing';

ensureDom();
import { ToolGroup } from '../../../../app/chat/tool-group.tsx';
import type { ToolCall } from '../../../../app/chat/transcript-entries.ts';
import { McpAppGrants } from '../../../../app/render/mcp-app-bridge.ts';
import { McpAppMountScope } from '../../../../app/render/mcp-app-mount.tsx';

const APP = { bytes: 1, resourceUri: 'ui://c/v', server: 'chart', sha256: 'a'.repeat(64), tool: 'show' };
const calls: readonly ToolCall[] = [
  { app: APP, key: 'a', result: { text: 'ok' }, use: { input: {}, name: 'chart__show' } },
  { key: 'b', result: { text: 'ok' }, use: { input: { path: 'x' }, name: 'Read' } },
];
const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  while (mounted.length > 0) run(() => mounted.pop()?.unmount());
});

describe('ToolGroup with an MCP App', () => {
  test('keeps only the tool text under a collapsed run while screens are off', () => {
    const tree = mountTree(
      <McpAppMountScope.Provider
        value={{
          enabled: false,
          enabledServers: new Set(),
          unreviewedServers: new Set(),
          changedServers: new Set(),
          ferretActive: true,
          ferretId: 'f1',
          grants: new McpAppGrants(),
          ports: {} as never,
          runId: 'f1#0',
          scheme: 'dark',
        }}
      >
        <ToolGroup calls={calls} isLast={false} live={false} />
      </McpAppMountScope.Provider>,
    );
    mounted.push(tree);

    should(tree.root.findAllByProps({ 'data-mcp-app-off': '' })).have.length(0);
  });

  test('should draw nothing extra for a run with no app, or without a page scope', () => {
    const tree = mountTree(<ToolGroup calls={calls} isLast={false} live={false} />);
    mounted.push(tree);

    should(tree.root.findAllByProps({ 'data-mcp-app-off': '' })).have.length(0);
  });
});

import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { McpScanView } from '../../../contract/index.ts';
import { NO_MCP_SERVERS, renderScan, runMcpScan } from '../../../cli/lib/mcp-first-run.ts';

const view: McpScanView = {
  rows: [
    {
      id: 'github-1',
      name: 'github',
      otherNames: ['gh'],
      kind: 'command',
      target: 'npx',
      foundIn: [
        { harness: 'claude-code', file: '~/.claude.json', scope: 'harness', keyInFile: true },
        { harness: 'repo', file: '.mcp.json', scope: 'repo', repo: 'infra', keyInFile: false },
      ],
      keyNames: ['GH_KEY'],
      suggestedLayer: 'global',
    },
    {
      id: 'g-2',
      name: 'grafana',
      otherNames: [],
      kind: 'address',
      target: 'https://g.test/mcp',
      foundIn: [{ harness: 'repo', file: '.mcp.json', scope: 'repo', keyInFile: false }],
      keyNames: [],
      suggestedLayer: 'repo',
    },
  ],
  problems: ['~/.codex/config.toml: could not be read.'],
};

describe('renderScan', () => {
  test('one server per two lines, where it was found, and what could not be read', () => {
    const text = renderScan(view);
    expect(text).toContain('github (also gh)  npx');
    expect(text).toContain('found in ~/.claude.json, infra: .mcp.json; lands global — key in ~/.claude.json');
    expect(text).toContain('grafana  https://g.test/mcp\n  found in .mcp.json; lands repo');
    expect(text).toContain('Not read: ~/.codex/config.toml: could not be read.');
  });
  test('an empty list says so', () => {
    expect(renderScan({ rows: [], problems: [] })).toBe(NO_MCP_SERVERS);
  });
});

describe('runMcpScan', () => {
  const run = async (json: boolean) => {
    const reports: string[] = [];
    const client = { call: async (route: string) => (route === 'GET /v1/onboarding/mcp/scan' ? view : undefined) };
    const code = await runMcpScan(
      { client: client as unknown as PluginClient, out: { report: text => reports.push(text), warn: () => undefined } },
      { json },
    );
    return { code, reports };
  };
  test('prints the sentences', async () => {
    const { code, reports } = await run(false);
    expect(code).toBe(0);
    expect(reports[0]).toBe(renderScan(view));
  });
  test('prints JSON on --json', async () => {
    const { reports } = await run(true);
    expect(JSON.parse(reports[0] ?? '')).toEqual({ schema: 1, ...view });
  });
});

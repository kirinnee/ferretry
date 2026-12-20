import { describe, expect, test } from 'bun:test';
import type { McpInventory, McpInventoryServer } from '@ferretry/plugin-mcp/contract';
import { foundFromInventory, scanFromInventory } from '../../../daemon/lib/mcp-sources.ts';
import { renderScan } from '../../../cli/lib/mcp-first-run.ts';
import { McpScanViewSchema } from '../../../contract/index.ts';

const server = (over: Partial<McpInventoryServer>): McpInventoryServer => ({
  id: 'x',
  name: 'notes',
  scope: 'user',
  harness: 'claude-code',
  transport: 'stdio',
  target: 'npx',
  runtimes: [],
  ...over,
});

describe('foundFromInventory', () => {
  test("Ferretry's own rows are not listed", () => {
    expect(foundFromInventory(server({ scope: 'ferretry' }))).toBeUndefined();
    expect(foundFromInventory(server({ scope: 'component' }))).toBeUndefined();
  });
  test("a user-scope server is the harness's own file; a codex one is its config", () => {
    expect(foundFromInventory(server({}))?.where).toEqual({
      harness: 'claude-code',
      file: '~/.claude.json',
      scope: 'harness',
    });
    expect(foundFromInventory(server({ harness: 'codex' }))?.where.file).toBe('~/.codex/config.toml');
    expect(foundFromInventory(server({ harness: 'kiro' }))?.where.file).toBe('kiro');
  });
  test('a project server is a repo file, with the repo named', () => {
    const found = foundFromInventory(
      server({ scope: 'project', source: 'infra/.mcp.json', project: { root: '/w/infra', name: 'infra' } }),
    );
    expect(found?.where).toEqual({ harness: 'repo', file: 'infra/.mcp.json', scope: 'repo', repo: 'infra' });
    expect(foundFromInventory(server({ scope: 'project' }))?.where.file).toBe('.mcp.json');
    expect(foundFromInventory(server({ scope: 'local', project: { root: '/w/a' } }))?.where.repo).toBe('/w/a');
  });
  test('an address is a url; a program keeps its name apart from another program', () => {
    expect(foundFromInventory(server({ transport: 'http', target: 'https://g.test/mcp' }))?.url).toBe(
      'https://g.test/mcp',
    );
    expect(foundFromInventory(server({ name: 'a' }))?.identity).not.toBe(
      foundFromInventory(server({ name: 'b' }))?.identity,
    );
  });
});

describe('scanFromInventory', () => {
  test('large valid inventories still satisfy the CLI schema and disclose bounded results', () => {
    // Arrange
    const input: McpInventory = {
      servers: Array.from({ length: 70 }, (_, i) =>
        server({
          id: `alias-${i}`,
          name: `alias-${i}`,
          transport: 'http',
          target: 'https://shared.example',
          source: `${'folder/'.repeat(90)}${i}`,
          project: { root: '/repo', name: 'r'.repeat(300) },
        }),
      ),
      problems: Array.from({ length: 101 }, () => ({ source: 's'.repeat(600), message: 'unreadable' })),
    };

    // Act
    const actual = scanFromInventory(input);

    // Assert
    expect(McpScanViewSchema.safeParse(actual).success).toBe(true);
    expect(actual.rows).toHaveLength(1);
    expect(actual.problems.some(problem => problem.includes('omitted or shortened'))).toBe(true);
    expect(renderScan(actual)).toContain('alias-0');
  });
  test('a large number of distinct servers still renders with an explicit limit notice', () => {
    // Arrange
    const input: McpInventory = {
      servers: Array.from({ length: 1001 }, (_, i) =>
        server({ id: `remote-${i}`, transport: 'http', target: `https://s${i}.example` }),
      ),
      problems: [],
    };

    // Act
    const actual = scanFromInventory(input);

    // Assert
    expect(McpScanViewSchema.safeParse(actual).success).toBe(true);
    expect(actual.rows).toHaveLength(1000);
    expect(actual.problems.some(problem => problem.includes('omitted or shortened'))).toBe(true);
  });
  test('a URL path credential never reaches the scan response or rendered CLI', () => {
    // Arrange
    const marker = ['FAKE', 'PATH', 'CREDENTIAL'].join('-');
    const input: McpInventory = {
      servers: [server({ transport: 'http', target: `https://mcp.example/${marker}/mcp` })],
      problems: [],
    };

    // Act
    const actual = scanFromInventory(input);

    // Assert
    expect(actual.rows[0]?.target).toBe('https://mcp.example');
    expect(JSON.stringify(actual)).not.toContain(marker);
    expect(renderScan(actual)).not.toContain(marker);
  });
  test('MCP off says so', () => {
    expect(scanFromInventory(undefined)).toEqual({
      rows: [],
      problems: ['MCP is turned off on this machine, so its servers cannot be listed.'],
    });
  });
  test('the same server seen by two harnesses is one row; problems are sentences', () => {
    const inventory: McpInventory = {
      servers: [
        server({ id: '1' }),
        server({ id: '2', harness: 'codex' }),
        server({ id: '3', scope: 'ferretry', name: 'own' }),
        server({ id: '4', transport: 'http', target: 'https://g.test/mcp', name: 'grafana' }),
      ],
      problems: [{ source: '~/.codex/config.toml', message: 'could not be read.' }],
    };
    const view = scanFromInventory(inventory);
    expect(view.rows.map(row => row.name)).toEqual(['notes', 'grafana']);
    expect(view.rows[0]?.foundIn.map(w => w.harness)).toEqual(['claude-code', 'codex']);
    expect(view.problems).toEqual(['~/.codex/config.toml: could not be read.']);
  });
});

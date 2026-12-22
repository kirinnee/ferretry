import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile, type McpItem } from '../../contract/index.ts';
import type { McpCatalogDeps, McpCatalogSubject } from '../../daemon/lib/catalog/service.ts';
import { KnownAndFerretFolders } from '../../daemon/lib/inventory/folders.ts';
import type { McpHarnessDocuments } from '../../daemon/lib/inventory/service.ts';
import { RepoApprovingCatalog, trustDeps } from './trust.ts';

/** One project with two repositories, its MCP files and a machine's servers, for the tests of the catalog and of what a launch carries. */
export const PROJECT = '/work/app';
export const FERRET: McpCatalogSubject = { id: 'f1', harness: 'codex', folder: PROJECT, runtime: 'codex-work' };

export const FILES: Record<string, unknown> = {
  '/work/app/.mcp.json': {
    mcpServers: {
      grafana: { type: 'http', url: 'https://grafana.example.test/mcp' },
      build: { command: '/usr/bin/build-mcp' },
    },
  },
  '/work/app/infra/.codex/config.toml': { mcp_servers: { grafana: { url: 'https://infra.example.test/mcp' } } },
};

export const ITEMS = new Map<string, McpItem>([
  ['mobbin', { url: 'https://mobbin.example.test/mcp', auth: 'oauth', everywhere: true }],
  ['aws', { command: '/usr/bin/aws-mcp' }],
  ['claude-only', { command: 'c', harness: 'claude-code' }],
  ['unused', { command: 'u' }],
]);

export function world(overrides: Partial<McpCatalogDeps> = {}, files: Record<string, unknown> = FILES) {
  let state: McpCatalogStateFile = EMPTY_MCP_CATALOG_STATE;
  const writes: McpCatalogStateFile[] = [];
  const documents: McpHarnessDocuments = { read: async path => files[path] ?? null };
  const catalog = new RepoApprovingCatalog({
    ...trustDeps(),
    folders: new KnownAndFerretFolders(
      async () => [{ root: PROJECT, project: PROJECT, name: 'app' }],
      async () => [],
    ),
    project: async root =>
      root === PROJECT ? { name: 'app', path: PROJECT, repos: [{ path: '.' }, { path: 'infra' }] } : undefined,
    documents,
    mcpFormat: harness => (harness === 'codex' ? 'toml' : 'json'),
    store: {
      read: async () => state,
      write: async file => {
        writes.push(file);
        state = file;
      },
    },
    items: () => ITEMS,
    layered: async runtime => (runtime === 'codex-work' ? new Set(['aws', 'claude-only']) : new Set()),
    ferrets: { get: async id => (id === 'f1' ? FERRET : undefined) },
    ...overrides,
  });
  return { catalog, writes, state: () => state };
}

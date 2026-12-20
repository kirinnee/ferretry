/**
 * Where the MCP first run's scan gets its servers (step 1), pure: MCP's inventory, one row per declaration the machine's
 * harnesses and repositories make. MCP's own rows (`ferretry`, `component`) are already Ferretry's, so the first run does not list
 * them. The inventory carries a program without its arguments and no environment, so a key is not seen here; the
 * Claude Code / Codex host import (Runtimes, the only plugin that may read a harness home) files those keys.
 */
import type { McpInventory, McpInventoryServer } from '@ferretry/plugin-mcp/contract';
import type { McpScanView } from '../../contract/index.ts';
import { type FoundServer, listServers } from './mcp-list.ts';

/** The harness's own file for a user-scope server, as the person knows it. */
const USER_FILE: Readonly<Record<string, string>> = { 'claude-code': '~/.claude.json', codex: '~/.codex/config.toml' };

/** One inventory row as a found server, or `undefined` when it is already Ferretry's own. */
export function foundFromInventory(server: McpInventoryServer): FoundServer | undefined {
  if (server.scope === 'ferretry' || server.scope === 'component') return undefined;
  const repo = server.project?.name ?? server.project?.root;
  const inRepo = server.scope === 'project';
  const file = server.source ?? (inRepo ? '.mcp.json' : (USER_FILE[server.harness] ?? server.harness));
  const where = {
    harness: inRepo ? 'repo' : server.harness,
    file,
    scope: inRepo ? ('repo' as const) : ('harness' as const),
    ...(repo === undefined ? {} : { repo }),
  };
  // Only the program or the address is known: the name keeps two `npx` servers apart.
  return server.transport === 'stdio'
    ? { name: server.name, command: server.target, identity: `${server.target}\u0000${server.name}`, where }
    : { name: server.name, url: server.target, where };
}

/** The scan's answer from the inventory (`undefined`: MCP is not running, so it says so instead of listing nothing). */
export function scanFromInventory(inventory: McpInventory | undefined): McpScanView {
  if (inventory === undefined) {
    return { rows: [], problems: ['MCP is turned off on this machine, so its servers cannot be listed.'] };
  }
  const found = inventory.servers.flatMap(server => {
    const one = foundFromInventory(server);
    return one === undefined ? [] : [one];
  });
  return {
    rows: [...listServers(found)],
    problems: inventory.problems.map(problem => `${problem.source}: ${problem.message}`.slice(0, 512)),
  };
}

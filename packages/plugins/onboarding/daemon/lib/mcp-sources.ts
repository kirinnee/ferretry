/**
 * Where the MCP first run's scan gets its servers (step 1), pure: MCP's inventory, one row per declaration the machine's
 * harnesses and repositories make. MCP's own rows (`ferretry`, `component`) are already Ferretry's, so the first run does not list
 * them. The inventory carries a program without its arguments and no environment, so a key is not seen here; the
 * Claude Code / Codex host import (Runtimes, the only plugin that may read a harness home) files those keys.
 */
import type { McpInventory, McpInventoryServer } from '@ferretry/plugin-mcp/contract';
import {
  MCP_SCAN_LIMITS as LIMIT,
  McpFoundWhereSchema,
  McpListRowSchema,
  type McpScanView,
} from '../../contract/index.ts';
import { type FoundServer, listServers } from './mcp-list.ts';

/** The harness's own file for a user-scope server, as the person knows it. */
const USER_FILE: Readonly<Record<string, string>> = { 'claude-code': '~/.claude.json', codex: '~/.codex/config.toml' };

/** One inventory row as a found server, or `undefined` when it is already Ferretry's own. */
export function foundFromInventory(server: McpInventoryServer): FoundServer | undefined {
  if (server.scope === 'ferretry' || server.scope === 'component') return undefined;
  const repo = server.project?.name ?? server.project?.root;
  const inRepo = server.scope === 'project';
  const file = server.source || (inRepo ? '.mcp.json' : (USER_FILE[server.harness] ?? server.harness));
  const where = {
    harness: inRepo ? 'repo' : server.harness,
    file,
    scope: inRepo ? ('repo' as const) : ('harness' as const),
    ...(repo === undefined ? {} : { repo }),
  };
  // MCP matches definitions before redacting them. A row without that identity stays separate by its source id;
  // a displayed program or origin cannot tell two definitions apart.
  const identity = server.definitionId ?? server.id;
  return server.transport === 'stdio'
    ? { name: server.name, command: server.target, identity, where }
    : { name: server.name, url: server.target, identity, where };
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
  return boundScan({
    rows: [...listServers(found)],
    problems: inventory.problems.map(problem => `${problem.source}: ${problem.message}`),
  });
}

/** Keep a large valid inventory readable, with a reserved problem slot for the disclosure. */
export function boundScan(view: McpScanView): McpScanView {
  let limited = false;
  const take = <T>(values: readonly T[], max: number): T[] => {
    if (values.length > max) limited = true;
    return values.slice(0, max);
  };
  const display = (value: string, max: number, empty: string): string => {
    if (value.length === 0) {
      limited = true;
      return empty;
    }
    if (value.length > max) limited = true;
    return value.slice(0, max);
  };
  const rows = take(view.rows, LIMIT.rows).flatMap(row => {
    const foundIn = take(row.foundIn, LIMIT.locations).flatMap(where => {
      const parsed = McpFoundWhereSchema.safeParse({
        ...where,
        harness: display(where.harness, LIMIT.harness, 'unknown'),
        file: display(where.file, LIMIT.file, 'Unspecified source'),
        ...(where.repo === undefined ? {} : { repo: display(where.repo, LIMIT.repo, 'Unnamed repository') }),
      });
      if (parsed.success) return [parsed.data];
      limited = true;
      return [];
    });
    const parsed = McpListRowSchema.safeParse({
      ...row,
      // An opaque id is kept whole. If it is invalid, omit the row rather than change its identity.
      name: display(row.name, LIMIT.name, 'Unnamed server'),
      otherNames: take(row.otherNames, LIMIT.aliases).map(name => display(name, LIMIT.name, 'Unnamed server')),
      target: display(row.target, LIMIT.target, 'Unspecified target'),
      keyNames: take(row.keyNames, LIMIT.keys).map(name => display(name, LIMIT.name, 'Unnamed key')),
      foundIn,
    });
    if (parsed.success) return [parsed.data];
    limited = true;
    return [];
  });
  const problems = take(view.problems, LIMIT.problems).map(problem =>
    display(problem, LIMIT.sentence, 'Unspecified problem'),
  );
  if (limited) {
    problems.splice(LIMIT.problems - 1);
    problems.push(
      'Some scan results were omitted or shortened to fit display limits; the remaining servers are listed.',
    );
  }
  return { rows, problems };
}

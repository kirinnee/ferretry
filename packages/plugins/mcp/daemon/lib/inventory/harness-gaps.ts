import type { McpInventoryProblem } from '../../../contract/index.ts';

/**
 * What a harness reads of its OWN beyond the merged catalog and that Ferretry cannot switch off (docs/mcp-scopes.md › The
 * harness's own lists, off). Claude Code (`--strict-mcp-config`) and Codex (one pinned file) are not here: they switch theirs
 * off. Every other harness is handed the catalog in its own private home, so its USER-level lists are already Ferretry's;
 * what stays is what the harness reads from the folder it works in, and each sentence says whether that was measured.
 * A ferret's MCP panel shows the sentence for its harness, so nobody reads "only the catalog" where it is not true.
 */
const GAPS: Readonly<Record<string, McpInventoryProblem>> = {
  opencode: {
    source: 'OpenCode',
    message:
      'OpenCode also merges the `mcp` of `opencode.json`, `opencode.jsonc` and a `.opencode/` directory in the ferret’s folder and parent folders up to the repository root over the catalog, and no setting turns that off (documented, not measured here), so a server a repository lists there starts without being approved.',
  },
  copilot: {
    source: 'Copilot',
    message:
      'Copilot also starts the folder’s own `.mcp.json` and `.github/mcp.json` servers once the folder is trusted (documented, not measured here); Ferretry cannot switch those folder lists off.',
  },
  kiro: {
    source: 'Kiro',
    message:
      'Kiro also runs the folder’s own `.kiro/settings/mcp.json` servers: its ACP launch trusts the folder, and no setting turns workspace servers off (measured: only `--trust-workspace` decides the prompt), so a repository server starts without being approved.',
  },
  antigravity: {
    source: 'Antigravity',
    message:
      'Antigravity reads MCP servers from the ferret’s private `mcp_config.json` only; a plugin a repository installs under `.agents/plugins` may bring its own, and Ferretry does not read or switch those off (not measured).',
  },
};

/** The declared gap of a ferret's harness, or `undefined` when its own lists are off (or the harness is not one of those above). */
export const mcpGapOf = (harness: string, runner?: string): McpInventoryProblem | undefined =>
  harness === 'kiro' && runner !== 'acp' ? undefined : GAPS[harness];

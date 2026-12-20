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
      'OpenCode also merges the `mcp` of `opencode.json` and `opencode.jsonc`, and `.opencode/opencode.json` and `.opencode/opencode.jsonc`, in the ferret’s folder and its parent folders up to the filesystem root (a file above the repository counts too) over the catalog, and no setting turns that off (documented, pinned OpenCode 2.4.5; not measured here), so a server one of them lists starts without being approved.',
  },
  copilot: {
    source: 'Copilot',
    message:
      'Copilot also starts the folder’s own `.mcp.json` and `.github/mcp.json` servers once the folder is trusted (documented, not measured here); Ferretry cannot switch those folder lists off.',
  },
  antigravity: {
    source: 'Antigravity',
    message:
      'Antigravity reads MCP servers from the ferret’s private `mcp_config.json` only; a plugin a repository installs under `.agents/plugins` may bring its own, and Ferretry does not read or switch those off (not measured).',
  },
};

/** Kiro loads the folder's `.kiro/settings/mcp.json` once the folder is trusted and Ferretry cannot switch that off; the repository-files launch gate (docs/repo-trust.md) still holds the launch until the owner approves those definitions. */
const KIRO_TRUSTED: McpInventoryProblem = {
  source: 'Kiro',
  message:
    'Kiro also runs the folder’s own `.kiro/settings/mcp.json` servers: this ferret’s launch trusts the folder (its ACP route, or `--trust-workspace` while Kiro’s `trustWorkspace` setting is on), and no setting turns workspace servers off, but the required repository-files launch gate checks those server definitions first, so a repository server starts only after you approve the repository files.',
};

/** A `kiro-cli chat` launch without `--trust-workspace`: Ferretry cannot see the trust Kiro saved from an interactive session. */
const KIRO_IF_TRUSTED: McpInventoryProblem = {
  source: 'Kiro',
  message:
    'Kiro starts the folder’s own `.kiro/settings/mcp.json` servers too if this folder was trusted in an interactive Kiro session (Ferretry cannot see that saved trust and cannot switch it off), but the required repository-files launch gate checks those server definitions first, on every route, so a repository server starts only after you approve the repository files.',
};

/**
 * The declared gap of a ferret's harness, or `undefined` when its own lists are off (or the harness is not one of those above).
 * Kiro: the ACP route and a chat launched with `trustWorkspace` on always trust the folder; any other chat launch does only if
 * the folder was trusted before, which is said as a condition.
 */
export const mcpGapOf = (harness: string, runner?: string, trustsWorkspace = false): McpInventoryProblem | undefined =>
  harness === 'kiro' ? (runner === 'acp' || trustsWorkspace ? KIRO_TRUSTED : KIRO_IF_TRUSTED) : GAPS[harness];

/**
 * The MCP first run's wire shapes (registry design, MCP page › First run › Onboarding; decided 16 Dec by the owner):
 * six steps, **scan → list → pick → import keys → sign in → test**.
 *
 * Nothing here holds a secret VALUE. A row names the environment variables that hold a key and the files a key still sits in;
 * the value stays in the daemon's memory for the one import and goes straight to the secret store (docs/secrets.md: use, never read).
 */
import { z } from 'zod';

/** Where a server was found: one file of one harness (or of one repo) on this machine. */
export const McpFoundWhereSchema = z.strictObject({
  /** The harness whose list it is (`claude-code`, `codex`, …), or `repo` for a file committed in a repository. */
  harness: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/u),
  /** The file as the person knows it: `~/.claude.json`, `infra/.mcp.json`. Never an absolute path under another user's home. */
  file: z.string().min(1).max(512),
  /** `harness`: the harness's own setup on this machine. `repo`: a file in a repository. */
  scope: z.enum(['harness', 'repo']),
  /** The repository's name, for a `repo` file. */
  repo: z.string().min(1).max(256).optional(),
  /** A key (a value that looks like one) sits in this file right now. The list says so after the import: "Key also in ~/.claude.json". */
  keyInFile: z.boolean(),
});
export type McpFoundWhere = z.infer<typeof McpFoundWhereSchema>;

/** Where a picked server lands: for every ferret on the machine, for this person's project only, or left in its repo's file. */
export const McpLayerSchema = z.enum(['global', 'personal', 'repo']);
export type McpLayer = z.infer<typeof McpLayerSchema>;

/** One row of the deduped list (step 2). */
export const McpListRowSchema = z.strictObject({
  /** Stable for this server across scans: the name's slug and a short digest of the address or command. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/u),
  /** The name the first source gave it. */
  name: z.string().min(1).max(256),
  /** Other names the same address or command is known by (one entry, many names). */
  otherNames: z.array(z.string().min(1).max(256)).max(32),
  kind: z.enum(['command', 'address']),
  /** The program or the web address only. Arguments, environment and headers never leave the daemon. */
  target: z.string().min(1).max(2048),
  foundIn: z.array(McpFoundWhereSchema).min(1).max(64),
  /** Names of the variables or headers that hold a key. */
  keyNames: z.array(z.string().min(1).max(256)).max(64),
  /** Where the pick lands unless the person says otherwise: a server only a repo file has stays in the repo. */
  suggestedLayer: McpLayerSchema,
});
export type McpListRow = z.infer<typeof McpListRowSchema>;

/** The answer to the scan (steps 1 and 2). */
export const McpScanViewSchema = z.strictObject({
  rows: z.array(McpListRowSchema).max(1000),
  /** Sources that could not be read, one sentence each, so a missing list is never a silent gap. */
  problems: z.array(z.string().min(1).max(512)).max(100),
});
export type McpScanView = z.infer<typeof McpScanViewSchema>;

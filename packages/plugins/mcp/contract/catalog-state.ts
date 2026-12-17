/**
 * `state/mcp/catalog.json`: what a person decided about the merged MCP catalog (docs/mcp-scopes.md › The merged catalog).
 * No secret and no definition: only names, switch values and digests.
 *
 * - `trust`: a repository server the person approved, as `<repository root>\n<name>` → the SHA-256 of its definition at
 *   that moment. A definition that reads differently now is not approved any more (it asks again).
 * - `projects` / `ferrets`: the on/off switches, by project root and by ferret id, each a map of the row's switch key
 *   (`global/<name>`, `personal/<name>`, `repo/<repository>/<name>`) to `true` (on) or `false` (off). A ferret's own
 *   switch outranks its project's; a key nobody set is on.
 */
import { z } from 'zod';

const Switches = z.record(z.string().min(1).max(1024), z.boolean());

export const McpCatalogStateFileSchema = z.strictObject({
  format: z.literal(1),
  trust: z.record(z.string().min(1).max(8192), z.string().regex(/^[0-9a-f]{64}$/u)),
  projects: z.record(z.string().min(1).max(4096), Switches),
  ferrets: z.record(z.string().min(1).max(256), Switches),
});
export type McpCatalogStateFile = z.infer<typeof McpCatalogStateFileSchema>;

export const EMPTY_MCP_CATALOG_STATE: McpCatalogStateFile = { format: 1, trust: {}, projects: {}, ferrets: {} };

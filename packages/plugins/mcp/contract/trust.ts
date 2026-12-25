/**
 * `config/mcp-trust.yaml`: the GitHub organizations whose every repository the person trusts (docs/mcp-scopes.md › Trust
 * scopes): a server approved in one of them is good in all of them. Human-editable; ADDING an organization widens where an
 * approval is good, so it is a loosening and waits for the owner. Removing one tightens and applies at once.
 *
 * (It is a file of its own and not `config/mcp/trusted-orgs.yaml`: every file under `config/mcp/` is one MCP server.)
 */
import { defineConfig, type Loosens } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { configDef } from './config-def.ts';

/** A GitHub user or organization name: letters, digits and single hyphens, at most 39 characters. */
export const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u;

export const McpTrustConfigSchema = z.strictObject({
  orgs: z
    .array(z.string().regex(GITHUB_OWNER, 'a GitHub organization name: letters, digits and hyphens'))
    .max(256)
    .optional(),
});
export type McpTrustConfig = z.infer<typeof McpTrustConfigSchema>;

/**
 * The sentence the kernel holds an organization's addition under: what widened, by name (the held list is told apart by it).
 * It says ALL of what the yes does: EVERY FOLDER whose GitHub remote names the organization, now or later (the remote is read as
 * written in the folder, never checked against GitHub: a ferret can write one with a single git command, which is why the sentence
 * says "folder" and not "repository"), may run the servers approved in one of them AND load its own skills, agents and commands into
 * Claude ferrets (a command can run shell lines, a skill can allow tools without asking), because "covered by an approval" is
 * "trusted" for both.
 */
export const orgLoosening = (org: string): string =>
  `every folder whose GitHub remote names the organization ${org}, now and later, may run the MCP servers approved in one of them and load its own skills, agents and commands into Claude ferrets`;

/**
 * The sentence an addition was held under BEFORE it said all of this. A change that was already waiting when a build with the
 * new words opened the home still carries it, and still means the same organization: it is recognised, never lost.
 */
export const orgLooseningBefore = (org: string): string =>
  `every repository of the GitHub organization ${org} may now run the MCP servers approved in one of them`;

export const mcpTrustLoosens: Loosens<McpTrustConfig> = (before, after) => {
  const was = new Set((before?.orgs ?? []).map(org => org.toLowerCase()));
  return (after?.orgs ?? []).filter(org => !was.has(org.toLowerCase())).map(orgLoosening);
};

/** The typed declaration (what the daemon reads and writes through); `MCP_TRUST_CONFIG` is the same widened for the manifest. */
export const MCP_TRUST_FILE = defineConfig({
  file: 'mcp-trust.yaml',
  schema: McpTrustConfigSchema,
  axis: 'configure',
  loosens: mcpTrustLoosens,
});
export const MCP_TRUST_CONFIG = configDef(MCP_TRUST_FILE);

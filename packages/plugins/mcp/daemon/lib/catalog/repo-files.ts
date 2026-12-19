/**
 * Whether a repository server is PLACE-ONLY (docs/mcp-scopes.md › Trust scopes › What rides). Pure.
 *
 * An approval is of one definition, but a program that starts with the repository as its working folder reads that folder: its
 * files change what it does (`node_modules/.bin`, `.npmrc`, `bunfig.toml`, `uv.toml`, a `-u 1` that names a file, a Codex `cwd`).
 * Measured, no argument or environment rule can prove such a program safe, so there is no rule: ONLY an address server (`url`)
 * rides. Every stdio server — a package runner (`npx`, `bunx`, `uvx`, …) or a host binary alike — is place-only: approved for the one
 * place it was approved (this checkout, this branch) and asking again anywhere else. A `headersHelper` is a command run in the
 * folder, so an address server that has one is place-only too. The neutral-folder launch that lets stdio servers ride is a later
 * change; until then the code never judges what is safe, it only lets an address ride.
 */
import type { McpDeclaration } from '../inventory/declarations.ts';

/** Whether this server is place-only: it runs a program in the repository folder (or is not one address and nothing else). */
export const isPlaceOnly = (declaration: McpDeclaration): boolean =>
  declaration.transport === 'stdio' || declaration.headersHelper !== undefined;

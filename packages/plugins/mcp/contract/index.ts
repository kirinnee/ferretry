/**
 * @ferretry/plugin-mcp/contract — wire schemas, port + token, events, state and config declarations, words, audit kinds.
 * MCP owns the `mcp` item kind (§4.9): servers as inert data, their sign-ins (tokens sealed in the Vault, by name) and
 * the inventory of every server a ferret sees. It takes `launch.parts` and offers nothing but a read port.
 */
import type { Word } from '@ferretry/kernel/contract';
import { defineConfig, defineEvent, definePort, defineState, neverLoosens } from '@ferretry/kernel/contract';
import { defineSealedDocument } from '@ferretry/core-vault/contract';
import { ITEM_NAME_PATTERN } from '@ferretry/std';
import { z } from 'zod';
import type { McpScreenUse, McpScreenDecision } from './screens.ts';
import { mcpItemAgentHeld } from './agent-hold.ts';
import { configDef } from './config-def.ts';
import { McpCatalogStateFileSchema } from './catalog-state.ts';
import { McpOAuthStateFileSchema } from './oauth-state.ts';
import { type McpWrappersConfig, McpWrappersConfigSchema } from './wrapper.ts';
import {
  type McpCheckResult,
  type McpInventory,
  type McpOAuthConnection,
  McpInventoryFileSchema,
  McpItemSchema,
} from './wire.ts';

export * from './adopt.ts';
export * from './agent-hold.ts';
export * from './catalog-state.ts';
export * from './evening.ts';
export * from './harness-trust.ts';
export * from './oauth-state.ts';
export * from './repo-files.ts';
export * from './rules.ts';
export * from './sign-in-asks.ts';
export * from './token-bindings.ts';
export * from './slots.ts';
export * from './screens.ts';
export * from './tail-wrapper.ts';
export * from './token.ts';
export * from './trust.ts';
export * from './trust-wire.ts';
export * from './wire.ts';
export * from './wrapper.ts';

export const MCP = 'mcp' as const;

export const MCP_WORDS: readonly Word[] = [{ word: 'MCP server', means: 'a program that gives a ferret more tools' }];

// ─── port ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What others and the app may read. The servers themselves reach a ferret through Ferrets' `launch.parts` hook. */
export interface McpApi {
  /** The harness must ask before serving exact bytes or running a screen's call. Missing means no screen. */
  allowScreen?(use: McpScreenUse): Promise<McpScreenDecision>;
  /** Every server one ferret sees (with `ferret`), or the whole machine. */
  inventory(ferret?: string): Promise<McpInventory>;
  /** Connect to one server from an inventory and list its tools. Can start a command, so it is governed as running one. */
  check(id: string, ferret?: string): Promise<McpCheckResult>;
  /** Where each sign-in stands. Never a token, only names and expiries. */
  connections(): Promise<readonly McpOAuthConnection[]>;
}
export const McpPort = definePort<McpApi>('mcp');

/** Read models others may call (`manifest.data.readModels`). */
export const MCP_READ_MODELS = ['inventory', 'check', 'connections'] as const;

// ─── events ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A sign-in was finished, ended or removed (after its write). The component name only. */
export const McpSignInChanged = defineEvent(
  'mcp.sign-in-changed',
  z.strictObject({ component: z.string().min(1).max(256) }),
);

/** A server was added for a ferret (project file or login). The server's NAME only, never its command or environment (G179). */
export const McpServerAdded = defineEvent(
  'mcp.server-added',
  z.strictObject({ name: z.string().min(1), scope: z.enum(['project', 'login', 'machine']) }),
);

// ─── state (§9.2) ────────────────────────────────────────────────────────────────────────────────────────────────

export const MCP_INVENTORY_STATE = defineState({
  name: 'inventory',
  path: 'inventory.json',
  store: 'json',
  format: 1,
  schema: McpInventoryFileSchema,
});

/** Sign-in facts that are not secret: issuer, endpoints, client id, expiry (never a token). */
export const MCP_OAUTH_STATE = defineState({
  name: 'oauth',
  path: 'oauth.json',
  store: 'json',
  format: 1,
  schema: McpOAuthStateFileSchema,
});

/** What a person decided about the merged catalog: which repository servers they approved, and every on/off switch. */
export const MCP_CATALOG_STATE = defineState({
  name: 'catalog',
  path: 'catalog.json',
  store: 'json',
  format: 1,
  maxBytes: 1024 * 1024,
  schema: McpCatalogStateFileSchema,
});

/**
 * `state/mcp/oauth-secrets.json`: today's `state/mcp-oauth-secrets.json` — the refresh tokens and registered client
 * secrets, sealed under the Vault's key (vault-shaped: the name is the AAD, entries stamped). `store: 'secret'`, so
 * the kernel never parses it and a move carries it byte for byte (spine D16). Only the sign-in service opens it,
 * through the Vault's sealed-document port, to send a value to the provider that issued it. No route lists it, `use`
 * cannot spend it and `${secret:…}` cannot resolve it (S8, S174).
 */
export const MCP_OAUTH_SECRETS = defineSealedDocument({ name: 'oauth-secrets', path: 'oauth-secrets.json' });

/** Pinned payloads (§4.9): a package with its integrity hash, fetched once and run from here. Opaque to the kernel. */
export const MCP_PAYLOADS_STATE = defineState({ name: 'payloads', path: 'payloads/*', store: 'opaque', format: 1 });

// ─── config (§9.2, §7.2) ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * `config/mcp/<name>.yaml`. An edit loosens nothing the OWNER's own ways in need asked (`loosens: neverLoosens`: the app's
 * MCP page, `fy mcp add`, an import and a catalogue install write on the owner's behalf, and a passkey on each would be a
 * new prompt). It does start a program in every ferret that uses the server, so an AGENT's add or change, and a text that
 * reached the disk unacknowledged, is HELD for the owner (`heldForAgents`: `mcpItemAgentHeld`). Every add or change waits; removing a server is the one change that passes.
 */
export const MCP_CONFIG = configDef(
  defineConfig({
    collection: 'mcp',
    name: ITEM_NAME_PATTERN,
    schema: McpItemSchema,
    axis: 'configure',
    loosens: neverLoosens,
    heldForAgents: mcpItemAgentHeld,
    // A server entry names the secrets its environment and its hand-registered client are made from.
    credentialRecords: true,
    originKey: true,
  }),
);

// ─── audit kinds (Gate's log; today's `fleet.configured` with `action`/`scope` detail) ──────────────────────────────

/** Names and flow ids only, never an address or a token. */
export const MCP_AUDIT = {
  signIn: 'fleet.configured:mcp-sign-in',
  signInFinish: 'fleet.configured:mcp-sign-in-finish',
  signInCancel: 'fleet.configured:mcp-sign-in-cancel',
  signOut: 'fleet.configured:mcp-sign-out',
  /** "Refresh" on the Sign-ins list: a renewal now, no browser. The server's name only. */
  refresh: 'fleet.configured:mcp-refresh',
  /** `scope: 'project'`: the repo's `.mcp.json`. The session and the server's NAME, never its command, address or environment (G179). */
  addProject: 'fleet.configured:mcp-add-project',
  /** `scope: 'login'`: a component appended to the runtime's profile. */
  addLogin: 'fleet.configured:mcp-add-login',
  /** One repository server approved (its definition's digest kept in `state/mcp/catalog.json`): the server's name and the repository, never its command. */
  approveProject: 'fleet.configured:mcp-approve-project',
  /** A repository's harness files approved (hooks, env, status line, helpers, rules): the repository and the digest, never a command. */
  approveRepoFiles: 'fleet.configured:mcp-approve-repo-files',
  /** An approval narrowed to a smaller scope, or taken back: the approval's id and scope, never a command. */
  trustChange: 'fleet.configured:mcp-trust-change',
  /** `scope: 'machine'`: an item on for every ferret. The server's NAME only. */
  addMachine: 'fleet.configured:mcp-add-machine',
  /** A repository server's on/off switch for one ferret or one project: the row's name and which switch, never its command. */
  switchServer: 'fleet.configured:mcp-switch',
} as const;

/** The hosts a wrapper binds that only this machine can reach. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * `config/mcp-wrappers.yaml`: where the per-server wrappers listen (`host`, `port`) and, when a ferret reaches them by
 * another name, `advertise`. The default is loopback with a port the system picks. Listening beyond loopback lets
 * another machine's ferret reach a wrapper, and a wrapper's only gate is the ferret's credential in the address, so
 * choosing it is held for the owner like any other loosening. `enabled: false` (the off switch) is a loosening too.
 */
export const MCP_WRAPPER_CONFIG = defineConfig({
  file: 'mcp-wrappers.yaml',
  schema: McpWrappersConfigSchema,
  axis: 'configure',
  loosens: (before: McpWrappersConfig | undefined, after: McpWrappersConfig): readonly string[] => [
    ...(!LOOPBACK_HOSTS.has(after.host) && after.host !== (before?.host ?? '127.0.0.1')
      ? ['MCP server wrappers can be reached from other machines.']
      : []),
    ...(after.enabled === false && (before?.enabled ?? true)
      ? ['Signed-in MCP servers reach new ferrets as a token in their environment again, not through a wrapper.']
      : []),
  ],
});

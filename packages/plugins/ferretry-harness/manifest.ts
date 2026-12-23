import { McpPort } from '@ferretry/plugin-mcp/contract';
import { definePlugin, route } from '@ferretry/kernel/manifest';
import { type ConfigDef, policyRef } from '@ferretry/kernel/contract';
import { FerretsPort, Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { AcpPort } from '@ferretry/plugin-acp/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import {
  APP_CALL_ROUTE,
  APP_GET_ROUTE,
  FERRETRY_APP_CALLED_AUDIT,
  FERRETRY_HARNESS,
  FERRETRY_HARNESS_CONFIG,
  FERRETRY_HARNESS_HOMES,
  HARNESS_KEYS,
} from './contract/index.ts';

/**
 * Ferretry's own coding agent, built into `fy`: `fy acp` runs it as an ACP agent over stdio, so the ACP runner starts one child
 * per ferret exactly as it does for dsh. One plugin, two harness keys: `ferretry-free` (a port of Freehand: one bash tool, the
 * model manages its own context) and `ferretry-strict` (a port of OpenCode: a fixed tool set, reminders, auto-compaction). Both
 * spend API-key, proxy and endpoint logins through the Vault (use, never read); a Claude Pro or Max sign-in is refused. The agent
 * is an MCP client and an MCP Apps host: the two routes below serve an app's HTML (hash-checked) and relay an app's request
 * the person approved. Nothing is installed: the harness is always found, as built in.
 *
 * Everything the later pull requests need is declared here up front (kinds, hooks, uses, roots, routes, dependencies), so they
 * edit no manifest. It opens no port and starts only what the ACP runner starts from the command the harness composes.
 */
const PERSON = { minimum: 'operator', caller: 'person', noStore: true } as const;
const FLEET_USE = { capability: { capability: policyRef('capability', 'fleet'), axis: 'use' } } as const;

export default definePlugin({
  id: FERRETRY_HARNESS,
  title: 'Ferretry harness',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  kinds: ['harness'],
  uses: { logins: LoginsPort, acp: AcpPort, ferrets: FerretsPort, mcp: McpPort },
  data: { config: [FERRETRY_HARNESS_CONFIG as ConfigDef], state: [FERRETRY_HARNESS_HOMES] },
  hooks: {
    takes: [
      { hook: Harnesses, key: HARNESS_KEYS.free },
      { hook: Harnesses, key: HARNESS_KEYS.strict },
      { hook: StartDecide },
    ],
  },
  actions: {
    routes: [
      // The stored HTML of an MCP App a ferret's tool produced, hash re-checked on read; the frame that draws it holds no credential.
      route(APP_GET_ROUTE, {
        ...PERSON,
        ...FLEET_USE,
        audit: { skip: 'a read of one stored app file' },
        guard: { none: 'serves stored app bytes as data; no pane or vault text' },
      }),
      // An app's request the person approved in the consent sheet: runner → agent `_ferretry/app_call` → MCP server.
      route(APP_CALL_ROUTE, {
        ...PERSON,
        ...FLEET_USE,
        audit: { record: FERRETRY_APP_CALLED_AUDIT },
        guard: 'secrets',
        // NOT naturally idempotent: a repeat would run the MCP tool a second time. The kernel keeps a receipt for the (caller, route,
        // request id) key (CORE-6b): a repeat of the same id is answered from it and never reaches the agent again, and after a crash
        // between the call and its answer a repeat is `409 outcome_unknown`. The client then reads the audit log, whose
        // `ferretry-harness.app-called` row (names only) is the one durable trace that this ferret's call was made, instead of sending
        // a new id. The client must send `x-fy-request-id` (an idempotent route refuses a call without one).
        idempotent: { via: 'kernel', reconcile: 'GET /v1/audit' },
      }),
    ],
  },
  permissions: {
    roots: ['agent-homes'],
    spawn: [],
    secrets: [],
    network: [],
    which: true,
    checkDirectory: true,
    updateHost: true,
  },
});

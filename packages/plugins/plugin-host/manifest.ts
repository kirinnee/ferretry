import { GatePort } from '@ferretry/core-gate/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { RegistryParts } from '@ferretry/plugin-registry/contract';
import { ADDED_HOOK_ROUTES, ADDED_HOOK_TOOLS } from './manifest/added-hooks.ts';
import { definePlugin, route, panel, verb } from '@ferretry/kernel/manifest';
import {
  CONFIGURE_FLEET,
  GUARD_LOGS,
  GUARD_NONE,
  GUARD_PROXY,
  PLUGIN_AUDIT,
  PluginListChanged,
  PLUGIN_APPROVED,
  PLUGIN_HOLDS,
  PLUGIN_REGISTRY_ORIGINS,
  SKIP_PROXY,
  SKIP_READ,
  SKIP_STARTER,
  USE_FLEET,
} from './contract/index.ts';

/** The list reads: any credential this daemon issued, before the unlock, because the app reads it on connect. */
const LIST = {
  minimum: 'authenticated',
  caller: 'any',
  unlockExempt: true,
  noStore: true,
  audit: SKIP_READ,
  guard: GUARD_NONE,
} as const;

/** A call to an approved added plugin's own route: a person's, behind the same sign-in and unlock as any other. */
const proxied = {
  minimum: 'operator',
  caller: 'person',
  noStore: true,
  audit: SKIP_PROXY,
  guard: GUARD_PROXY,
} as const;

/** What the owner decides and what shows the plugin's own source: a person's, behind the configure step-up. */
const decision = {
  minimum: 'operator',
  caller: 'person',
  capability: CONFIGURE_FLEET,
  noStore: true,
  guard: GUARD_NONE,
} as const;

/**
 * Plugin Host (docs/code-plugins.md): runs the plugins an owner ADDS, beside the ones built in. An added plugin is a
 * folder (`$FY_HOME/plugins/<id>/`: `manifest.ts`, a daemon half, a client half) that an owner or a ferret edits; what runs is
 * only ever a copy of it the owner approved, stored by the hash of its files. Its daemon half is its own process; its client
 * half is one built JavaScript file the app fetches from this daemon by hash.
 *
 * APPROVAL. A save raises one agenda ask (what changed, the hook points, the full diff). The owner's yes is
 * `POST /v1/plugins/added/:id/approve` with the hash they read: a person's act (`caller: 'person'`, so a ferret is refused
 * before any handler runs) behind `fleet.configure`, and ALWAYS a fresh `approve-plugin` passkey bound to the plugin and the hash,
 * asked of every caller whatever the unlock settings (owner ruling 2026-12-17) — see `contract/policy.ts`.
 *
 * THE LIST. `GET /v1/plugins/list` is one list for built-in and added plugins, signed by the daemon's identity. It is not
 * `GET /v1/plugins`: that is the kernel's own contract-hash inventory, which every client's guard reads.
 *
 * ROUTES OF ADDED PLUGINS. The kernel's route table is fixed at boot, so an added plugin's routes cannot be added to it. The
 * five `/v1/:pluginId/*rest` routes below take every call no built-in route answers; a call is sent to an added plugin only
 * when the approved manifest declared that exact route, and is governed by THESE descriptors (a person, `operator`), never by
 * the plugin's own: a declared GAP, in docs/code-plugins.md.
 */
export default definePlugin({
  id: 'plugin-host',
  title: 'Plugin Host',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command', 'view'],

  needs: { gate: GatePort, asks: AsksPortV2 },
  hooks: { takes: [{ hook: RegistryParts, key: 'plugin' }] },

  actions: {
    agentTools: ADDED_HOOK_TOOLS,
    routes: [
      ...ADDED_HOOK_ROUTES,
      route('GET /v1/plugins/list', LIST),
      // Not `noStore`: the answer is addressed by its own hash, so it never changes and the route says so (immutable).
      route('GET /v1/plugins/:id/client/:file', { ...LIST, noStore: false }),
      route('GET /v1/plugins/added', {
        minimum: 'operator',
        caller: 'any',
        capability: USE_FLEET,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/plugins/added', {
        minimum: 'operator',
        caller: 'any',
        capability: CONFIGURE_FLEET,
        noStore: true,
        audit: SKIP_STARTER,
        guard: GUARD_NONE,
        naturallyIdempotent:
          'a second request for the same id finds the folder and refuses with 409; nothing is written twice',
      }),
      route('GET /v1/plugins/added/:id', {
        minimum: 'operator',
        caller: 'any',
        capability: USE_FLEET,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/plugins/added/:id/review', { ...decision, audit: SKIP_READ }),
      route('GET /v1/plugins/added/:id/logs', { ...decision, audit: SKIP_READ, guard: GUARD_LOGS }),
      route('POST /v1/plugins/added/:id/approve', {
        ...decision,
        audit: { record: PLUGIN_AUDIT.approved },
        naturallyIdempotent: 'a second approval of the same hash finds it already approved and refuses with 409',
      }),
      route('POST /v1/plugins/added/:id/reject', {
        ...decision,
        audit: { record: PLUGIN_AUDIT.rejected },
        naturallyIdempotent: 'a second rejection of the same hash finds nothing waiting and refuses with 409',
      }),
      route('DELETE /v1/plugins/added/:id', {
        ...decision,
        audit: { record: PLUGIN_AUDIT.removed },
        naturallyIdempotent: 'removing a plugin that is gone answers 404; nothing is removed twice',
      }),
      route('GET /v1/:pluginId/*rest', { ...proxied, capability: USE_FLEET }),
      route('POST /v1/:pluginId/*rest', { ...proxied, capability: CONFIGURE_FLEET }),
      route('PUT /v1/:pluginId/*rest', { ...proxied, capability: CONFIGURE_FLEET }),
      route('PATCH /v1/:pluginId/*rest', { ...proxied, capability: CONFIGURE_FLEET }),
      route('DELETE /v1/:pluginId/*rest', { ...proxied, capability: CONFIGURE_FLEET }),
    ],
    cli: [
      verb('plugin new', {
        summary: 'write a starter folder for a plugin of your own (it runs nothing until you approve it)',
        args: [{ name: 'id', help: 'the plugin’s id: kebab-case, at most 40 characters' }],
        options: [
          { flag: '--daemon', help: 'a daemon half only' },
          { flag: '--client', help: 'a client half only' },
          { flag: '--both', help: 'both halves (the default)' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('plugin ls', {
        summary: 'list the plugins you added: state, version and what waits for your yes',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('plugin inspect', {
        summary: 'show one added plugin: who wrote it, where it hooks in and its last error',
        args: [{ name: 'id', help: 'the plugin’s id' }],
        options: [
          { flag: '--diff', help: 'print the full diff of the version now waiting for your yes' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('plugin logs', {
        summary: 'print what an added plugin has written (both halves)',
        args: [{ name: 'id', help: 'the plugin’s id' }],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('plugin rm', {
        summary: 'stop an added plugin and delete its folder and its approval',
        args: [{ name: 'id', help: 'the plugin’s id' }],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
    ],
  },

  ui: {
    // Settings › General › Plugins is the kernel's one page; the two panels below are this plugin's parts of it (the Machine tab it
    // had is gone, and an old address to it opens the kernel's page: `MOVED_SETTINGS_TABS` in the app's shell).
    panels: [
      panel('plugins.more', { id: 'added-by-you', order: 10 }),
      panel('plugins.notice', { id: 'list-notice', order: 10 }),
    ],
  },

  data: {
    state: [PLUGIN_APPROVED, PLUGIN_REGISTRY_ORIGINS, PLUGIN_HOLDS],
    publishes: [PluginListChanged],
  },

  permissions: {
    roots: ['plugin-sources', 'downloads'],
    // Approved copies are made read-only (files 0400, folders 0500) and turned writable again only to be removed.
    setMode: true,
    // Bun runs the ordinary child and builds each half; systemd-run wraps only a version that requested OS limits.
    // A plugin's own `programs` are started by its own process, not through this declaration.
    spawn: ['bun', 'systemd-run'],
    hostFacts: true,
    which: true,
    checkDirectory: true,
  },
});

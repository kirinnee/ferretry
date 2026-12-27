import { Carriers, DoctorChecks, type ConfigDef, defineConfig, defineState } from '@ferretry/kernel/contract';
import { definePlugin, panel, route, settingsTab, socket, verb } from '@ferretry/kernel/manifest';
import {
  AUDIT,
  CarriersChanged,
  CONFIGURE,
  CONNECTIONS_WORDS,
  ConnectionsConfigSchema,
  ConnectionsPort,
  connectionsLoosens,
  TunnelProgramPort,
  GUARD_NONE,
  HOSTED_RELAY_DIRECTORY_ORIGIN,
  SKIP_READ,
  SKIP_SEALED,
  SKIP_UNRECORDED,
} from './contract/index.ts';

/**
 * Connections (§2.3): carries the app's sealed messages to a daemon from anywhere — direct, relay, tunnel, WebRTC.
 *
 * Routes copied from today's `runtime/mounts/{carriers,direct-carrier,tunnel,webrtc}.ts`. The direct carrier's
 * socket answers before any credential (`minimum: 'none'`): what crosses it is a sealed session the kernel opens
 * and proves; the carrier itself can never mark a call local (§4.8).
 */
export default definePlugin({
  id: 'connections',
  title: 'Connections',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  simpleModeUi: 'hidden',
  kinds: ['carrier', 'view', 'command'],
  words: CONNECTIONS_WORDS,

  // The second port is for Onboarding alone (its `takers`): the tunnel's program, read and installed by a person's press there.
  provides: { connections: ConnectionsPort, tunnelProgram: TunnelProgramPort },

  actions: {
    routes: [
      route('GET /v1/carriers', {
        minimum: 'authenticated',
        caller: 'any',
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/tunnel', {
        minimum: 'authenticated',
        caller: 'any',
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('PUT /v1/tunnel', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.pairing,
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
      }),
      route('POST /v1/webrtc/offer', {
        minimum: 'authenticated',
        caller: 'any',
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
    ],
    sockets: [
      socket('GET /v1/rendezvous/:daemonId/client', {
        minimum: 'none',
        caller: 'any',
        audit: SKIP_SEALED,
        guard: GUARD_NONE,
      }),
    ],
    cli: [
      verb('tunnel', {
        summary: 'turn this machine’s Cloudflare tunnel on or off, or show it',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('tunnel status', {
        summary: "show whether this machine's Cloudflare tunnel is on, and where it is",
        args: [],
        options: [{ flag: '--json', help: 'print the protocol document instead of the sentence' }],
      }),
      verb('tunnel on', { summary: 'turn the tunnel on for this machine', args: [] }),
      verb('tunnel off', { summary: 'turn the tunnel off and release it', args: [] }),
    ],
  },

  ui: {
    settings: [settingsTab('connection', { icon: 'wifi', group: 'devices-access', label: 'Connection', order: 15 })],
    panels: [
      // One quiet fact at the foot of a computer's first page; its Settings page (the Connection tab) holds the card with the Details.
      panel('home.foot', { id: 'connection-foot', order: 10 }),
      // How this device reaches each machine: a device-level panel, so it needs no machine (the whole-machine block links here).
      panel('device.settings', { id: 'connection', order: 40 }),
    ],
  },

  data: {
    state: [
      defineState({ name: 'tunnel', path: 'tunnel.json', store: 'json', format: 1 }),
      /** A cache of the hosted relay's runtime advertisement: rebuilt when unreadable, never trusted for long. */
      defineState({
        name: 'advertisement',
        path: 'advertisement.json',
        store: 'json',
        format: 1,
        onDamaged: { narrower: 'read as no advertisement: direct only, said out loud' },
      }),
      /** Which copy of `cloudflared` Ferretry itself installed (its version and size): only that one is ever replaced or removed. */
      defineState({
        name: 'tunnel-program',
        path: 'tunnel-program.json',
        store: 'json',
        format: 1,
        maxBytes: 4096,
        onDamaged: {
          narrower: 'read as nothing installed: that copy is not started and not removed, and an install replaces it',
        },
      }),
    ],
    config: [
      defineConfig({
        file: 'connections.yaml',
        schema: ConnectionsConfigSchema,
        axis: 'configure',
        loosens: connectionsLoosens,
      }) as ConfigDef, // the leaf types `config` as ConfigDef<unknown>; `loosens` is contravariant
    ],
    readModels: ['carriers', 'tunnel'],
    publishes: [CarriersChanged],
  },

  hooks: {
    takes: [
      { hook: DoctorChecks },
      { hook: Carriers, key: 'direct' },
      { hook: Carriers, key: 'relay' },
      { hook: Carriers, key: 'tunnel' },
      { hook: Carriers, key: 'webrtc' },
    ],
  },

  // `fyd --check` proves the WebRTC engine with two loopback peers; nothing runs it at boot.
  selftest: ['webrtc'],

  permissions: {
    network: [
      new URL(HOSTED_RELAY_DIRECTORY_ORIGIN).host,
      { resolver: 'relay' },
      'stun.cloudflare.com',
      // Cloudflare's release of the tunnel's program, by a person's press only: the release page and the two file hosts it sends to.
      'github.com',
      'release-assets.githubusercontent.com',
      'objects.githubusercontent.com',
    ],
    // `uname` names the CPU, `tar` unpacks the Mac's verified archive from stdin.
    spawn: ['cloudflared', 'tar', 'uname'],
    // Ferretry's own copy of `cloudflared`, on nobody's search path.
    roots: ['downloads'],
    // Where `cloudflared` is (`kernel.paths.locate`: bounded, never executing): the operator's `FY_CLOUDFLARED`, else the PATH, else ours.
    which: true,
    whichOverrides: ['FY_CLOUDFLARED'],
  },
});

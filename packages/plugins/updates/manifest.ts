import type { ConfigDef } from '@ferretry/kernel/contract';
import { definePlugin, panel, route, settingsTab, verb } from '@ferretry/kernel/manifest';
import { FerretChanged, FerretsPort } from '@ferretry/core-ferrets/contract';
import { STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import {
  AUDIT,
  CONFIGURE,
  GUARD_NONE,
  PRESS_UPDATE,
  SKIP_READ,
  UPDATES_WORDS,
  UpdateAvailable,
  UpdateFinished,
  UpdatesPort,
  UPDATES_CONFIG,
  UPDATES_LATEST,
  UPDATES_LOG,
  UPDATES_PRESSES,
  UPDATES_REPORT,
  USE,
} from './contract/index.ts';

/**
 * Updates (§2.3): keeps the daemon current — checks for a release, installs it when no ferret is mid-turn, restarts,
 * and tells the app when a daemon is behind. Routes copied from today's `runtime/mounts/daemon-update.ts`; the agent
 * CLIs' updates (`/v1/<harness>/update`, `fy harness <id> update`) belong to the harness plugins (§1.4).
 */
export default definePlugin({
  id: 'updates',
  title: 'Updates',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command', 'view'],
  words: UPDATES_WORDS,

  needs: { ferrets: FerretsPort },
  provides: { updates: UpdatesPort },

  actions: {
    routes: [
      route('GET /v1/daemon/update', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.fleet,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/daemon/update', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.fleet,
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
      }),
      // The preview's update, for an app of ANY build: both answers have a frozen form (`UpdateDoor`), and both are given while the
      // computer is locked. The press asks no passkey: it carries nothing, and starts only the newest official build (`PRESS_UPDATE`).
      route('GET /v1/update-door', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.fleet,
        unlockExempt: true,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/update-door', {
        naturallyIdempotent: 'a press while an update runs starts nothing and answers that it runs',
        minimum: 'operator',
        caller: 'person',
        capability: PRESS_UPDATE,
        unlockExempt: true,
        noStore: true,
        audit: { record: AUDIT.updateStarted },
        guard: GUARD_NONE,
      }),
      // Restart the daemon (the plugin switch's "Restart now"): admitted and recorded as an update is, because it too
      // changes what runs on the machine. Started through the client's own `daemon restart`, never by the daemon alone.
      route('POST /v1/daemon/restart', {
        naturallyIdempotent:
          'the client’s restart takes the lifecycle claim, so a repeat waits its turn and restarts a daemon that is already fresh; it changes nothing else',
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.fleet,
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
      }),
      // The copies the updates left beside the Ferretry folder. Deleting is the owner's, with a passkey given for exactly that on a governed device.
      route('GET /v1/daemon/update/copies', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.fleet,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/daemon/update/copies/delete', {
        naturallyIdempotent: 'it names the copies it deletes, so a repeat finds none of them and deletes nothing',
        minimum: 'operator',
        caller: 'person',
        capability: { ...CONFIGURE.fleet, act: STEP_UP_ACTS.deleteOlderCopies },
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
      }),
      route('PATCH /v1/daemon/update/settings', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.fleet,
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
      }),
    ],
    cli: [
      verb('update check', {
        summary: 'read the daemon’s cached update state',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
    ],
  },

  ui: {
    settings: [settingsTab('updates', { icon: 'download', group: 'about', label: 'Updates', order: 60 })],
    panels: [
      // A computer's first page: the line when it is behind a release (`home.needs`), and its version at the foot.
      panel('home.needs', { id: 'updates-needs', order: 50 }),
      panel('home.foot', { id: 'updates-foot', order: 30 }),
      // Settings › This device › Install app (S4): after Connection, so "App" closes the device page.
      panel('device.settings', { id: 'install-app', order: 50 }),
      // Settings › This device: the release notes of the build this browser runs (a device fact, not a machine's).
      panel('device.settings', { id: 'whats-new', order: 60 }),
    ],
  },

  data: {
    state: [UPDATES_LATEST, UPDATES_REPORT, UPDATES_PRESSES, UPDATES_LOG],
    config: [UPDATES_CONFIG as ConfigDef],
    readModels: ['status'],
    publishes: [UpdateAvailable, UpdateFinished],
  },

  hooks: { takes: [{ hook: FerretChanged }] },

  doctor: ['update'],

  permissions: {
    network: ['api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'],
    spawn: ['nix', 'brew', 'dpkg', 'rpm', 'apt-get', 'dnf', 'yum', 'readlink'],
    updateHost: true,
  },
});

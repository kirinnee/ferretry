import { definePlugin, panel, route } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { AcpPort } from '@ferretry/plugin-acp/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { audit, cap } from '@ferretry/core-gate/contract';
import {
  ANTIGRAVITY,
  ANTIGRAVITY_CONFIG,
  ANTIGRAVITY_HOMES,
  ANTIGRAVITY_RELEASE_HOST,
  MACHINE_LEFT,
} from './contract/index.ts';

export default definePlugin({
  id: ANTIGRAVITY,
  title: 'Google Antigravity',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  kinds: ['harness'],
  /** The ACP runner (agy runs as `agy acp` on it, with no pane; docs/reply-streaming.md) and Runtimes' summary, whose `channel` picks a new ferret's route. */
  uses: { acp: AcpPort, runtimes: RuntimesPort },
  data: { config: [ANTIGRAVITY_CONFIG as ConfigDef], state: [ANTIGRAVITY_HOMES] },
  actions: {
    routes: [
      route('GET /v1/antigravity/sign-in', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'a read of the one sign-in the person started; not recorded' },
        guard: { none: "the state names Google's sign-in link, which authorizes nothing alone" },
      }),
      route('GET /v1/antigravity/usage', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: "a read of what is left on the machine's own sign-in; it spends nothing and names no account" },
        guard: { none: 'agy answers with percentages and refill times only' },
      }),
      route('POST /v1/antigravity/sign-in', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit('fleet.configured:antigravity-sign-in'),
        guard: { none: "starting runs agy's own sign-in; nothing is signed in until a person brings its code back" },
        naturallyIdempotent: 'a start while one runs answers the one that runs and starts no second',
      }),
      route('POST /v1/antigravity/sign-in/code', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit('fleet.configured:antigravity-sign-in-answer'),
        guard: { none: "the code is one short-lived value for agy's own sign-in and is kept nowhere" },
        naturallyIdempotent: 'a code with no sign-in waiting for it is refused, so a repeat writes nothing',
      }),
      route('DELETE /v1/antigravity/sign-in', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit('fleet.configured:antigravity-sign-in-cancel'),
        guard: { none: 'ends the one sign-in the person started' },
        naturallyIdempotent: 'ending a sign-in that is already over changes nothing',
      }),
    ],
  },
  // Onboarding's Sign in page mounts this panel for Antigravity (its machine sign-in, driven from the app).
  // The Logins list and Status mount `left`: what is left on that sign-in, from the same read the sign-in panel makes.
  ui: { panels: [panel('settings', { id: 'sign-in', order: 30 }), panel(MACHINE_LEFT, { id: 'left', order: 10 })] },
  hooks: { takes: [{ hook: Harnesses, key: ANTIGRAVITY }, { hook: StartDecide }] },
  // `downloads` holds the one pinned release this plugin installs; `tar` unpacks the verified bytes (size and SHA-256 matched) from stdin.
  permissions: {
    roots: ['agent-homes', 'downloads'],
    // `antigravity` is the pinned tarball's one member: a declared name matches a program's basename, and the candidate check runs it.
    // `script` is the pseudo-terminal agy's first-run sign-in needs (daemon/lib/sign-in-child.ts); nothing else runs under it.
    spawn: ['agy', 'antigravity', 'env', 'printenv', 'script', 'tar', 'uname'],
    which: true,
    secrets: [],
    network: [ANTIGRAVITY_RELEASE_HOST],
  },
});

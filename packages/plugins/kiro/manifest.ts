import { definePlugin, panel, route } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { FerretsChanged, FerretsPort, Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { McpHarnessTrust, McpPort } from '@ferretry/plugin-mcp/contract';
import { AcpPort } from '@ferretry/plugin-acp/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { LoginsPort, LoginsToolSignIn } from '@ferretry/plugin-logins/contract';
import { audit, cap } from '@ferretry/core-gate/contract';
import { KIRO, KIRO_CONFIG, KIRO_HOMES, KIRO_RELEASE_HOST, KIRO_SIGN_IN_PRESSED } from './contract/index.ts';

/** What every route of the sign-in asks: a person who may set this computer up, and no copy of the answer kept. */
const SIGN_IN = {
  minimum: 'operator',
  caller: 'person',
  capability: cap('fleet', 'configure'),
  noStore: true,
} as const;

export default definePlugin({
  id: KIRO,
  title: 'Kiro',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  kinds: ['harness'],
  /** The ACP runner (optional): used only for a ferret whose runtime's channel resolved to the protocol. Runtimes says which that is. */
  uses: { mcp: McpPort, logins: LoginsPort, acp: AcpPort, runtimes: RuntimesPort, ferrets: FerretsPort },
  data: {
    config: [KIRO_CONFIG as ConfigDef],
    state: [KIRO_HOMES, KIRO_SIGN_IN_PRESSED],
    // A ferret that stopped or went away: the link to its account's sign-in leaves its folder.
    subscribes: [FerretsChanged],
  },
  actions: {
    routes: [
      route('GET /v1/kiro/sign-in', {
        ...SIGN_IN,
        audit: { skip: 'a read of the one sign-in; another device learns only that one is running' },
        guard: { none: 'the link and the code are answered to the device that pressed, and to no other' },
      }),
      route('GET /v1/kiro/sign-in/look', {
        ...SIGN_IN,
        audit: { skip: 'asks Kiro for yes or no; no account is read or named' },
        guard: { none: 'answers yes, no or unknown, and the path of the program' },
      }),
      route('POST /v1/kiro/sign-in', {
        ...SIGN_IN,
        audit: audit('fleet.configured:kiro-sign-in'),
        guard: {
          none: 'the press asks a paired device for its passkey once (openLooseningAct); nothing is signed in until a person confirms the code',
        },
        naturallyIdempotent: 'a start while one runs answers the one that runs and starts no second',
      }),
      route('PUT /v1/kiro/sign-in/use', {
        ...SIGN_IN,
        audit: audit('fleet.configured:kiro-sign-in-use'),
        guard: {
          none: 'to spend this computer’s sign-in a paired device is asked for its passkey (openLooseningAct); going back to a key is the stricter side',
        },
        naturallyIdempotent: 'the same choice again writes nothing',
      }),
      route('DELETE /v1/kiro/sign-in', {
        ...SIGN_IN,
        audit: audit('fleet.configured:kiro-sign-in-cancel'),
        guard: { none: 'ends the one sign-in that runs' },
        naturallyIdempotent: 'ending a sign-in that is already over changes nothing',
      }),
    ],
  },
  // The setup's Sign in page and Add login mount this panel for Kiro.
  ui: { panels: [panel('settings', { id: 'sign-in', order: 31 })] },
  hooks: {
    takes: [
      { hook: Harnesses, key: KIRO },
      { hook: StartDecide },
      { hook: McpHarnessTrust },
      { hook: LoginsToolSignIn, key: KIRO },
    ],
  },
  // `downloads` holds the one pinned release this plugin installs; `tar` unpacks the verified bytes (size and SHA-256 matched) from stdin.
  // `script` is the pseudo-terminal `kiro-cli login` needs (daemon/lib/sign-in-child.ts); nothing else runs under it.
  permissions: {
    roots: ['agent-homes', 'downloads'],
    spawn: ['kiro-cli', 'env', 'printenv', 'script', 'tar', 'uname'],
    which: true,
    secrets: [],
    network: [KIRO_RELEASE_HOST],
  },
});

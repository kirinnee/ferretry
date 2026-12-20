import { definePlugin } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { McpHarnessTrust, McpPort } from '@ferretry/plugin-mcp/contract';
import { AcpPort } from '@ferretry/plugin-acp/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import { KIRO, KIRO_CONFIG, KIRO_HOMES, KIRO_RELEASE_HOST } from './contract/index.ts';

export default definePlugin({
  id: KIRO,
  title: 'Kiro',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  kinds: ['harness'],
  /** The ACP runner (optional): used only for a ferret whose runtime's channel resolved to the protocol. Runtimes says which that is. */
  uses: { mcp: McpPort, logins: LoginsPort, acp: AcpPort, runtimes: RuntimesPort },
  data: { config: [KIRO_CONFIG as ConfigDef], state: [KIRO_HOMES] },
  hooks: { takes: [{ hook: Harnesses, key: KIRO }, { hook: StartDecide }, { hook: McpHarnessTrust }] },
  // `downloads` holds the one pinned release this plugin installs; `tar` unpacks the verified bytes (size and SHA-256 matched) from stdin.
  permissions: {
    roots: ['agent-homes', 'downloads'],
    spawn: ['kiro-cli', 'env', 'printenv', 'tar', 'uname'],
    which: true,
    secrets: [],
    network: [KIRO_RELEASE_HOST],
  },
});

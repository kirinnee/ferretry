import { definePlugin } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { AcpPort } from '@ferretry/plugin-acp/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import { DSH, DSH_CONFIG, DSH_HOMES } from './contract/index.ts';

/**
 * dsh as an agent target: its ferrets run on the ACP runner (`Harness.runner = 'acp'`), a `dsh --profile acp` child per ferret
 * over stdio. This plugin never starts dsh itself (the runner does, from the command it composes) and never opens a port, so
 * `network` is empty here until the pinned-Node install is wired.
 */
export default definePlugin({
  id: DSH,
  title: 'DeepSeek dsh',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['harness'],
  uses: { logins: LoginsPort, acp: AcpPort },
  data: { config: [DSH_CONFIG as ConfigDef], state: [DSH_HOMES] },
  hooks: { takes: [{ hook: Harnesses, key: DSH }, { hook: StartDecide }] },
  permissions: { roots: ['agent-homes', 'downloads'], spawn: ['node', 'env', 'which'], secrets: [], network: [] },
});

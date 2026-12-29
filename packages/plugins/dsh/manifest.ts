import { definePlugin } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { AcpPort } from '@ferretry/plugin-acp/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import { DSH, DSH_CONFIG, DSH_HOMES, DSH_NODE_HOST } from './contract/index.ts';

/**
 * dsh as an agent target: its ferrets run on the ACP runner (`Harness.runner = 'acp'`), a `dsh --profile acp` child per ferret
 * over stdio. This plugin never starts dsh itself (the runner does, from the command it composes) and never opens a port.
 * `downloads` holds the pinned Node, its `npm` and the dsh install as one folder; `tar` unpacks the verified Node bytes (size and
 * SHA-256 matched) from stdin, and that Node runs its own `npm ci` over the committed lockfile with scripts off (it is started by its
 * path, so no `npm` of the host is ever spawned). The only host this plugin's own downloads reach is nodejs.org; `npm` reaches
 * registry.npmjs.org as its own process, outside the kernel's network gate, and refuses any package whose sha512 is not the lockfile's.
 */
export default definePlugin({
  id: DSH,
  title: 'DeepSeek dsh',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  kinds: ['harness'],
  uses: { logins: LoginsPort, acp: AcpPort },
  data: { config: [DSH_CONFIG as ConfigDef], state: [DSH_HOMES] },
  hooks: { takes: [{ hook: Harnesses, key: DSH }, { hook: StartDecide }] },
  permissions: {
    roots: ['agent-homes', 'downloads'],
    spawn: ['node', 'env', 'which', 'tar', 'uname'],
    // Whether a dsh still runs in one of this plugin's own homes, asked before an old install folder is removed: pids only, no signal.
    processes: { environment: ['DSH_HOME'] },
    secrets: [],
    network: [DSH_NODE_HOST],
  },
});

import { definePlugin } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import { COPILOT, COPILOT_CONFIG, COPILOT_HOMES, COPILOT_RELEASE_HOST, COPILOT_SESSIONS } from './contract/index.ts';

export default definePlugin({
  id: COPILOT,
  title: 'GitHub Copilot',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  kinds: ['harness'],
  uses: { logins: LoginsPort },
  data: { config: [COPILOT_CONFIG as ConfigDef], state: [COPILOT_HOMES, COPILOT_SESSIONS] },
  hooks: { takes: [{ hook: Harnesses, key: COPILOT }, { hook: StartDecide }] },
  // `downloads` holds the one pinned release this plugin installs; `tar` unpacks the verified bytes (size and SHA-256 matched) from stdin.
  permissions: {
    roots: ['agent-homes', 'downloads'],
    spawn: ['copilot', 'env', 'printenv', 'tar', 'uname'],
    which: true,
    secrets: [],
    network: [COPILOT_RELEASE_HOST],
  },
});

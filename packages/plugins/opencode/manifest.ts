import { definePlugin } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import {
  OPENCODE,
  OPENCODE_CONFIG,
  OPENCODE_HOMES,
  OPENCODE_RELEASE_HOST,
  OPENCODE_SESSIONS,
} from './contract/index.ts';

export default definePlugin({
  id: OPENCODE,
  title: 'OpenCode',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  kinds: ['harness'],
  uses: { logins: LoginsPort },
  data: { config: [OPENCODE_CONFIG as ConfigDef], state: [OPENCODE_HOMES, OPENCODE_SESSIONS] },
  hooks: { takes: [{ hook: Harnesses, key: OPENCODE }, { hook: StartDecide }] },
  // `downloads` holds the one pinned release this plugin installs; `tar` unpacks the verified bytes (size and SHA-256 matched) from stdin.
  permissions: {
    roots: ['agent-homes', 'downloads'],
    spawn: ['opencode', 'env', 'printenv', 'tar', 'uname'],
    which: true,
    secrets: [],
    network: [OPENCODE_RELEASE_HOST],
  },
});

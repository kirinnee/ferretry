import { definePlugin } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import { COPILOT, COPILOT_CONFIG, COPILOT_HOMES, COPILOT_SESSIONS } from './contract/index.ts';

export default definePlugin({
  id: COPILOT,
  title: 'GitHub Copilot',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['harness'],
  uses: { logins: LoginsPort },
  data: { config: [COPILOT_CONFIG as ConfigDef], state: [COPILOT_HOMES, COPILOT_SESSIONS] },
  hooks: { takes: [{ hook: Harnesses, key: COPILOT }, { hook: StartDecide }] },
  permissions: { roots: ['agent-homes'], spawn: ['copilot', 'env', 'which'], secrets: [], network: [] },
});

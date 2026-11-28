import { definePlugin } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { ANTIGRAVITY, ANTIGRAVITY_CONFIG, ANTIGRAVITY_HOMES } from './contract/index.ts';

export default definePlugin({
  id: ANTIGRAVITY,
  title: 'Google Antigravity',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['harness'],
  data: { config: [ANTIGRAVITY_CONFIG as ConfigDef], state: [ANTIGRAVITY_HOMES] },
  hooks: { takes: [{ hook: Harnesses, key: ANTIGRAVITY }, { hook: StartDecide }] },
  permissions: { roots: ['agent-homes'], spawn: ['agy', 'env', 'which'], secrets: [], network: [] },
});

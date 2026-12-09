import { definePlugin } from '@ferretry/kernel/manifest';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { ANTIGRAVITY, ANTIGRAVITY_CONFIG, ANTIGRAVITY_HOMES, ANTIGRAVITY_RELEASE_HOST } from './contract/index.ts';

export default definePlugin({
  id: ANTIGRAVITY,
  title: 'Google Antigravity',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['harness'],
  data: { config: [ANTIGRAVITY_CONFIG as ConfigDef], state: [ANTIGRAVITY_HOMES] },
  hooks: { takes: [{ hook: Harnesses, key: ANTIGRAVITY }, { hook: StartDecide }] },
  // `downloads` holds the one pinned release this plugin installs; `tar` unpacks the verified bytes (size and SHA-256 matched) from stdin.
  permissions: {
    roots: ['agent-homes', 'downloads'],
    // `antigravity` is the pinned tarball's one member: a declared name matches a program's basename, and the candidate check runs it.
    spawn: ['agy', 'antigravity', 'env', 'printenv', 'tar', 'uname'],
    which: true,
    secrets: [],
    network: [ANTIGRAVITY_RELEASE_HOST],
  },
});

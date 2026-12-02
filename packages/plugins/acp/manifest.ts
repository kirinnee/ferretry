import { definePlugin } from '@ferretry/kernel/manifest';
import { Runners } from '@ferretry/core-ferrets/contract';
import { ACP, ACP_CHILDREN, ACP_PENDING, ACP_TRANSCRIPTS, AcpPort } from './contract/index.ts';

/**
 * The ACP runner (`runners:acp`): one stdio JSON-RPC agent child per ferret and no pane. It is a runner like Terminals', so a
 * ferret's record names it (`runner: 'acp'`) and Ferrets reaches it by that record. It opens no port and starts only what a
 * harness's command names, through `env`; what that command may contain is the runner's own closed guard (`daemon/lib/argv.ts`, an allowlist of exact launch shapes).
 */
export default definePlugin({
  id: ACP,
  title: 'ACP runner',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['runner'],
  provides: { acp: AcpPort },
  data: { state: [ACP_TRANSCRIPTS, ACP_PENDING, ACP_CHILDREN] },
  hooks: { takes: [{ hook: Runners, key: ACP }] },
  permissions: { spawn: ['env'], network: [], secrets: [] },
});

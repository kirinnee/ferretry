import { definePlugin } from '@ferretry/kernel/manifest';
import { AcpHarnesses, FerretsPort, Runners } from '@ferretry/core-ferrets/contract';
import { RegistryParts } from '@ferretry/plugin-registry/contract';
import { AcpHarnessQuirks } from './contract/harness-quirks.ts';
import { ACP_HARNESS_ENTRIES } from './contract/harness-directory.ts';
import { HeldPipesPort, PlacementPort } from '@ferretry/plugin-terminals/contract';
import { GatePort } from '@ferretry/core-gate/contract';
import { SealedDocumentsPort } from '@ferretry/core-vault/contract';
import {
  ACP,
  ACP_CHILDREN,
  ACP_HIGH_SEQ,
  ACP_PENDING,
  ACP_RUN_SECRETS,
  ACP_RUNS,
  ACP_TOOL_IDS,
  ACP_TRANSCRIPTS,
  AcpPort,
} from './contract/index.ts';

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
  chatSet: true,
  kinds: ['runner'],
  /**
   * Terminals (optional): the Placement port that puts each agent child in its ferret's own slice (docs/ferret-limits.md) and the held
   * pipes that keep it alive over a restart. Vault (optional): the sealed documents that hold a run's MCP values; without them no run is kept. Gate (optional): the audit log, for "an agent went on without a yes from Ferretry". Ferrets (optional): the word of whoever keeps a ferret's work, beside a prompt and before a commit, a push or a pull request.
   */
  uses: {
    placement: PlacementPort,
    heldPipes: HeldPipesPort,
    sealed: SealedDocumentsPort,
    gate: GatePort,
    ferrets: FerretsPort,
  },
  provides: { acp: AcpPort },
  data: {
    state: [
      ACP_TRANSCRIPTS,
      ACP_PENDING,
      ACP_CHILDREN,
      ACP_HIGH_SEQ,
      ACP_TOOL_IDS,
      ACP_HARNESS_ENTRIES,
      ACP_RUNS,
      ACP_RUN_SECRETS.state,
    ],
  },
  /** Never reached by a ferret, through any root: the sealed MCP values of a held run (`PrivacyDecl`). */
  privacy: { private: ['run-secrets.json'] },
  hooks: {
    offers: [{ hook: AcpHarnessQuirks }],
    takes: [
      { hook: Runners, key: ACP },
      { hook: AcpHarnesses, key: ACP },
      { hook: RegistryParts, key: 'harness' },
      { hook: AcpHarnessQuirks, key: 'standard' },
    ],
  },
  /**
   * `env` starts the agent. The rest are what Terminals' Placement wraps it in (docs/ferret-limits.md): `systemd-run` (a scope in the ferret's
   * slice) and `ionice` and `choom` on Linux, `taskpolicy` and `nice` on macOS. The runner composes none of them: it execs the argv Placement answers.
   */
  permissions: {
    roots: ['agent-homes'],
    which: true,
    spawn: ['env', 'systemd-run', 'ionice', 'choom', 'taskpolicy', 'nice'],
    network: [],
    secrets: [],
  },
});

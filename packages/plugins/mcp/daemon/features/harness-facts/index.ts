import type { FerretId } from '@ferretry/kernel/contract';
import { byRecordedHarnessKey, isRecordedHarnessKey } from '@ferretry/core-ferrets/contract';
import type { McpHarnessTrustSource } from '../../../contract/index.ts';
import type { McpInventoryDeps } from '../../lib/inventory/service.ts';

export interface HarnessFactsDeps {
  readonly claudeCode: { current(): { toolsServerLoaded?(ferret: FerretId): Promise<boolean> } | undefined };
  /** What harness plugins answered through MCP's own `mcp.harness-trust` hook (Kiro's `trustWorkspace` switch): read afresh at each ask. */
  readonly harnessTrust: () => readonly McpHarnessTrustSource[];
}

/** What a harness's own launch decides about a ferret's MCP rows, each answered by that harness's plugin. */
export function harnessFacts(deps: HarnessFactsDeps): Pick<McpInventoryDeps, 'toolsServer' | 'trustsWorkspace'> {
  return {
    // Ferretry's own tools server is a row only where this ferret's launch loaded it: Claude with the channel on (Claude's own
    // answer, read from its home); no other harness's launch carries it yet (the harness lane adds it, and then answers here).
    toolsServer: async ferret =>
      isRecordedHarnessKey(ferret.harness) &&
      byRecordedHarnessKey(ferret.harness, { claude: () => true, codex: () => false }) &&
      ((await deps.claudeCode.current()?.toolsServerLoaded?.(ferret.id as FerretId)) ?? false),
    // Kiro's own switch: a chat launch carries `--trust-workspace` while it is on (off when Kiro is not running here).
    trustsWorkspace: async harness => deps.harnessTrust().some(source => source.trustsWorkspace(harness)),
  };
}

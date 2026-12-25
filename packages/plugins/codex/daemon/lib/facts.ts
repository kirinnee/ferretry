import { SKILLS_FOLDER, type HarnessFacts } from '@ferretry/core-ferrets/contract';

/**
 * What Codex says about itself as data (`Harness.facts`, `FerretsApi.harnessFacts`). This plugin's own home writer
 * reads the instruction and MCP file names from here, so there is one owner and no drift.
 */
export const CODEX_FACTS: HarnessFacts = {
  displayName: 'Codex',
  // Its launch switches `multi_agent` and `multi_agent_v2` off for a loop member (proven on the real 0.170.0 against a made-up model).
  agentsInside: 'held',
  spendLive: true,
  instructionFile: 'AGENTS.md',
  skillsDir: SKILLS_FOLDER,
  mcp: { format: 'toml', file: 'config.toml' },
  transcriptFormat: 'codex',
  catalogHalf: 'codex',
  historyPool: 'codex',
  paneReportsBackgroundTerminals: true,
  // MEASURED, not assumed: the app-server delivered a reply as many deltas over time (codex-cli 0.174.0, 2026-12-17, a fake model).
  protocol: {
    kind: 'app-server',
    streams: true,
    typedRoute: true,
    resumesTyped: true,
    // Production drafts and turn operations share the link; default follows the machine's Live replies switch.
    evidence:
      'codex-cli 0.174.0, 2026-12-17: 628 item/agentMessage/delta over 16.6 s, the first 126 ms after turn/start',
  },
};

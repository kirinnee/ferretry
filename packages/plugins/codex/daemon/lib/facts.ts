import { SKILLS_FOLDER, type HarnessFactsWithApiHost } from '@ferretry/core-ferrets/contract';

/**
 * What Codex says about itself as data (`Harness.facts`, `FerretsApi.harnessFacts`). This plugin's own home writer
 * reads the instruction and MCP file names from here, so there is one owner and no drift.
 */
export const CODEX_FACTS: HarnessFactsWithApiHost = {
  displayName: 'Codex',
  instructionFile: 'AGENTS.md',
  skillsDir: SKILLS_FOLDER,
  mcp: { format: 'toml', file: 'config.toml' },
  transcriptFormat: 'codex',
  catalogHalf: 'codex',
  historyPool: 'codex',
  apiHost: 'api.openai.com',
  paneReportsBackgroundTerminals: true,
  // MEASURED, not assumed: the app-server delivered a reply as many deltas over time (codex-cli 0.174.0, 2026-12-17, a fake model).
  protocol: {
    kind: 'app-server',
    streams: true,
    typedRoute: true,
    // P6 wires the production link and drafts; P7 wires send/stop. Until then only an explicit ask uses the server.
    defaultChannel: 'typed',
    evidence:
      'codex-cli 0.174.0, 2026-12-17: 628 item/agentMessage/delta over 16.6 s, the first 126 ms after turn/start',
  },
};

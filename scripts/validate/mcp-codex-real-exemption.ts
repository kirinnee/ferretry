import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/** One named MCP test, the package it may reach and the exact files of it that it may import (all by path). */
interface Proof {
  readonly test: string;
  readonly pkg: string;
  readonly files: readonly string[];
}
const PROOFS: readonly Proof[] = [
  {
    test: 'tests/integration/codex-real-merge.test.ts',
    pkg: '@ferretry/plugin-codex',
    files: [
      'daemon/harness/parts/home.ts',
      'daemon/harness/parts/lifecycle.ts',
      'daemon/lib/fixed-layer.ts',
      'daemon/lib/launch.ts',
      'daemon/lib/settings.ts',
    ],
  },
  // A real Codex calls a wrapped server and its token expires mid-session: the home's `config.toml` and the argv are Codex's own builders.
  {
    test: 'tests/integration/codex-wrapper-e2e.test.ts',
    pkg: '@ferretry/plugin-codex',
    files: ['daemon/harness/parts/home.ts', 'daemon/harness/parts/lifecycle.ts', 'daemon/lib/launch.ts'],
  },
  // Ferretry's own ACP harness does the same: its own conversion of launch parts into the ACP list and its own MCP host.
  {
    test: 'tests/integration/acp-wrapper-e2e.test.ts',
    pkg: '@ferretry/plugin-ferretry-harness',
    files: ['contract/index.ts', 'daemon/lib/mcp.ts', 'agent/mcp/index.ts'],
  },
];

/**
 * Exemption of `context-imports` — MCP's real-harness proofs. What a repository's `.codex/config.toml` can do, and that a token
 * expiring mid-session does not reach a Codex or an ACP harness, are measured with the REAL harness on the PRODUCTION launch: the
 * home's `config.toml`, the argv and the ACP server list are the harness's own builders, because a hand-written copy once passed on
 * an argv no launch builds (a pinned `ferretry` table that stopped Codex starting). Only those named MCP tests may import exactly
 * those files; no other test and no other half.
 */
export function mcpCodexRealExemption(edge: ImportEdge): boolean {
  if (edge.fromPkg.name !== '@ferretry/plugin-mcp' && edge.fromPkg.name !== '@ferretry/plugin-codex') return false;
  const from = edge.from.slice(edge.fromPkg.dir.length + 1);
  // One exact reverse proof: recover a real Codex launch record, then read the registered MCP inventory after restart.
  if (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-codex' &&
    from === 'tests/integration/mcp-launch-restart.test.ts' &&
    edge.toArea === 'daemon' &&
    edge.toPkg?.name === '@ferretry/plugin-mcp' &&
    edge.specifier === '@ferretry/plugin-mcp/daemon'
  )
    return true;
  return (
    edge.fromPkg.name === '@ferretry/plugin-mcp' &&
    PROOFS.some(
      proof =>
        proof.test === from &&
        edge.toPkg?.name === proof.pkg &&
        proof.files.some(file => resolve(dirname(edge.from), edge.specifier) === resolve(edge.toPkg!.dir, file)),
    )
  );
}

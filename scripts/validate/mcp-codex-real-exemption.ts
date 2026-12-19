import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/** The one test, and the four Codex files it may reach (all by path). */
const TEST = 'tests/integration/codex-real-merge.test.ts';
const CODEX_FILES: readonly string[] = [
  'daemon/harness/parts/home.ts',
  'daemon/harness/parts/lifecycle.ts',
  'daemon/lib/fixed-layer.ts',
  'daemon/lib/launch.ts',
];

/**
 * Exemption of `context-imports` — MCP's real-Codex proof. What a repository's `.codex/config.toml` can do is measured by
 * launching the REAL `codex` on the PRODUCTION launch: the home's `config.toml` and the argv are Codex's own builders, because a
 * hand-written copy once passed on an argv no launch builds (a pinned `ferretry` table that stopped Codex starting). Only that one
 * named MCP test may import exactly those four Codex files; no other test and no other half.
 */
export function mcpCodexRealExemption(edge: ImportEdge): boolean {
  return (
    edge.fromPkg.name === '@ferretry/plugin-mcp' &&
    edge.from.slice(edge.fromPkg.dir.length + 1) === TEST &&
    edge.toPkg?.name === '@ferretry/plugin-codex' &&
    CODEX_FILES.some(file => resolve(dirname(edge.from), edge.specifier) === resolve(edge.toPkg!.dir, file))
  );
}

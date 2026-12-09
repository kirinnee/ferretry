import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports` — `fy acp`: the Ferretry harness's agent is a program, not a registry entry, and its slim root
 * (`packages/cli/bin/acp.ts`, like `bin/mcp-serve.ts`) loads nothing else of the CLI. That one file may import the harness's agent
 * entry and its contract (to read the launch), and nothing else of the harness: no daemon half, no app half, no other path of the agent.
 */
export function acpSeamExemption(edge: ImportEdge): boolean {
  return (
    edge.fromPkg.name === 'fy' &&
    /\/bin\/acp\.ts$/u.test(edge.from) &&
    edge.toPkg?.name === '@ferretry/plugin-ferretry-harness' &&
    (edge.specifier === '@ferretry/plugin-ferretry-harness/agent' ||
      edge.specifier === '@ferretry/plugin-ferretry-harness/contract')
  );
}

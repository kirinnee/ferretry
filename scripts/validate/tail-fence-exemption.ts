import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports` — the Tail host's transcript reader. The Tail host is its own process (`fyd tails`, possibly on
 * another machine) and must fence its own harness homes itself (build plan §8 Q3), with the kernel's one fence implementation
 * (the descriptor walk) rather than a second one. That one file may import the kernel host's `platformRootPinner`, and nothing else
 * of the host.
 */
export function tailFenceExemption(edge: ImportEdge): boolean {
  return (
    edge.fromPkg.name === '@ferretry/core-ferrets' &&
    /\/ferrets\/tail\/adapters\/transcript-files\.ts$/u.test(edge.from) &&
    edge.specifier === '@ferretry/kernel/host'
  );
}

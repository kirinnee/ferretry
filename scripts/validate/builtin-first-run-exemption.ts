import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: Onboarding's one built-in-only first-run SIT starts a REAL `fyd` on an empty home through the
 * fresh-machine daemon fixture Runtimes' own first-run SITs use, so a key login made through Onboarding's real create path is
 * proven to give a ferret that reaches ready. Only that SIT may import that one fixture file.
 */
export function builtinFirstRunExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.from.endsWith('/onboarding/tests/sit/builtin-first-run.sit.test.ts') &&
    /\/runtimes\/tests\/support\/fresh-daemon\.ts$/u.test(edge.specifier)
  );
}

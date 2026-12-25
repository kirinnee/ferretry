import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: Onboarding's one built-in-only first-run SIT starts a REAL `fyd` on an empty home through the
 * fresh-machine daemon fixture Runtimes' own first-run SITs use, so a key login made through Onboarding's real create path is
 * proven to give a ferret that reaches ready. The Ferretry harness's first-task SIT starts the same machine, to prove that what the
 * daemon hands a ferret reaches the model, and Codex's real-daemon SIT, to prove that its ferret's reports reach the daemon. Only those
 * three SITs may import that one fixture file.
 */
export function builtinFirstRunExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    /\/(?:onboarding\/tests\/sit\/builtin-first-run\.sit|ferretry-harness\/tests\/sit\/first-task\.sit|codex\/tests\/sit\/report-hooks-real-daemon)\.test\.ts$/u.test(
      edge.from,
    ) &&
    /\/runtimes\/tests\/support\/fresh-daemon\.ts$/u.test(edge.specifier)
  );
}

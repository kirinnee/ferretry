import type { LosingFerret } from '@ferretry/std';

/** A running ferret as the rule reads it: its callsign and the key of its harness. */
export interface WorkingFerret {
  readonly name: string;
  readonly harness: string;
}

/** The harnesses whose ferrets are cut in their answer by a restart on every kind of computer: none. Claude Code and Codex run in a holder of their own on a Mac too. */
const GO_ON_ON_A_MAC: ReadonlySet<string> = new Set(['claude-code', 'codex']);

/**
 * Which of the ferrets that work now a restart of Ferretry would cut in the answer they are writing. On Linux only Kiro's: it is a child of the daemon;
 * every other ferret runs in a holder of its own that outlives the daemon. On a Mac every ferret spoken to directly is a child of the daemon, so
 * every one but Claude Code's and Codex's is cut. (A Linux disk that cannot give space back from a file in use makes the others children too; the
 * daemon's log names such a disk, and this rule does not look for it.) The chat of each stays.
 */
export function ferretsThatLoseTheTurn(
  working: readonly WorkingFerret[],
  platform: string | undefined,
): readonly LosingFerret[] {
  const cut = (harness: string): boolean => (platform === 'darwin' ? !GO_ON_ON_A_MAC.has(harness) : harness === 'kiro');
  return working
    .filter(ferret => cut(ferret.harness))
    .map(ferret => ({ callsign: ferret.name, harness: ferret.harness }));
}

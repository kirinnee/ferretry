/**
 * WHICH INSTRUCTION ENTRIES A LAUNCH GIVES A FERRET: the entries the plugins declared (`kernel.snapshot`), narrowed by the
 * ferret's role and harness exactly as a launch narrows them. (Whether a ferret needs a restart is NOT decided from these
 * words: see `launch-basis.ts`.) Pure.
 */
import type { InstructionEntry } from '@ferretry/kernel/contract';
import type { FerretRecord } from '../../../contract/index.ts';

/** The entries a launch gives this ferret: its role and its harness decide (an entry that names none is for everyone). */
export function applicableInstructions(
  entries: readonly InstructionEntry[],
  ferret: Pick<FerretRecord, 'role' | 'harness'>,
  /** Plugins whose mode is off for THIS ferret: the texts are then judged again from the variants against what runs minus these. */
  off?: {
    readonly variants: readonly InstructionEntry[];
    readonly runs: readonly string[];
    readonly without: readonly string[];
  },
): readonly InstructionEntry[] {
  if (off !== undefined && off.without.length > 0) {
    const running = new Set(off.runs.filter(plugin => !off.without.includes(plugin)));
    return applicableInstructions(
      off.variants.filter(entry => {
        const { withPlugin, withoutPlugin } = entry.when;
        return (
          !off.without.includes(String(entry.plugin)) &&
          (withPlugin === undefined || running.has(withPlugin)) &&
          (withoutPlugin === undefined || !running.has(withoutPlugin))
        );
      }),
      ferret,
    );
  }
  return entries.filter(
    entry =>
      (entry.when.role === undefined || entry.when.role === 'any' || entry.when.role === ferret.role) &&
      (entry.when.harness === undefined || entry.when.harness === ferret.harness),
  );
}

/**
 * WHICH INSTRUCTION ENTRIES A LAUNCH GIVES A FERRET: the entries the plugins declared (`kernel.snapshot`), narrowed by the
 * ferret's role and harness exactly as a launch narrows them. (Whether a ferret needs a restart is NOT decided from these
 * words: see `launch-basis.ts`.) Pure.
 */
import type { InstructionEntry } from '@ferretry/kernel/contract';
import { type FerretRecord, isBackground } from '../../../contract/index.ts';

/** The entries a launch gives this ferret: its role, its harness and whether it works in the background decide (an entry that names none is for everyone). */
export function applicableInstructions(
  entries: readonly InstructionEntry[],
  ferret: Pick<FerretRecord, 'role' | 'harness' | 'mode' | 'birth'>,
): readonly InstructionEntry[] {
  const background = isBackground(ferret);
  return entries.filter(
    entry =>
      (entry.when.role === undefined || entry.when.role === 'any' || entry.when.role === ferret.role) &&
      (entry.when.harness === undefined || entry.when.harness === ferret.harness) &&
      (entry.when.background === undefined || entry.when.background === background),
  );
}

import { z } from 'zod';
import { defineState } from '../../contract/define.ts';

/**
 * Which kinds of file (`claimOf(def)`: `mcp`, `claude-code/hooks`, …) have had their FIRST START with the hold on programs
 * for agents (`state/kernel/program-hold.json`): the files already there when a build first loaded that kind were taken as in
 * effect, once.
 *
 * It is a record of its own and NOT a record in the accepted store, on purpose. The accepted store is what a lost or deleted
 * folder forgets, and a build that took "no marker" to mean "first start" would let a ferret write a program, delete the
 * store and have it adopted at the next start. So the three states differ: NO file = a build that never adopted (an update, a
 * new home) and adopts once; a file naming the kind = adopted, and an accepted record lost since leaves every program with no
 * record WAITING for the owner, said in a line; a file that cannot be read = nothing is adopted. Only the config service
 * reads or writes it.
 */
const ProgramHoldRecordSchema = z.strictObject({ adopted: z.array(z.string().min(1)) });

export const programHoldFile = defineState({
  name: 'program-hold',
  path: 'program-hold.json',
  store: 'json',
  format: 1,
  maxBytes: 4096,
  schema: ProgramHoldRecordSchema,
  onDamaged: { narrower: 'nothing is taken as already in use; every program with no accepted record waits for the owner' },
});

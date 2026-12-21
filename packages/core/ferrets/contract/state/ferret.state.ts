import { defineState } from '@ferretry/kernel/contract';
import { FerretRecordSchema } from '../ids.ts';

/** Ferrets' declared files (§9.2). Every JSON document has `format: 1` first. */

export const FerretFiles = defineState({
  name: 'ferret',
  path: '*/ferret.json',
  store: 'json',
  format: 1,
  // A record has a folder here, or a machine and the folder's name there: never both, never neither.
  schema: FerretRecordSchema.refine(
    record =>
      record.machine === undefined
        ? record.folder !== undefined && record.machineFolder === undefined
        : record.folder === undefined && record.machineFolder !== undefined,
    'a ferret has a folder on this machine, or a linked machine and a folder name there',
  ),
});

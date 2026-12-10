import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { IsoInstantSchema } from '../records.ts';

/**
 * `purge-mark.json`: written once, BEFORE the first purge tombstone is committed on this machine, and never removed (a
 * tombstone is final). It is what lets a boot know "a purge has happened here" with one small file read, so a machine that
 * never purged never opens the lineage database just to ask (CORE-20). With the mark and no archived ferret, the boot reads the
 * lineage index, because a purged ferret's tombstone lives there and a boot must never hold its record.
 */
export const PurgeMarkFile = defineState({
  name: 'purge-mark',
  path: 'purge-mark.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({ firstAt: IsoInstantSchema }),
  mode: 0o600,
});

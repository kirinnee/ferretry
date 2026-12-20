import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** Only the core boot pass can create an obligation. A closed row never grants another launch. */
export const BootRecoveryRow = z
  .strictObject({
    ferret: z.string().min(1),
    askedAt: z.string().datetime(),
    bootId: z.string().min(1),
    token: z.string().min(1),
    phase: z.enum(['owed', 'starting', 'telling']),
    word: z.strictObject({ key: z.string().min(1), reason: z.string().min(1) }).optional(),
  })
  .refine(row => row.phase !== 'telling' || row.word !== undefined, {
    message: 'a telling recovery needs its fixed word',
  });
export type BootRecoveryRow = z.infer<typeof BootRecoveryRow>;

export const WARDEN_BOOT_RECOVERY = defineState({
  name: 'boot-recovery',
  path: 'boot-recovery.json',
  store: 'json',
  format: 1,
  maxBytes: 64 * 1024,
  onDamaged: { narrower: 'no boot recovery is launched; takeover declines and core retains ownership' },
  schema: z.strictObject({ format: z.literal(1), owed: z.array(BootRecoveryRow) }),
});

import { defineHook, type SharedCredential } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { HarnessKeySchema } from '../ids.ts';
import type { LoginCredentialAnswer } from '../kinds/login.ts';

/** A machine sign-in has no login record. Logins asks the kernel to share its file without reading it. */
export interface MachineCredentialSource {
  credential(): Promise<MachineCredentialAnswer>;
}

/** Companion files carry the same kernel authority as the sign-in file; their keys never grant a destination path. */
export type MachineCredentialAnswer =
  | Exclude<LoginCredentialAnswer, { readonly kind: 'file' }>
  | {
      readonly kind: 'file';
      readonly credential: SharedCredential;
      readonly files?: Readonly<Record<string, SharedCredential>>;
    };

/**
 * The credential for a harness declaring `runtime.signIn: 'machine'`, minted afresh on every launch. Only Logins may
 * provide it; a harness receives the opaque credential in its launch spec and cannot mint its own.
 */
export const MachineCredentials = defineHook('machine.credentials', {
  mode: 'provide',
  key: HarnessKeySchema,
  value: z.custom<MachineCredentialSource>(),
  takers: ['logins'],
});

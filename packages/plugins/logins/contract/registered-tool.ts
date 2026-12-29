import { HarnessKeySchema, LoginKindKeySchema } from '@ferretry/core-ferrets/contract';
import { NonEmptyStringSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * One tool the daemon's registry has, in its own words (`GET /v1/logins/presets` `tools`). `machine`: its own CLI holds the
 * one sign-in for the whole machine, so there is no login to add for it. `accepts`: the login kinds the tool itself says it
 * can spend (`harnessInstall(key).accepts`); absent when it has not said. `ownSignIn`: its plugin signs in from the app (its `sign-in`
 * panel), whether its ferrets spend that sign-in or a key now.
 */
export const RegisteredToolSchema = z.strictObject({
  key: HarnessKeySchema,
  label: NonEmptyStringSchema,
  machine: z.literal(true).optional(),
  ownSignIn: z.literal(true).optional(),
  accepts: z.array(LoginKindKeySchema).readonly().optional(),
});

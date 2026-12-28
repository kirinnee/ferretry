import { z } from 'zod';
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import { SurfaceKeySchema } from '@ferretry/core-vault/contract';
import { DeviceCodeIdSchema } from '../wire.ts';
import { AccountRefSchema } from './accounts.ts';
import { AgentNameSchema, InstantSchema } from './foreign.ts';

/**
 * DEVICE CODES FOR ANY TERMINAL PROGRAM (W3-2; design "Terminal details", RFC 8628): `aws sso login`, `az login --use-device-code`
 * and the like print a short code and an address, and the person approves on their phone. The code is not a secret (the owner
 * types nothing), but it is WHAT A PHISHER WANTS the owner to approve, so the card names who asked (which ferret, which
 * terminal, which PROVEN program) and for what (service and account), and a code at an address that is not the service's own
 * is amber with no one-tap button. EVERY terminal code is amber: nothing read from a pane can be tied to a source a ferret does not
 * control (docs/input-requests.md "Device codes").
 *
 * The code and its address live only in the daemon's memory and on this card. The ask's words, the ferret's answer, the
 * security log and the push carry none of it: agenda text is every ferret's to read.
 */

const DEVICE_CODE_SERVICES = ['github', 'aws', 'gcloud', 'azure', 'other'] as const;
const DeviceCodeServiceSchema = z.enum(DEVICE_CODE_SERVICES);
export type DeviceCodeService = z.infer<typeof DeviceCodeServiceSchema>;

/**
 * Where a request stands. `finished` means only that the program left the terminal or stopped printing the code: Ferretry never
 * learns whether the owner approved, and never says so.
 */
const DeviceCodeStateSchema = z.enum(['waiting', 'finished', 'expired', 'dismissed']);
export type DeviceCodeState = z.infer<typeof DeviceCodeStateSchema>;

/**
 * Why the owner must check a code (every terminal code carries one; none has a one-tap button): the address is not any service's
 * own, the text cannot be tied to the program (always, for a service address), or the screen showed more than one code or address.
 */
const DeviceCodeAmberSchema = z.enum(['host', 'program', 'several']);
export type DeviceCodeAmber = z.infer<typeof DeviceCodeAmberSchema>;

/** THE REQUEST, as the owner's card reads it. Every field is the daemon's observation; a ferret says none of it. */
export const DeviceCodeSchema = z.strictObject({
  id: DeviceCodeIdSchema,
  ferret: z.string().min(1).max(128),
  agentName: AgentNameSchema,
  terminal: SurfaceKeySchema,
  /** The program the kernel proved at the terminal; absent when nothing was proved. Never argv text. */
  program: z.string().min(1).max(64).optional(),
  service: DeviceCodeServiceSchema,
  /** The account the sign-in is for. Removed for a caller without `secrets.use`. */
  account: AccountRefSchema.optional(),
  code: z
    .string()
    .min(4)
    .max(16)
    .regex(/^[A-Z0-9-]+$/u),
  /** The address the program printed, as host and path only (no query, no user, no port): what the button opens. */
  host: z.string().min(1).max(253),
  path: z.string().max(200),
  /** Required: no code read from a terminal is trusted, so there is no state without a warning. */
  amber: DeviceCodeAmberSchema,
  raisedAt: InstantSchema,
  expiresAt: InstantSchema,
  state: DeviceCodeStateSchema,
});
export type DeviceCode = z.infer<typeof DeviceCodeSchema>;

export const DeviceCodeListSchema = z.strictObject({ requests: z.array(DeviceCodeSchema).max(64).readonly() });
export type DeviceCodeList = z.infer<typeof DeviceCodeListSchema>;

/** What the ask on the agenda says (never the code, the address or the account): who asked and which service. */
export function deviceCodeAskWords(
  request: Pick<DeviceCode, 'agentName' | 'terminal' | 'program' | 'service'>,
  serviceLabel: string,
): {
  readonly ferretDoes: string;
  readonly why: string;
  readonly context: string;
  readonly howToResolve: string;
} {
  const program = request.program === undefined ? 'a program that is not proved' : request.program;
  return {
    // The title is `<ferret> needs a device sign-in`; the service is in the sentence under it and whole in the details.
    ferretDoes: 'needs a device sign-in',
    why: `Approve the sign-in${request.service === 'other' ? '' : ` to ${clipAtWord(serviceLabel, 40)}`} on your phone only if you asked for it.`,
    context: [
      `Service: ${serviceLabel}`,
      `${request.agentName} started ${program} in its terminal ${request.terminal}, and it printed a device code.`,
      'Open this request to see the code and check it before you approve anything on your phone.',
    ].join('\n'),
    howToResolve:
      'Check that you asked for this. Approve it on your phone only if you did. Choose Not me to stop it. It closes when the program leaves the terminal.',
  };
}

import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import type { ToolHandler } from '@ferretry/kernel/manifest';
import { type OwnerReachView, ownerReachRefusal } from '@ferretry/core-vault/contract';
import { z } from 'zod';
import type { PasswordChangeResult } from '../../../contract/routes/index.ts';
import type { PasswordChanges } from './service.ts';

/**
 * THE `change_password` TOOL (W4-1b): a ferret's call only. It names an account (its id or its label) and may name the site when the
 * account has several; it can only RAISE the owner's one request. The answer is the request to wait for, or how the change ended: a
 * label, a host or a fixed sentence, never a username, a password or any part of one. The redactor is the second wall.
 */
const ChangePasswordCallSchema = z.strictObject({
  account: z.string().trim().min(1).max(128),
  site: z.string().trim().min(1).max(253).optional(),
});

const NOT_AN_AGENT =
  'Only an agent calls change_password: the owner changes a password with fy account password change.';
const CALL_WORDS =
  'Name the account to change (its label), and the site only when it signs in at several. Never a password.';

/** The sentence a ferret reads for one answer. */
export function changePasswordWords(result: PasswordChangeResult): string {
  switch (result.status) {
    case 'waiting':
      return `Waiting on the owner: request ${result.request} is open for them to answer. Nothing is changed until they say yes. Wait with input_wait, then call change_password again to read how it ended.`;
    case 'started':
      return `Started for ${result.account.label} on ${result.host}.`;
    case 'changed':
      return `Changed: the password of ${result.account.label} on ${result.host} is new, and a fresh sign-in with it worked.`;
    case 'stopped':
      return `Stopped: ${result.why}`;
  }
}

export function changePasswordToolHandler(
  service: Pick<PasswordChanges, 'ask'>,
  redact: (text: string) => Promise<string>,
  /** Asks' one rule: may this ferret reach the owner itself? Required, so no wiring leaves the door open; no answer refuses. */
  ownerReach: (ferret: string) => Promise<OwnerReachView | undefined>,
  /** Ferretry's own item for a ferret with nobody above it: the ask in words, never a value. */
  passToOwner?: (ferret: string, question: string) => Promise<unknown>,
): ToolHandler {
  return async (call, input) => {
    if (!isFerretCall(call)) return { text: NOT_AN_AGENT, isError: true };
    const ferret = ferretOf(call);
    if (ferret === undefined) return { text: NOT_AN_AGENT, isError: true };
    const parsed = ChangePasswordCallSchema.safeParse(input ?? {});
    if (!parsed.success) return { text: CALL_WORDS, isError: true };
    // A password change is a ferret's own ask of the owner: a ferret that works by itself tells its lead instead, and nothing is raised.
    const refusal = await ownerReachRefusal(
      await ownerReach(ferret).catch(() => undefined),
      {
        lead: `I need the owner to say yes to changing the password of ${parsed.data.account}${parsed.data.site === undefined ? '' : ` on ${parsed.data.site}`}.`,
      },
      async question => await passToOwner?.(ferret, question),
    );
    if (refusal !== undefined) return { text: await redact(refusal), isError: true };
    const result = await service.ask(ferret, parsed.data.account, parsed.data.site);
    return { text: await redact(changePasswordWords(result)), isError: result.status === 'stopped', data: result };
  };
}

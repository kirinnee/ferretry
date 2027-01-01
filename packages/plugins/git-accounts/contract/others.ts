/**
 * STAND-INS for plugin contracts this one may not depend on, as in Pulls and Agenda (`contract/others.ts` there): the generator matches ports by
 * name. Only what is used is restated: Access's devices that are paired now, for a yes that lasts, and Conversation's send, for the one notice.
 */
import { definePort } from '@ferretry/kernel/contract';

export interface AccessDevicesApi {
  devices(): Promise<readonly { readonly id: string }[]>;
}
export const AccessPort = definePort<AccessDevicesApi>('access');

export interface ConversationNoticeApi {
  /** Conversation takes this caller from Git accounts alone, records the words as the daemon's, and never starts a stopped ferret for them. */
  send(
    ferret: string,
    caller: { readonly kind: 'git-accounts' },
    request: { readonly message: string; readonly label: 'fyi' },
  ): Promise<{ readonly ok: boolean }>;
}
export const ConversationPort = definePort<ConversationNoticeApi>('conversation');

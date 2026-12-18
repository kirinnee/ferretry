import {
  type AskId as AgendaId,
  REQUEST_PUSH_BODY,
  REQUEST_PUSH_KIND,
  REQUEST_PUSH_TITLE,
  requestNotificationPath,
} from '@ferretry/core-asks/contract/v2';
import type { UsesHandle } from '@ferretry/kernel/manifest';
import type { AccessApi } from '@ferretry/plugin-access/contract';
import type { PhoneApprovalPushPort } from '../../lib/phone-approval/ports.ts';

/** The tag the push of one approval goes out under (`pa-<id>`), so its clear takes down exactly that line (I208). */
export const phoneApprovalTag = (id: string): string => `pa-${id}`;

/**
 * AN APPROVE-ON-PHONE CARD'S PUSH, through Access (docs/input-requests.md, "Approve on your phone"): ONE, at the raise, at
 * HIGH priority and held by the push service no longer than the card has left. It says only "A ferret needs your
 * approval" (owner ruling 17 Dec 2026, reversing !A171): no ferret, account, site or number reaches a lock screen, and a
 * new number sends nothing, because there is nothing new to say. It is a `request` kind, so the worker never groups it
 * and keeps it until acted on. When the card settles,
 * {@link clear} takes the line down on every device, so the push lasts no longer than the card (I208).
 *
 * Access off or unreadable: nothing is pushed and nothing is said to have been. Both calls are total.
 */
export class AccessPhoneApprovalPush implements PhoneApprovalPushPort {
  constructor(private readonly access: UsesHandle<AccessApi>) {}

  async push(
    ferret: string,
    askId: string,
    approval: { readonly id: string; readonly secondsLeft: number },
  ): Promise<void> {
    if (approval.secondsLeft <= 0) return;
    await this.access
      .current()
      ?.buzz({
        tag: phoneApprovalTag(approval.id),
        title: REQUEST_PUSH_TITLE,
        body: REQUEST_PUSH_BODY,
        kind: REQUEST_PUSH_KIND,
        url: requestNotificationPath(askId as AgendaId),
        urgency: 'high',
        ferret,
        ttlSeconds: approval.secondsLeft,
      })
      .catch(() => undefined);
  }

  async clear(ferret: string, approvalId: string): Promise<void> {
    await this.access
      .current()
      ?.clear?.([phoneApprovalTag(approvalId)], undefined, ferret)
      .catch(() => undefined);
  }
}

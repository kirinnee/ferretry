/**
 * THE CARDS OF THIS KIND ON A MACHINE WHOSE AGENDA IS OFF. The ask list this kind reads is Agenda's route, so there is none to read;
 * but a phone approval and a device code run out within minutes, and both are raised as notices, which the machine's count of what
 * waits on the owner leaves out: nothing else would say them. Both lists are Accounts' own routes, so they are read here. The other
 * cards (a recipe, a 2FA key, a copy to save) are asks the count does hold; they stay on Asks' own page.
 *
 * No ask id is known here, so a card is named by its own request id: `openRequest` finds it by that.
 */
import { DaemonCallError, type RequestCard } from '@ferretry/app';
import type { DeviceCode, PhoneApproval } from '../../../contract/routes/index.ts';
import { deviceCodeCardModel } from '../../lib/device-code-card.ts';
import { phoneFacts, REQUEST_TITLE, requestRank } from '../../lib/sign-in-request.ts';
import type { AccountsClient } from '../../shell.tsx';
import { listDeviceCodes, listPhoneApprovals } from '../accounts/accounts-api.ts';
import { DeviceCodeHost } from './device-code-host.tsx';
import { PhoneApprovalHost } from './phone-approval-host.tsx';
import { RequestHeader } from './request-header.tsx';

/** Whether a call was refused because the plugin that serves it does not run on that machine (the client never sent it). */
export const pluginIsPaused = (reason: unknown): boolean =>
  reason instanceof DaemonCallError && reason.code === 'plugin_paused';

const phoneCard = (client: AccountsClient, approval: PhoneApproval): RequestCard => ({
  key: approval.id,
  ask: approval.id,
  pending: true,
  raisedAsNotice: true,
  rank: requestRank('phone-approval'),
  raisedAt: approval.raisedAt,
  title: REQUEST_TITLE['phone-approval'],
  render: ({ onDone }) => (
    <div className="flex min-w-0 flex-col gap-3" data-request-card="phone-approval">
      <RequestHeader facts={phoneFacts(approval)} />
      <PhoneApprovalHost approvalId={approval.id} client={client} ferret={approval.sessionId} onDone={onDone} />
    </div>
  ),
});

const codeCard = (client: AccountsClient, request: DeviceCode): RequestCard => ({
  key: request.id,
  ask: request.id,
  pending: true,
  raisedAsNotice: true,
  rank: requestRank('phone-approval'),
  raisedAt: request.raisedAt,
  // The card itself is headed "GitHub sign-in"; the dialog around it and the line on the first page say what is waiting.
  title: `Code for ${deviceCodeCardModel(request).title}`,
  render: () => (
    <div className="flex min-w-0 flex-col gap-3" data-request-card="device-code">
      <DeviceCodeHost client={client} ferret={request.ferret} requestId={request.id} />
    </div>
  ),
});

/**
 * Every phone approval and device code still waiting. When one list cannot be read the other's cards are still given (an approval runs
 * out in minutes); with no card to give, the read fails: it is never "none".
 */
export async function cardsWithoutAgenda(client: AccountsClient): Promise<readonly RequestCard[]> {
  const lists = await Promise.allSettled([
    listPhoneApprovals(client, { quiet: true }).then(({ approvals }) =>
      approvals.filter(each => each.state === 'waiting').map(each => phoneCard(client, each)),
    ),
    listDeviceCodes(client, { quiet: true }).then(({ requests }) =>
      requests.filter(each => each.state === 'waiting').map(each => codeCard(client, each)),
    ),
  ]);
  const cards = lists.flatMap(list => (list.status === 'fulfilled' ? list.value : []));
  const broken = lists.find(list => list.status === 'rejected');
  if (cards.length === 0 && broken !== undefined) throw broken.reason;
  return cards;
}

import { AGENDA_PUSH_BODY_LENGTH, clipAtWord } from '@ferretry/core-asks/contract/v2';
import type { OwnerValueTarget } from '@ferretry/core-gate/contract';
import { auditShortId } from '@ferretry/core-gate/contract';
import type { AccessApi } from '../../../contract/index.ts';

/** The existing push path, addressed to the owner's other devices. No value enters this function. */
export async function ownerValueAlert(
  access: Pick<AccessApi, 'devices' | 'buzz'>,
  event: { readonly device: string; readonly target: OwnerValueTarget },
): Promise<void> {
  const { device, target } = event;
  const named = (await access.devices()).find(each => each.id === device);
  const who = named?.name ?? `A device without a name (${auditShortId(device)})`;
  if (target.kind === 'export') {
    const shown = target.accounts.slice(0, 3).map(account => clipAtWord(account, 30));
    const more = target.accounts.length > shown.length ? ' and other selected accounts' : '';
    await access.buzz({
      tag: 'owner-export',
      title: 'Accounts were exported',
      body: clipAtWord(`${clipAtWord(who, 40)} exported ${shown.join(', ')}${more}`, AGENDA_PUSH_BODY_LENGTH),
      url: '/',
      exceptDevice: device,
    });
    return;
  }
  const field =
    target.kind === 'account'
      ? `${target.account} · ${target.fieldLabel ?? target.field}`
      : `${target.name} · ${target.scope}${target.scopeId === undefined ? '' : `:${target.scopeId}`}`;
  await access.buzz({
    tag: 'owner-reveal',
    title: 'A value was revealed',
    body: clipAtWord(`${clipAtWord(who, 40)} revealed ${field}`, AGENDA_PUSH_BODY_LENGTH),
    url: '/',
    exceptDevice: device,
  });
}

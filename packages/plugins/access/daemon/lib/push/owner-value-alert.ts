import type { OwnerValueTarget } from '@ferretry/core-gate/contract';
import type { AccessApi } from '../../../contract/index.ts';

/** The existing push path, addressed to the owner's other devices. No value enters this function. */
export async function ownerValueAlert(
  access: Pick<AccessApi, 'devices' | 'buzz'>,
  event: { readonly device: string; readonly target: OwnerValueTarget },
): Promise<void> {
  const { device, target } = event;
  const named = (await access.devices()).find(each => each.id === device);
  if (target.kind === 'export') {
    await access.buzz({
      tag: 'owner-export',
      title: 'Accounts were exported',
      body: `${named?.name ?? 'A device'} exported ${target.accounts.slice(0, 3).join(', ')}${target.accounts.length > 3 ? ' and other selected accounts' : ''}`,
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
    body: `${named?.name ?? 'A device'} revealed ${field}`,
    url: '/',
    exceptDevice: device,
  });
}

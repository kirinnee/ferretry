import type { OwnerValueTarget } from '@ferretry/core-gate/contract';
import type { AccessApi } from '../../../contract/index.ts';

/** The existing push path, addressed to the owner's other devices. No value enters this function. */
export async function ownerValueAlert(
  access: Pick<AccessApi, 'devices' | 'buzz'>,
  event: { readonly device: string; readonly target: OwnerValueTarget },
): Promise<void> {
  const { device, target } = event;
  const named = (await access.devices()).find(each => each.id === device);
  const field =
    target.kind === 'account'
      ? `${target.account} · ${target.fieldLabel ?? target.field}`
      : `${target.name} · ${target.scope}${target.scopeId === undefined ? '' : `:${target.scopeId}`}`;
  await access.buzz({
    tag: 'owner-reveal',
    title: 'A value was revealed',
    body: `${named?.name ?? device} revealed ${field}`,
    url: '/',
    exceptDevice: device,
  });
}

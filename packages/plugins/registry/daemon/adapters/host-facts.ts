import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  HOSTED_APP_ORIGIN,
  HOSTED_RELAY_DIRECTORY_ORIGIN,
  type ConnectionAdvertisement,
  type ConnectionsApi,
} from '@ferretry/plugin-connections/contract';
import type { UsesHandle } from '@ferretry/kernel/manifest';
import type { RegistrySigningIdentity } from '../lib/relay-wire/signatures.ts';

/** The kernel's public identity, plus the link-store request signer the kernel has not published yet. */
export type RegistryKernel = KernelPorts & {
  readonly signer: KernelPorts['signer'] & Partial<Pick<RegistrySigningIdentity['signer'], 'signLinkStoreRequest'>>;
};

/** What Connections says about this machine's reach right now; `undefined` when Connections is off. */
export function connectionFacts(handle: UsesHandle<ConnectionsApi>) {
  return (): ConnectionAdvertisement | undefined => handle.current()?.advertisement();
}

/** The hosted app is where every registry and share link points: a constant, so a link is never made without an origin. */
export const APP_ORIGIN = HOSTED_APP_ORIGIN;
/** The shared directory a link store is discovered from when the owner names none. */
export const DIRECTORY_ORIGIN = HOSTED_RELAY_DIRECTORY_ORIGIN;

import { Carriers, CORE_IDS, SessionModes } from '@ferretry/kernel/contract';

/** This plugin's own id: also the signer's allow-list entry, the root's owner and the log scope. */
export const PLUGIN_HOST_ID = 'plugin-host';

/**
 * The plugins no added plugin can replace, and whose client half no daemon ever serves: the core pieces, and every
 * plugin that takes a security-path hook (carriers, session modes: Connections, Access, Catalogs). Pairing and the
 * passkey screens live in them, and run only from the signed app (a passkey cannot run in a sealed frame anyway).
 * Derived from the kernel's own hook allow-lists, so there is no second list to forget.
 */
export const SECURITY_PATH_IDS: ReadonlySet<string> = new Set<string>([
  ...CORE_IDS,
  ...(Carriers.takers ?? []),
  ...(SessionModes.takers ?? []),
]);

/** Whether `id` is a security-path plugin: never replaced by an added one, its client half never fetched from a daemon. */
export const isSecurityPath = (id: string): boolean => SECURITY_PATH_IDS.has(id);

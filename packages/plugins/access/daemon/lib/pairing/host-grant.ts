import { type HostEnroller, HostNameSchema } from '@ferretry/core-gate/contract';

/**
 * Whether Gate would take this as a host's name. Asked BEFORE the code is consumed: a pairing name may be up to 100
 * characters and a host name up to 64, so a name that does not fit must leave the code usable for a corrected one.
 */
export const hostNameFits = (name: string): boolean => HostNameSchema.safeParse(name).success;

/**
 * Redeeming a `--host` code (FT-5): the host key the session proved is handed to Gate, which owns what a paired host IS.
 * The id comes back, or nothing when Gate refused it (a reserved name, a key already paired, too many hosts, not saved)
 * or is not there at all; every one of those is the same refusal a wrong code gets, so the peer learns nothing from it.
 */
export async function pairHost(
  hosts: HostEnroller | undefined,
  name: string,
  key: string,
): Promise<string | undefined> {
  if (hosts === undefined) return undefined;
  try {
    const enrolled = await hosts.enroll({ name, key });
    return enrolled.ok ? enrolled.host.id : undefined;
  } catch {
    return undefined;
  }
}

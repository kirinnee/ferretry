import type { HostEnroller } from '@ferretry/core-gate/contract';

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

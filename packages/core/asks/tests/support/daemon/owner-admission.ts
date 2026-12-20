import type { Admission, CallStanding } from '@ferretry/kernel/contract';

/** An Admission that lets every request in as the host's owner (the admin token at the machine), standing and all. */
export function ownerAdmission(): Admission {
  const standing = {
    actor: 'admin-cli',
    credential: { kind: 'authenticated', tokenClass: 'admin' },
  } as unknown as CallStanding;
  return {
    admit: () => ({ outcome: 'admitted', standing, actor: 'owner-tools' }),
    readmit: () => true,
    inventory: (_request: unknown, entries: unknown) => entries,
  } as unknown as Admission;
}

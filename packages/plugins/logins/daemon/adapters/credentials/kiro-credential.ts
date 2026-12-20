import type { MachineCredentialSource } from '@ferretry/core-ferrets/contract';

/**
 * The machine's Kiro sign-in (`signIn: host`). kiro-cli keeps it in its own data folder and reads it itself, so there is no
 * credential file to place and nothing to share: Logins answers `none`, and opens nothing. Whether the machine is signed in is
 * asked by Kiro with the sealed, exit-only `kiro-cli whoami` (start decision and every launch), never here.
 */
export const kiroCredentialSource: MachineCredentialSource = {
  async credential() {
    return { kind: 'none' };
  },
};

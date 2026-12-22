/**
 * What Accounts lends the plugins that keep SSH keys (`SshAgentsPort`): a supervisor over THEIR folder and a fresh ed25519
 * key. The spawn, clock and log are the borrower's own; the folder, the pinned `known_hosts` text and the refusal are its
 * too (`SshAgentPolicy`). Nothing here answers a private key.
 *
 * ONE LOAN PER BORROWER, built for the plugin the kernel names (`perNeeder`), and the loan lends nothing but scoped
 * supervisors: a supervisor is a plain object of its own methods (never the class instance), it signals only children it
 * started itself, and no process table, listing or sweep is reachable through it. A folder is claimed by the first borrower
 * that supervises it and refused to every other, so a borrower cannot point a supervisor at another plugin's agents.
 */
import { ApiError } from '@ferretry/kernel/contract';
import type { SshAgentsApi, SshAgentSupervisor } from '../../../contract/ssh-agents.ts';
import { AgentSupervisor } from './agents.ts';
import { generateEd25519 } from './openssh.ts';

/** Which borrower owns which folder: shared by every loan of one daemon, written only by {@link sshAgentsFor}. */
export type FolderClaims = Map<string, string>;

/** Only the interface's methods, bound: nothing else of the class (fields, helpers) is reachable from a borrower. */
const scoped = (supervisor: AgentSupervisor): SshAgentSupervisor => {
  const methods: SshAgentSupervisor = {
    socketFor: (id, privateKey) => supervisor.socketFor(id, privateKey),
    stop: id => supervisor.stop(id),
    release: id => supervisor.release(id),
    stopAll: () => supervisor.stopAll(),
    socketPath: id => supervisor.socketPath(id),
    publicKeyFile: (id, publicKey) => supervisor.publicKeyFile(id, publicKey),
    knownHostsFile: () => supervisor.knownHostsFile(),
  };
  return Object.freeze(methods);
};

/** The loan built for `borrower` (the kernel's id of the plugin that uses the port). */
export function sshAgentsFor(borrower: string, claims: FolderClaims): SshAgentsApi {
  const loan: SshAgentsApi = {
    supervise: options => {
      const owner = claims.get(options.folder.path);
      if (owner !== undefined && owner !== borrower)
        throw new ApiError(403, 'that folder belongs to another plugin', 'folder_not_yours');
      claims.set(options.folder.path, borrower);
      return scoped(
        new AgentSupervisor(
          options.spawn,
          options.folder,
          options.clock,
          options.log,
          options.programs,
          options.policy,
        ),
      );
    },
    generateKey: generateEd25519,
  };
  return Object.freeze(loan);
}

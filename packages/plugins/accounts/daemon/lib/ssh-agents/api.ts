/**
 * What Accounts lends the plugins that keep SSH keys (`SshAgentsPort`): a supervisor over THEIR folder, the stable name of a
 * key's agent, and a fresh ed25519 key. The spawn, clock and log are the borrower's own; the folder, the pinned
 * `known_hosts` text and the refusal are its too (`SshAgentPolicy`). Nothing here answers a private key.
 */
import type { SpawnPort } from '@ferretry/kernel/contract';
import type { AgentProcessTable, SshAgentsApi } from '../../../contract/ssh-agents.ts';
import { agentKey } from './agent-key.ts';
import { AgentSupervisor } from './agents.ts';
import { generateEd25519 } from './openssh.ts';

export interface SshAgentsHost {
  /** The host's process table for the boot sweep, over the borrower's own spawn. */
  readonly processTable: (spawn: Pick<SpawnPort, 'run'>) => AgentProcessTable;
  /** This daemon's uid and pid: the sweep ends only agents of this uid, and never the daemon itself. */
  readonly uid: number;
  readonly self: number;
}

export function sshAgentsApi(host: SshAgentsHost): SshAgentsApi {
  return {
    supervise: options =>
      new AgentSupervisor(
        options.spawn,
        options.folder,
        options.clock,
        options.log,
        options.programs,
        { table: options.processes ?? host.processTable(options.spawn), uid: host.uid, self: host.self },
        options.policy,
      ),
    agentKey,
    generateKey: generateEd25519,
  };
}

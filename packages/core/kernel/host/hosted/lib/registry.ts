import type { BusPeer, ProcessKind, ProcessState, ProcessStatus, SendableApi } from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';
import type { HostedPort } from '../../../contract/ports/hosted.ts';
import type { HostedSupervisor } from './supervisor.ts';

/** What the registry asks of a process: a peer, and the state it is in. A supervisor is one; so is a Tail host linked from another machine. */
export interface RegisteredSupervisor {
  peer: HostedSupervisor['peer'];
  status(): Pick<ProcessStatus, 'state'>;
}

interface Entry {
  readonly owner: PluginId;
  readonly supervisor: RegisteredSupervisor;
  readonly listeners: Set<(state: ProcessState) => void>;
}

/**
 * WHO OWNS WHICH HOSTED PROCESS, and the one door a plugin reaches its own through. The kernel registers a process with its
 * owner; {@link HostedRegistry.portFor} then hands a plugin a read-only port that answers only for what that plugin owns.
 * A supervisor's state hook calls {@link HostedRegistry.notify}.
 */
export class HostedRegistry {
  private readonly entries = new Map<ProcessKind, Entry>();

  register(kind: ProcessKind, owner: PluginId, supervisor: RegisteredSupervisor): void {
    this.entries.set(kind, { owner, supervisor, listeners: new Set() });
  }

  /** The plugin that owns `kind`, or nothing when no process of that kind is registered. */
  ownerOf(kind: ProcessKind): PluginId | undefined {
    return this.entries.get(kind)?.owner;
  }

  /**
   * Drops `supervisor`'s entry, and tells its listeners it is `stopped` first. Only that process's own entry goes: a newer one registered
   * under the same kind (a host that linked again) stays.
   */
  unregister(kind: ProcessKind, supervisor: RegisteredSupervisor): void {
    if (this.entries.get(kind)?.supervisor !== supervisor) return;
    this.notify(kind, 'stopped');
    this.entries.delete(kind);
  }

  /** The state of `kind` moved: tells whoever listens. A listener that throws never stops the others. */
  notify(kind: ProcessKind, state: ProcessState): void {
    for (const listener of [...(this.entries.get(kind)?.listeners ?? [])]) {
      try {
        listener(state);
      } catch {
        // one listener's failure is its own
      }
    }
  }

  portFor(plugin: PluginId): HostedPort {
    const own = (kind: string): Entry | undefined => {
      const entry = this.entries.get(kind as ProcessKind);
      return entry?.owner === plugin ? entry : undefined;
    };
    return {
      peer: <Remote extends SendableApi<Remote>>(kind: string): BusPeer<Remote> | undefined => {
        const entry = own(kind);
        return entry?.supervisor.peer<Remote>({ caller: plugin, principal: { kind: 'owner' } });
      },
      onState: (kind, listener): Cancel => {
        const entry = own(kind);
        if (entry === undefined) return () => undefined;
        entry.listeners.add(listener);
        listener(entry.supervisor.status().state);
        return () => entry.listeners.delete(listener);
      },
    };
  }
}

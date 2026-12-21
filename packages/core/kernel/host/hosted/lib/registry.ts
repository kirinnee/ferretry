import type { BusPeer, ProcessKind, ProcessState, ProcessStatus, SendableApi } from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';
import type { HostedPort } from '../../../contract/ports/hosted.ts';
import { JoinedPeers } from './confined-peer.ts';
import { ForwardingPeer } from './forwarding-peer.ts';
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
  /** The one peer the owner keeps, whatever the process does (see {@link ForwardingPeer}). */
  readonly forwarding: ForwardingPeer<never>;
  /** The confined peers of the plugins that JOIN this process (`tail.joins`): never its owner. */
  readonly joined: JoinedPeers;
}

/**
 * WHO OWNS WHICH HOSTED PROCESS, and the one door a plugin reaches its own through. The kernel registers a process with its
 * owner; {@link HostedRegistry.portFor} then hands a plugin a read-only port that answers only for what that plugin owns.
 * A supervisor's state hook calls {@link HostedRegistry.notify}.
 */
export class HostedRegistry {
  private readonly entries = new Map<ProcessKind, Entry>();

  register(kind: ProcessKind, owner: PluginId, supervisor: RegisteredSupervisor): void {
    const forwarding = new ForwardingPeer<never>(() =>
      supervisor.peer<never>({ caller: owner, principal: { kind: 'owner' } }),
    );
    if (supervisor.status().state === 'up') forwarding.attach();
    const joined = new JoinedPeers(supervisor, supervisor.status().state === 'up');
    this.entries.set(kind, { owner, supervisor, listeners: new Set(), forwarding, joined });
  }

  /** The plugin that owns `kind`, or nothing when no process of that kind is registered. */
  ownerOf(kind: ProcessKind): PluginId | undefined {
    return this.entries.get(kind)?.owner;
  }

  /** The state of `kind` moved: tells whoever listens. A listener that throws never stops the others. */
  notify(kind: ProcessKind, state: ProcessState): void {
    const entry = this.entries.get(kind);
    if (state === 'up') {
      entry?.forwarding.attach();
      entry?.joined.attach();
    } else {
      entry?.forwarding.detach();
      entry?.joined.detach();
    }
    for (const listener of [...(entry?.listeners ?? [])]) {
      try {
        listener(state);
      } catch {
        // one listener's failure is its own
      }
    }
  }

  /** `joins` is the hosted word the plugin's manifest says it joins (`tail.joins`): a process it does not own, reached only by its own names. */
  portFor(plugin: PluginId, joins?: string): HostedPort {
    const own = (kind: string): Entry | undefined => {
      const entry = this.entries.get(kind as ProcessKind);
      return entry?.owner === plugin ? entry : undefined;
    };
    const joinedEntry = (kind: string): Entry | undefined =>
      // A host linked from another machine is `tails@<id>`: a join names a plain kind, never one of those.
      joins !== undefined && kind === joins && !kind.includes('@') && own(kind) === undefined
        ? this.entries.get(kind as ProcessKind)
        : undefined;
    return {
      peer: <Remote extends SendableApi<Remote>>(kind: string): BusPeer<Remote> | undefined => {
        const joined = joinedEntry(kind);
        if (joined !== undefined) return joined.joined.peerFor(plugin) as unknown as BusPeer<Remote>;
        return own(kind)?.forwarding.peer as unknown as BusPeer<Remote> | undefined;
      },
      onState: (kind, listener): Cancel => {
        const entry = own(kind) ?? joinedEntry(kind);
        if (entry === undefined) return () => undefined;
        try {
          listener(entry.supervisor.status().state);
        } catch {
          // A listener that cannot take its first state is not kept: it would only fail again at every change.
          return () => undefined;
        }
        entry.listeners.add(listener);
        return () => entry.listeners.delete(listener);
      },
    };
  }
}

/** One foreground OpenSSH agent for one owner grant. Its key is destination- and lifetime-constrained at the agent itself.
 * Every revocation kills that exact child. Debug stderr is drained in memory only; only successful-signature counts survive.
 */
import type { ChildHandle, Clock, SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { knownHostsOf, type SshServerRecord } from '../../../contract/routes/index.ts';
import type { AgentRestriction } from './agent-wire.ts';
import type { SshGrantLease } from './grants.ts';

export interface GrantFolder {
  readonly path: string;
  publish(name: string, text: string): Promise<void>;
  destroy(): Promise<void>;
  /** Remove the listening pathname immediately; existing connections still require confirmed process exit. */
  disconnect?(): Promise<void>;
}
export interface GrantAgentKit {
  readonly socket: string;
  readonly publicKeyFile: string;
  readonly knownHosts: string;
}
type GrantAgentEvent = Pick<SshGrantLease, 'ferret' | 'account' | 'server'> &
  (
    | { readonly kind: 'started' }
    | { readonly kind: 'ended'; readonly reason: string; readonly signatures: number | 'unknown' }
    | { readonly kind: 'refused'; readonly reason: string }
    | {
        readonly kind: 'unconfirmed';
        readonly pid: number;
        readonly exitConfirmed: boolean;
        readonly socketRemovalConfirmed: boolean;
      }
  );
interface Deps {
  readonly spawn: Pick<SpawnPort, 'start'>;
  readonly program: () => Promise<string>;
  readonly createFolder: () => Promise<GrantFolder>;
  readonly load: (
    socket: string,
    pid: number,
    key: () => Promise<string | undefined>,
    restriction: AgentRestriction,
  ) => Promise<void>;
  readonly clock: Pick<Clock, 'after' | 'nowMs'> & Partial<Pick<Clock, 'sleep'>>;
  readonly audit: (event: GrantAgentEvent) => Promise<void>;
  /** Only true for an installed agent version whose successful-signature marker is known. Otherwise zero is unknown. */
  readonly markerKnown?: () => Promise<boolean>;
  readonly isLive?: (lease: SshGrantLease) => boolean;
  readonly invalidate?: (lease: SshGrantLease) => void;
}
interface Entry {
  readonly lease: SshGrantLease;
  readonly stamp: string;
  ready: Promise<GrantAgentKit>;
  child?: ChildHandle;
  folder?: GrantFolder;
  cancel?: () => void;
  drain?: Promise<void>;
  ending?: Promise<void>;
  reason?: string;
  loaded: boolean;
  signatures: number;
  markerKnown: boolean;
  exitConfirmed?: boolean;
  socketRemovalConfirmed?: boolean;
  disconnected?: Promise<void>;
}
const unavailable = () => new Error('The SSH grant is no longer live. Ask the owner to approve SSH again.');
const names = (lease: SshGrantLease) => ({ ferret: lease.ferret, account: lease.account, server: lease.server });

export class GrantAgents {
  readonly #entries = new Map<string, Entry>();
  readonly #revoked = new Set<string>();
  readonly #ending = new Set<Promise<void>>();
  readonly #retiring = new Set<Entry>();
  #stopped = false;
  constructor(private readonly deps: Deps) {}

  forGrant(
    lease: SshGrantLease,
    server: SshServerRecord,
    publicKey: string,
    privateKey: () => Promise<string | undefined>,
  ): Promise<GrantAgentKit> {
    if (this.#stopped || this.#revoked.has(lease.id) || lease.expiresAt <= this.deps.clock.nowMs())
      return Promise.reject(unavailable());
    const stamp = JSON.stringify([server, publicKey]);
    const held = this.#entries.get(lease.id);
    if (held !== undefined) {
      if (held.stamp !== stamp) {
        void this.#end(held, 'server-or-key-changed');
        return Promise.reject(unavailable());
      }
      return held.ready;
    }
    const entry: Entry = {
      lease,
      stamp,
      ready: Promise.resolve(undefined as never),
      loaded: false,
      signatures: 0,
      markerKnown: false,
    };
    this.#entries.set(lease.id, entry);
    entry.cancel = this.deps.clock.after(milliseconds(lease.expiresAt - this.deps.clock.nowMs()), () => {
      void this.#end(entry, 'expired');
    });
    entry.ready = this.#start(entry, server, publicKey, privateKey).catch(async error => {
      await this.#end(entry, 'load-failed');
      await this.deps
        .audit({
          kind: 'refused',
          ...names(lease),
          reason:
            error instanceof Error && error.message.includes('agent peer')
              ? 'agent-peer-mismatch'
              : 'agent-unavailable',
        })
        .catch(() => undefined);
      // Errors from a decoder or subprocess never expose the key's bytes.
      throw new Error(
        error instanceof Error && error.message.includes('OpenSSH 8.9')
          ? error.message
          : 'Ferretry could not start a verified destination-constrained SSH agent. OpenSSH 8.9 or newer is required.',
      );
    });
    return entry.ready;
  }

  #live(entry: Entry): void {
    if (
      entry.reason !== undefined ||
      this.#stopped ||
      entry.lease.expiresAt <= this.deps.clock.nowMs() ||
      this.deps.isLive?.(entry.lease) === false
    )
      throw unavailable();
  }

  async #start(
    entry: Entry,
    server: SshServerRecord,
    publicKey: string,
    privateKey: () => Promise<string | undefined>,
  ): Promise<GrantAgentKit> {
    this.#live(entry);
    const folder = await this.deps.createFolder();
    entry.folder = folder;
    if (entry.reason !== undefined) {
      await folder.destroy();
      throw unavailable();
    }
    this.#live(entry);
    const socket = `${folder.path}/agent.sock`;
    if (Buffer.byteLength(socket) > 100) throw new Error('The SSH grant folder is too long');
    await folder.publish('key.pub', `${publicKey.trim()}\n`);
    await folder.publish('known_hosts', knownHostsOf(server));
    entry.markerKnown = (await this.deps.markerKnown?.().catch(() => false)) ?? false;
    this.#live(entry);
    const lifetime = Math.floor((entry.lease.expiresAt - this.deps.clock.nowMs()) / 1_000);
    if (lifetime < 1) throw unavailable();
    // Recheck the pinned executable after all asynchronous preparation, immediately before starting the key receiver.
    const program = await this.deps.program();
    this.#live(entry);
    const child = this.deps.spawn.start(program, ['-d', '-a', socket, '-t', String(lifetime)], {
      sealed: true,
      ownGroup: true,
    });
    entry.child = child;
    void child.stdout.pipeTo(new WritableStream()).catch(() => undefined);
    let tail = '';
    const decoder = new TextDecoder();
    entry.drain = child.stderr
      .pipeTo(
        new WritableStream<Uint8Array>({
          write: chunk => {
            // Never store, forward or log debug output. Bound incomplete lines, and match whole lines only.
            const lines = (tail + decoder.decode(chunk, { stream: true })).split('\n');
            tail = (lines.pop() ?? '').slice(-4_096);
            for (const line of lines)
              if (/^debug[123]: process_sign_request2: good signature\r?$/u.test(line)) {
                entry.signatures++;
                entry.markerKnown = true;
              }
          },
        }),
      )
      .catch(() => {
        entry.markerKnown = false;
      });
    void child.exited.then(
      () => this.#end(entry, 'agent-exited'),
      () => this.#end(entry, 'agent-exited'),
    );
    const thisClock = this.deps.clock;
    for (let attempt = 0; ; attempt++) {
      this.#live(entry);
      const seconds = Math.floor((entry.lease.expiresAt - this.deps.clock.nowMs()) / 1_000);
      if (seconds < 1) throw unavailable();
      try {
        await this.deps.load(
          socket,
          child.pid,
          async () => {
            this.#live(entry);
            const key = await privateKey();
            this.#live(entry);
            return key;
          },
          {
            user: server.user,
            host: server.host,
            hostKeys: server.hostKeys ?? [],
            get lifetimeSeconds() {
              return Math.floor((entry.lease.expiresAt - thisClock.nowMs()) / 1_000);
            },
          },
        );
        break;
      } catch (error) {
        if ((error as { retry?: boolean }).retry !== true || attempt >= 99 || this.deps.clock.sleep === undefined)
          throw error;
        await this.deps.clock.sleep(milliseconds(50));
      }
    }
    this.#live(entry);
    entry.loaded = true;
    await this.deps.audit({ kind: 'started', ...names(entry.lease) }).catch(() => undefined);
    this.#live(entry);
    return { socket, publicKeyFile: `${folder.path}/key.pub`, knownHosts: `${folder.path}/known_hosts` };
  }

  #end(entry: Entry, reason: string, graceful = false): Promise<void> {
    if (entry.ending !== undefined) return entry.ending;
    entry.reason = reason;
    this.#revoked.add(entry.lease.id);
    this.deps.invalidate?.(entry.lease);
    entry.cancel?.();
    this.#entries.delete(entry.lease.id);
    this.#retiring.add(entry);
    entry.ending = (async () => {
      if (entry.child !== undefined) {
        const child = entry.child;
        const signal = (name: 'SIGTERM' | 'SIGKILL'): void => {
          try {
            child.kill(name);
          } catch {
            /* The exact child may already have exited. */
          }
        };
        const cancelKill = graceful ? this.deps.clock.after(milliseconds(250), () => signal('SIGKILL')) : undefined;
        signal(graceful ? 'SIGTERM' : 'SIGKILL');
        entry.disconnected = (async () => {
          await entry.folder?.disconnect?.();
          entry.socketRemovalConfirmed = true;
          if (entry.exitConfirmed) this.#retiring.delete(entry);
        })();
        void entry.disconnected.catch(() => undefined);
        try {
          await child.exited;
          entry.exitConfirmed = true;
        } catch {
          /* A failed exit observation is not confirmed. */
          signal('SIGKILL');
        } finally {
          cancelKill?.();
        }
        await entry.drain;
      }
      if (entry.loaded)
        await this.deps
          .audit({
            kind: 'ended',
            ...names(entry.lease),
            reason,
            signatures: entry.markerKnown ? entry.signatures : 'unknown',
          })
          .catch(() => undefined);
      await entry.folder?.destroy().catch(() => undefined);
    })();
    const ending = entry.ending;
    this.#ending.add(ending);
    void ending.then(() => {
      this.#ending.delete(ending);
      // Either unconfirmed cutoff stays available for the bounded reload's names-and-pid audit.
      if (entry.child === undefined || (entry.exitConfirmed && entry.socketRemovalConfirmed))
        this.#retiring.delete(entry);
    });
    return entry.ending;
  }

  async ferretEnded(ferret: string): Promise<void> {
    await Promise.all(
      [...this.#entries.values()].filter(e => e.lease.ferret === ferret).map(e => this.#end(e, 'ferret-stopped')),
    );
  }
  async accountEnded(account: string, reason: string): Promise<void> {
    await Promise.all(
      [...this.#entries.values()].filter(e => e.lease.account === account).map(e => this.#end(e, reason)),
    );
  }
  /** Config preparation waits only for the authority cutoff, never card, audit, stream or folder cleanup. */
  async prepareAccountEnd(account: string): Promise<void> {
    const entries = [...new Set([...this.#entries.values(), ...this.#retiring])].filter(
      entry => entry.lease.account === account,
    );
    for (const entry of entries) void this.#end(entry, 'switch-changed', true);
    const results = await Promise.allSettled(entries.flatMap(entry => [entry.child?.exited, entry.disconnected]));
    if (results.some(result => result.status === 'rejected')) throw new Error('SSH grant retirement was not confirmed');
  }

  auditUnconfirmed(account: string): void {
    for (const entry of new Set([...this.#entries.values(), ...this.#retiring])) {
      if (
        entry.lease.account !== account ||
        entry.child === undefined ||
        (entry.exitConfirmed && entry.socketRemovalConfirmed)
      )
        continue;
      void this.deps
        .audit({
          kind: 'unconfirmed',
          ...names(entry.lease),
          pid: entry.child.pid,
          exitConfirmed: entry.exitConfirmed === true,
          socketRemovalConfirmed: entry.socketRemovalConfirmed === true,
        })
        .catch(() => undefined);
    }
  }
  async stopAll(): Promise<void> {
    this.#stopped = true;
    await Promise.all([...this.#entries.values()].map(e => this.#end(e, 'daemon-stopped')));
    await Promise.all([...this.#ending]);
  }
}

import type { HolderId, HolderWatch } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import {
  AUDIT_KINDS,
  type AuditActor,
  type AuditDraft,
  type Enrolled,
  HOSTS_MAX,
  HOSTS_REVOKED_KEPT,
  isReservedActorPhrase,
  type LinkedHost,
  type LinkedHostView,
} from '../../../contract/index.ts';

/** Where the paired hosts are kept: read whole, replaced whole (the file is at most {@link HOSTS_MAX} short records). */
/** What is saved: the paired hosts, and the ids revoked here (oldest first), which is all a revoke is ever told by. */
export interface HostList {
  readonly hosts: readonly LinkedHost[];
  readonly revoked: readonly string[];
}

export interface HostStore {
  read(): Promise<HostList>;
  /** Replaces the list; rejects when it could not be saved, and then nothing changed. */
  write(list: HostList): Promise<void>;
}

export interface HostRegistryDeps {
  readonly store: HostStore;
  readonly clock: { now(): Instant; nowMs(): number };
  /** A fresh host id (1 to 64 of `A-Z a-z 0-9 _ . -`). Never a value the peer chose. */
  readonly newId: () => string;
  readonly audit: (draft: AuditDraft) => Promise<void>;
  /** Told once a host is revoked, after its record is removed and its links told: whoever kept its id learns it is gone. */
  readonly revoked?: (host: string) => void;
}

/** The log's name for a host on ANOTHER machine: never `host`, which means this computer. */
const linkedHostActor = (host: Pick<LinkedHost, 'id' | 'name'>): AuditActor => ({
  kind: 'linked-host',
  deviceId: host.id,
  deviceName: host.name,
});

const viewOf = ({ key: _key, ...view }: LinkedHost): LinkedHostView => view;

interface OpenLink {
  readonly host: string;
  readonly watch: HolderWatch;
  readonly incarnation: string;
}

export type RevokeOutcome = 'revoked' | 'unknown';

/**
 * Who this daemon trusts as a linked Tail host, and what ends when one stops being trusted.
 *
 * A revoke removes the record and then ends EVERY open link of that host at once (`HolderWatch.revoked()`, the one
 * refusal `4403`): nothing waits for a lease to lapse. The host key is the whole identity: a hello's claimed id is
 * only ever compared with the id the key proved.
 */
export class HostRegistry {
  #hosts: Map<string, LinkedHost> | undefined;
  #loading: Promise<Map<string, LinkedHost>> | undefined;
  /** The ids this daemon remembers revoking, oldest first. */
  #revokedIds: readonly string[] = [];
  /** Serialises writes so two pairings cannot both pass the bound or the key check. */
  #queue: Promise<unknown> = Promise.resolve();
  readonly #open = new Map<string, OpenLink>();
  #counter = 0;

  constructor(private readonly deps: HostRegistryDeps) {}

  async #table(): Promise<Map<string, LinkedHost>> {
    if (this.#hosts !== undefined) return this.#hosts;
    this.#loading ??= this.deps.store.read().then(
      list => {
        this.#revokedIds = list.revoked;
        const table = new Map(list.hosts.map(host => [host.id, host]));
        this.#hosts = table;
        return table;
      },
      (error: unknown) => {
        this.#loading = undefined;
        throw error;
      },
    );
    return await this.#loading;
  }

  async #save(hosts: readonly LinkedHost[], revoked = this.#revokedIds): Promise<void> {
    await this.deps.store.write({ hosts, revoked });
    this.#revokedIds = revoked;
  }

  /** Runs `change` after every earlier change, so a check and its write are one step. */
  #serial<T>(change: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(change, change);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async list(): Promise<readonly LinkedHostView[]> {
    return [...(await this.#table()).values()].map(viewOf);
  }

  /** The id and public key a link may open under, or nothing: an unknown and a revoked host are one answer. */
  async holderFor(id: string): Promise<{ readonly holder: HolderId; readonly key: string } | undefined> {
    const host = (await this.#table().catch(() => undefined))?.get(id);
    return host === undefined ? undefined : { holder: host.id as HolderId, key: host.key };
  }

  /**
   * Whether this daemon remembers revoking that host. Not "there is no record": a lost or older file, an unknown id and a
   * list that cannot be read all say no, because a yes ends the ferrets on that machine.
   */
  async wasRevoked(id: string): Promise<boolean> {
    const table = await this.#table().catch(() => undefined);
    return table !== undefined && this.#revokedIds.includes(id);
  }

  async isLive(id: string): Promise<boolean> {
    return (await this.holderFor(id)) !== undefined;
  }

  /**
   * Pairs a host. `by` is who did it in the log's words: the redeeming host itself for a code, `host` (this computer)
   * for the local one. A key already paired is refused, so one key is never two hosts.
   */
  async enroll(input: { name: string; key: string; local?: boolean }, by?: AuditActor): Promise<Enrolled> {
    if (isReservedActorPhrase(input.name)) return { ok: false, refusal: 'reserved-name' };
    return await this.#serial(async () => await this.#enrolled(input, by));
  }

  /** The pairing itself, for a caller already inside `#serial`: the table is read, checked and written as one step. */
  async #enrolled(input: { name: string; key: string; local?: boolean }, by?: AuditActor): Promise<Enrolled> {
    const table = await this.#table();
    if ([...table.values()].some(host => host.key === input.key)) return { ok: false, refusal: 'key-in-use' };
    if (table.size >= HOSTS_MAX) return { ok: false, refusal: 'too-many' };
    const host: LinkedHost = {
      id: this.deps.newId(),
      name: input.name,
      key: input.key,
      pairedAt: this.deps.clock.now(),
      local: input.local === true,
    };
    try {
      await this.#save([...table.values(), host]);
    } catch {
      return { ok: false, refusal: 'not-saved' };
    }
    table.set(host.id, host);
    await this.#record('host.paired', by ?? linkedHostActor(host), host.name, { local: host.local });
    return { ok: true, host: viewOf(host) };
  }

  /**
   * The host on THIS machine, paired by the admin token over loopback. Idempotent for the same key; another key replaces
   * the old local host (its links end), because the owner at this machine is the one who may say so.
   */
  async enrollLocal(input: { name: string; key: string }, by: AuditActor): Promise<Enrolled> {
    // Refused BEFORE anything is revoked, so a name the log cannot carry never costs the owner their host.
    if (isReservedActorPhrase(input.name)) return { ok: false, refusal: 'reserved-name' };
    // The whole decision is ONE step in the queue: two enrolments at once cannot both read "no local host" and pair two.
    return await this.#serial(async () => {
      const table = await this.#table();
      const existing = [...table.values()].find(host => host.local);
      if (existing?.key === input.key) return { ok: true, host: viewOf(existing) } as const;
      // A key another host holds is refused BEFORE the old local host is revoked, so a refusal never costs the owner their host.
      if ([...table.values()].some(host => host.key === input.key))
        return { ok: false, refusal: 'key-in-use' } as const;
      if (existing !== undefined) await this.#revoked(existing.id, by);
      return await this.#enrolled({ ...input, local: true }, by);
    });
  }

  /** Removes the host and ends every link it has open, at once. */
  async revoke(id: string, by: AuditActor): Promise<RevokeOutcome> {
    return await this.#serial(async () => await this.#revoked(id, by));
  }

  /** The removal itself, for a caller already inside `#serial`. */
  async #revoked(id: string, by: AuditActor): Promise<RevokeOutcome> {
    const table = await this.#table();
    const host = table.get(id);
    if (host === undefined) return 'unknown';
    const rest = [...table.values()].filter(other => other.id !== id);
    await this.#save(rest, [...this.#revokedIds, id].slice(-HOSTS_REVOKED_KEPT));
    table.delete(id);
    for (const link of [...this.#open.values()]) if (link.host === id) link.watch.revoked();
    await this.#record('host.revoked', by, host.name, { host: host.id });
    // After the record, and for a replaced local host too: whoever kept the id learns it is gone.
    this.deps.revoked?.(host.id);
    return 'revoked';
  }

  /**
   * A verified link session of `id` (the kernel's `watch`): returns the release, or nothing when the host went away
   * meanwhile. The incarnation is this link alone, so a reconnect never inherits what an earlier link had in flight.
   */
  watch(id: string, watch: HolderWatch): (() => void) | undefined {
    if (this.#hosts?.has(id) !== true) return undefined;
    this.#counter += 1;
    const incarnation = `${this.deps.clock.nowMs().toString(36)}-${this.#counter.toString(36)}`;
    this.#open.set(String(watch.session), { host: id, watch, incarnation });
    return () => {
      this.#open.delete(String(watch.session));
    };
  }

  /** This link's incarnation, for the name its forwarded request ids carry: `<host>.<incarnation>`. */
  forwardName(session: string): string | undefined {
    const link = this.#open.get(session);
    return link === undefined ? undefined : `${link.host}.${link.incarnation}`;
  }

  /** The refusal each host was last answered, so one that keeps walking back is recorded once per reason, not per try. */
  readonly #refusals = new Map<string, string>();

  /** A host's hello was accepted: its last link moves and the log says so. */
  async linked(id: string): Promise<void> {
    this.#refusals.delete(id);
    await this.#serial(async () => {
      const table = await this.#table();
      const host = table.get(id);
      if (host === undefined) return;
      const next: LinkedHost = { ...host, lastLinkedAt: this.deps.clock.now() };
      const all = [...table.values()].map(other => (other.id === id ? next : other));
      // A write that fails only loses the "last linked" time; the link and its log row stand.
      await this.#save(all).then(
        () => table.set(id, next),
        () => undefined,
      );
      await this.#record('host.linked', linkedHostActor(host), host.name, {});
    });
  }

  /** A hello the daemon refused (another build, another identity): recorded, so the owner sees why a host is not linking. */
  async refused(id: string, reason: string): Promise<void> {
    const host = (await this.#table().catch(() => undefined))?.get(id);
    if (host === undefined || this.#refusals.get(id) === reason) return;
    this.#refusals.set(id, reason);
    await this.#record('host.linked', linkedHostActor(host), host.name, { reason }, 'refused');
  }

  async #record(
    kind: 'host.paired' | 'host.linked' | 'host.revoked',
    actor: AuditActor,
    subject: string,
    detail: Record<string, string | boolean>,
    outcome: 'succeeded' | 'refused' = 'succeeded',
  ): Promise<void> {
    try {
      await this.deps.audit({
        event: AUDIT_KINDS[kind],
        actor,
        subject,
        outcome,
        ...(Object.keys(detail).length === 0 ? {} : { detail }),
      });
    } catch {
      // The log is Gate's own and reports its own failures; a pairing already made stands.
    }
  }
}

import { z } from 'zod';
import { APP_STORAGE } from '../storage/names.ts';
import { type KeyValueStore, readRecord, writeRecord } from '../storage/records.ts';

/**
 * THE DAEMON LIST (§5.1): every daemon this browser is paired with, grouped by machine. Copied in spirit from today's
 * PWA `lib/connections.ts` (`DaemonConnectionStore`), narrowed to what the shell owns:
 *
 * - the static bundle contains no default daemon, address or credential; every entry comes from a pairing at run time;
 * - an entry is an IDENTITY, not a credential: the device proves each session with a non-extractable key (Access
 *   owns it), and `deviceId` only says which key;
 * - the carrier set is Connections' fact: the shell keeps the daemon's published list as opaque records and never
 *   interprets it;
 * - removing a pairing calls `forget`, so the device key goes with the pairing it proved, and clears every daemon-scoped
 *   cache before the entry can be seen again.
 *
 * Stored under `fy:app:daemons` as `{ format: 1, value }`; an older record is never read (every device pairs again).
 */

export const MAX_DAEMONS = 20;

/**
 * A daemon's direct address: an origin, nothing else. Credentials, paths, queries and fragments are refused so every
 * adapter resolves the same `/v1` surface. Copied from today's `daemonBaseUrl`.
 */
export function daemonOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('daemon URL must be absolute');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('daemon URL must use http or https');
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new Error('daemon URL may not include credentials, a query, or a fragment');
  }
  if (url.pathname !== '/') throw new Error('daemon URL must be an origin without a path');
  return url.origin;
}

const OriginSchema = z
  .string()
  .max(2048)
  .transform((value, ctx) => {
    try {
      return daemonOrigin(value);
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: (error as Error).message });
      return z.NEVER;
    }
  });

export const PairedDaemonSchema = z.strictObject({
  daemon: z.string().min(1).max(128),
  /** What the daemon calls its machine: the owner's name for it, else its host name. The daemon's word, learned again on every read. */
  machine: z.string().min(1).max(128),
  /**
   * The POSITIVE mark that `machine` is a name the daemon itself gave on an authenticated read (`learnMachine`), not
   * only the name its pairing answered with (often the host name). Once set, a re-pair keeps that name instead of
   * going back to the pairing's, so a name the device has learned is never lost to a read that is refused or slow.
   */
  learned: z.literal(true).optional(),
  /** The naming offer, kept across the post-pair load until first shown or settled. No credential. */
  askName: z.literal(true).optional(),
  deviceId: z.string().min(1).max(128),
  address: OriginSchema,
  /**
   * The POSITIVE mark that this device paired over `address` itself — written only by the pairing code that actually
   * crossed it directly. Absent means unknown: every record made before this mark existed (relayed or not) has none,
   * and `address` is then only the link's address, not proof this device reached it. It gains the mark by pairing again.
   */
  pairedOver: z.literal('direct').optional(),
  /** The daemon's published carrier set, opaque to the shell (Connections parses it). */
  carriers: z.array(z.unknown()).max(16).default([]),
  pairedAt: z.number().int().nonnegative(),
  lastSelectedAt: z.number().int().nonnegative(),
});

export type PairedDaemon = z.infer<typeof PairedDaemonSchema>;

const ListSchema = z.strictObject({
  selected: z.string().nullable(),
  daemons: z.array(z.unknown()).max(MAX_DAEMONS * 2),
});

export interface DaemonListSnapshot {
  readonly daemons: readonly PairedDaemon[];
  readonly selected: string | null;
}

export interface MachineGroup {
  readonly machine: string;
  readonly daemons: readonly PairedDaemon[];
}

/** A cache keyed by daemon; cleared on unpair and on re-pair, before the new pairing is visible. */
export interface DaemonScopedCache {
  clearDaemon(daemon: string): void;
}

export interface DaemonListOptions {
  readonly storage: KeyValueStore | null;
  readonly now: () => number;
  /**
   * Deletes what this device holds for a daemon it stopped being paired to (Access: the device key pair). It may be
   * asynchronous; the {@link DaemonList.onUnpaired} listeners run after it has settled (S12).
   */
  readonly forget?: (daemon: string) => void | Promise<void>;
}

/** A display name: the machine's own name, the only one there is. */
export const daemonTitle = (daemon: PairedDaemon): string => daemon.machine;

/**
 * A record stored with a device-side `label` still parses: the key is dropped on read, so the pairing is not lost to a
 * strict schema. The daemon's own name is the only one now.
 */
function withoutDeviceLabel(candidate: unknown): unknown {
  if (typeof candidate !== 'object' || candidate === null || !('label' in candidate)) return candidate;
  const { label: _label, ...kept } = candidate as Record<string, unknown>;
  return kept;
}

/** Groups by machine (case-insensitive), machines and the daemons inside each sorted by name. */
export function groupByMachine(daemons: readonly PairedDaemon[]): readonly MachineGroup[] {
  const groups = new Map<string, PairedDaemon[]>();
  const names = new Map<string, string>();
  for (const daemon of daemons) {
    const key = daemon.machine.toLowerCase();
    names.set(key, names.get(key) ?? daemon.machine);
    groups.set(key, [...(groups.get(key) ?? []), daemon]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, list]) => ({
      machine: names.get(key) ?? key,
      daemons: [...list].sort(
        (a, b) => daemonTitle(a).localeCompare(daemonTitle(b)) || a.daemon.localeCompare(b.daemon),
      ),
    }));
}

function parseList(raw: z.infer<typeof ListSchema> | undefined): DaemonListSnapshot {
  if (raw === undefined) return { daemons: [], selected: null };
  const byId = new Map<string, PairedDaemon>();
  for (const candidate of raw.daemons) {
    const parsed = PairedDaemonSchema.safeParse(withoutDeviceLabel(candidate));
    if (!parsed.success) continue;
    const previous = byId.get(parsed.data.daemon);
    if (previous === undefined || parsed.data.lastSelectedAt >= previous.lastSelectedAt) {
      byId.set(parsed.data.daemon, parsed.data);
    }
  }
  const daemons = [...byId.values()].sort((a, b) => b.lastSelectedAt - a.lastSelectedAt).slice(0, MAX_DAEMONS);
  const selected = raw.selected !== null && byId.has(raw.selected) ? raw.selected : (daemons[0]?.daemon ?? null);
  return { daemons, selected };
}

export interface PairingInput {
  readonly daemon: string;
  readonly machine: string;
  readonly deviceId: string;
  readonly address: string;
  readonly pairedOver?: 'direct';
  readonly carriers?: readonly unknown[];
  /** Ask, once this app shows the machine, whether to name it (kept until settled, never set by a re-read). */
  readonly askName?: true;
  /** The name the person typed on the pair screen: saved with the new grant as soon as the machine answers, so no step asks. */
  readonly chosenName?: string;
}

/** A name typed on the pair screen and where its save stands: waiting for the machine, running, or failed (with why). */
export interface ChosenName {
  readonly name: string;
  readonly state: 'waiting' | 'saving' | 'failed';
  readonly problem?: string;
}

/** The list, shaped for `useSyncExternalStore`: `snapshot()` is identity-stable between changes. */
export class DaemonList {
  readonly #storage: KeyValueStore | null;
  readonly #now: () => number;
  readonly #forget: (daemon: string) => void | Promise<void>;
  readonly #listeners = new Set<() => void>();
  readonly #unpaired = new Set<(daemon: string) => void>();
  readonly #caches = new Set<DaemonScopedCache>();
  /** The open offer stays in memory after its stored handoff is consumed on first show. */
  readonly #naming = new Set<string>();
  /** The machines whose naming step the person pressed for, until it is settled: it shows on the page they are on. In memory only. */
  readonly #nameAsked = new Set<string>();
  /** Names typed at pairing, from the pair until saved (or until the step shows why not). In memory only. */
  readonly #chosen = new Map<string, ChosenName>();
  #snapshot: DaemonListSnapshot;

  constructor(options: DaemonListOptions) {
    this.#storage = options.storage;
    this.#now = options.now;
    this.#forget = options.forget ?? (() => {});
    this.#snapshot = parseList(readRecord(this.#storage, APP_STORAGE.daemons, ListSchema));
    for (const entry of this.#snapshot.daemons) if (entry.askName === true) this.#naming.add(entry.daemon);
  }

  snapshot = (): DaemonListSnapshot => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /**
   * S12: calls `listener` ONCE with the daemon's id when this browser stops being paired to it — a removal, an eviction
   * past the limit, or a revocation the daemon answered. NOT on a re-pair (that replaces the pairing, it does not end it).
   * Runs after the device key pair is deleted (`forget`) and the paired record is gone, so a listener never sees a
   * daemon it could still reach. A listener that throws costs only itself.
   */
  onUnpaired(listener: (daemon: string) => void): () => void {
    this.#unpaired.add(listener);
    return () => this.#unpaired.delete(listener);
  }

  /** The store this list lives in, for the shell's other per-device memory (`shell/shape-memory.ts`); `null` where refused. */
  get store(): KeyValueStore | null {
    return this.#storage;
  }

  registerCache(cache: DaemonScopedCache): () => void {
    this.#caches.add(cache);
    return () => this.#caches.delete(cache);
  }

  get(daemon: string): PairedDaemon | undefined {
    return this.#snapshot.daemons.find(entry => entry.daemon === daemon);
  }

  groups(): readonly MachineGroup[] {
    return groupByMachine(this.#snapshot.daemons);
  }

  /** Adds a pairing, or replaces it on a re-pair (keeping its first pairing time). */
  add(input: PairingInput): PairedDaemon {
    const now = this.#now();
    const existing = this.get(input.daemon);
    // A name this device learned from the daemon outranks the one a pairing answers with.
    const kept = existing?.learned === true;
    const record = PairedDaemonSchema.parse({
      daemon: input.daemon,
      machine: kept ? existing.machine : input.machine,
      ...(kept ? { learned: true } : {}),
      ...(input.askName === true || existing?.askName === true ? { askName: true } : {}),
      deviceId: input.deviceId,
      address: input.address,
      ...(input.pairedOver === 'direct' ? { pairedOver: 'direct' } : {}),
      carriers: input.carriers ?? [],
      pairedAt: existing?.pairedAt ?? now,
      lastSelectedAt: now,
    });
    for (const cache of this.#caches) cache.clearDaemon(record.daemon);
    const others = this.#snapshot.daemons.filter(entry => entry.daemon !== record.daemon);
    const retained = [record, ...others].slice(0, MAX_DAEMONS);
    for (const evicted of [record, ...others].slice(MAX_DAEMONS)) this.#gone(evicted.daemon);
    if (input.askName === true) this.#naming.add(record.daemon);
    const chosen = input.chosenName?.trim();
    if (chosen !== undefined && chosen.length > 0) this.#chosen.set(record.daemon, { name: chosen, state: 'waiting' });
    else this.#chosen.delete(record.daemon);
    this.#commit({ daemons: retained, selected: record.daemon });
    return record;
  }

  /**
   * ANOTHER TAB CHANGED THE LIST (a pairing made in the tab `fy pair --open` opened): take the stored list on without writing
   * it back, so this tab's screens see the new pairing. A list that reads the same keeps the snapshot's identity.
   */
  adopt(): void {
    const next = parseList(readRecord(this.#storage, APP_STORAGE.daemons, ListSchema));
    const same =
      next.selected === this.#snapshot.selected &&
      JSON.stringify(next.daemons) === JSON.stringify(this.#snapshot.daemons);
    if (same) return;
    this.#snapshot = next;
    for (const listener of this.#listeners) listener();
  }

  remove(daemon: string): void {
    if (this.get(daemon) === undefined) return;
    const daemons = this.#snapshot.daemons.filter(entry => entry.daemon !== daemon);
    this.#gone(daemon);
    const selected = this.#snapshot.selected === daemon ? (daemons[0]?.daemon ?? null) : this.#snapshot.selected;
    this.#commit({ daemons, selected });
  }

  select(daemon: string): void {
    if (this.get(daemon) === undefined) return;
    const now = this.#now();
    this.#replace(daemon, entry => ({ ...entry, lastSelectedAt: now }), daemon);
  }

  /** The daemon published a new carrier set (Connections read `GET /v1/carriers`). */
  setCarriers(daemon: string, carriers: readonly unknown[]): void {
    this.#replace(daemon, entry => ({ ...entry, carriers: [...carriers].slice(0, 16) }));
  }

  /** The daemon said what its machine is called: kept, marked learned, until the daemon says another name. */
  learnMachine(daemon: string, machine: string): void {
    const name = machine.trim().slice(0, 128);
    if (name.length === 0) return;
    this.#replace(daemon, entry =>
      entry.machine === name && entry.learned === true ? entry : { ...entry, machine: name, learned: true },
    );
  }

  /** Whether a pairing just made asked to offer this machine a name, and that has not been settled yet. */
  namePending(daemon: string): boolean {
    return this.#naming.has(daemon);
  }

  /** The offer is visible: consume its stored handoff, keeping the current form open in memory. */
  nameShown(daemon: string): void {
    this.#replace(daemon, entry => {
      if (entry.askName !== true) return entry;
      const { askName: _askName, ...shown } = entry;
      return shown;
    });
  }

  /** The name typed at pairing for this machine, until it is saved: where its save stands, and why it failed. */
  chosenName(daemon: string): ChosenName | undefined {
    return this.#chosen.get(daemon);
  }

  /** The save of the chosen name starts: answers the name once, so two callers never both write it. */
  startChosenName(daemon: string): string | undefined {
    const chosen = this.#chosen.get(daemon);
    if (chosen?.state !== 'waiting') return undefined;
    this.#chosen.set(daemon, { name: chosen.name, state: 'saving' });
    return chosen.name;
  }

  /** The chosen name could not be saved: kept, with the reason, for the "Name this machine" step to offer again. */
  chosenFailed(daemon: string, problem: string): void {
    const chosen = this.#chosen.get(daemon);
    if (chosen === undefined) return;
    this.#chosen.set(daemon, { name: chosen.name, state: 'failed', problem });
    for (const listener of this.#listeners) listener();
  }

  /** The chosen name is in the machine's file: nothing waits any more. */
  chosenSaved(daemon: string): void {
    this.#chosen.delete(daemon);
  }

  /** Whether the person pressed for the step: it then shows where they pressed, not only on the machine's Home. */
  nameAsked(daemon: string): boolean {
    return this.#nameAsked.has(daemon);
  }

  /** The person asked to name this machine (the machine switcher's "Name this machine"): the step is offered again, at once. */
  askToName(daemon: string): void {
    if (this.get(daemon) === undefined || this.#nameAsked.has(daemon)) return;
    this.#naming.add(daemon);
    this.#nameAsked.add(daemon);
    for (const listener of this.#listeners) listener();
  }

  /** The offer to name this machine was answered or skipped: it is not made again. */
  nameSettled(daemon: string): void {
    this.#chosen.delete(daemon);
    this.#nameAsked.delete(daemon);
    if (!this.#naming.delete(daemon)) return;
    this.#replace(daemon, entry => {
      const { askName: _askName, ...settled } = entry;
      return settled;
    });
  }

  #replace(daemon: string, edit: (entry: PairedDaemon) => PairedDaemon, selected = this.#snapshot.selected): void {
    let changed = false;
    const daemons = this.#snapshot.daemons.map(entry => {
      if (entry.daemon !== daemon) return entry;
      const next = edit(entry);
      changed ||= next !== entry;
      return next;
    });
    if (!changed && selected === this.#snapshot.selected) return;
    this.#commit({ daemons, selected });
  }

  #gone(daemon: string): void {
    this.#naming.delete(daemon);
    this.#nameAsked.delete(daemon);
    this.#chosen.delete(daemon);
    for (const cache of this.#caches) cache.clearDaemon(daemon);
    let forgotten: void | Promise<void>;
    try {
      forgotten = this.#forget(daemon);
    } catch {
      forgotten = undefined;
    }
    // The record is committed right after this call returns, so by the time the continuation runs it is gone too.
    void Promise.resolve(forgotten)
      .catch(() => undefined)
      .then(() => {
        for (const listener of [...this.#unpaired]) {
          try {
            listener(daemon);
          } catch {
            // one plugin's failure never stops the next
          }
        }
      });
  }

  #commit(next: DaemonListSnapshot): void {
    this.#snapshot = next;
    writeRecord(this.#storage, APP_STORAGE.daemons, { selected: next.selected, daemons: next.daemons });
    for (const listener of this.#listeners) listener();
  }
}

/**
 * MCP BEHIND (Warden limits case 12, "older ferrets miss sign-in"): a ferret that launched before an MCP server was
 * signed in, or whose server's wrapper moved port or came back from park, cannot call it until it restarts. MCP says
 * which (`mcp.ferrets-behind`); the Warden only LISTS them, by ferret and server, names only, in its own status.
 * It never restarts, moves, asks or messages anybody for this: the owner or the lead restarts with the existing Restart.
 *
 * A row stays for as long as the ferret runs and still misses the server, the owner's interactive ferrets included. It
 * goes when the ferret stops (read when the list is read), when the ferret launches again (its new launch reads what is
 * signed in), or when the server is gone or signed out. What is listed is kept in the Warden's state, so a daemon
 * restart forgets nothing.
 */
import type { PayloadOf } from '@ferretry/kernel/contract';
import type { McpFerretsBehind } from '@ferretry/plugin-mcp/contract';
import type { MachineMembersStore } from './machine-notices.ts';
import { SerialQueue } from './serial-queue.ts';

export type BehindEvent = PayloadOf<typeof McpFerretsBehind>;

/** `gone`: proved no longer there. `undefined`: it could not be read. */
export type BehindRead = { readonly state: string } | 'gone' | undefined;

/** One ferret and the servers it cannot call yet. */
export interface BehindRow {
  readonly ferret: string;
  readonly servers: string[];
}

export interface McpBehindPorts {
  ferret(id: string): Promise<BehindRead>;
  /** True only when the server is proved gone or signed out; unreadable is not gone. */
  serverGone(server: string): Promise<boolean>;
  /** One row per ferret: the server names it misses. */
  readonly store: MachineMembersStore;
  log(event: string, data: Readonly<Record<string, string>>): void;
}

export class McpBehind {
  readonly #behind = new Map<string, Set<string>>();
  readonly #writes = new SerialQueue();
  /** Ferrets that launched before the saved rows were read: their saved rows are stale. */
  readonly #launchedEarly = new Set<string>();
  #loading: Promise<void> | undefined;
  #loaded = false;
  #said = false;

  constructor(private readonly ports: McpBehindPorts) {}

  /** MCP says these ferrets cannot call this server until they restart. */
  async behind(event: BehindEvent): Promise<void> {
    for (const ferret of new Set(event.ferrets)) {
      const servers = this.#behind.get(ferret) ?? new Set<string>();
      servers.add(event.server);
      this.#behind.set(ferret, servers);
    }
    await this.#load();
    await this.#save();
  }

  /** The ferret launched again: its new launch reads what is signed in, so nothing is owed. */
  async launched(ferret: string): Promise<void> {
    if (!this.#loaded) {
      this.#launchedEarly.add(ferret);
      this.#behind.delete(ferret);
      return await this.#load();
    }
    if (this.#behind.delete(ferret)) await this.#save();
  }

  /** The rows to show: proved running, still missing a server that is still there. Reading changes no ferret. */
  async list(): Promise<readonly BehindRow[]> {
    await this.#load();
    const rows: BehindRow[] = [];
    let changed = false;
    for (const [ferret, servers] of [...this.#behind]) {
      const live = await this.ports.ferret(ferret).catch(() => undefined);
      if (live === 'gone' || live?.state === 'stopped') {
        this.#behind.delete(ferret);
        changed = true;
        continue;
      }
      for (const server of [...servers])
        if (await this.#gone(server)) {
          servers.delete(server);
          changed = true;
        }
      if (servers.size === 0) this.#behind.delete(ferret);
      else if (live !== undefined) rows.push({ ferret, servers: [...servers].sort() });
    }
    if (changed) await this.#save();
    return rows.sort((a, b) => (a.ferret < b.ferret ? -1 : 1));
  }

  /** Gone only when two reads in a row say so: a read that overlapped a sign-in finishing must not drop its row. */
  async #gone(server: string): Promise<boolean> {
    return (
      (await this.ports.serverGone(server).catch(() => false)) &&
      (await this.ports.serverGone(server).catch(() => false))
    );
  }

  /** Reads the saved rows once and merges them under what arrived meanwhile. A failed read is tried again. */
  async #load(): Promise<void> {
    if (this.#loaded) return;
    this.#loading ??= this.#restore();
    await this.#loading;
  }

  async #restore(): Promise<void> {
    try {
      const rows = await this.ports.store.read();
      let stale = false;
      for (const [ferret, servers] of Object.entries(rows)) {
        if (this.#launchedEarly.has(ferret)) {
          stale = true;
          continue;
        }
        const names = servers.filter(server => typeof server === 'string' && server !== '');
        if (names.length === 0) continue;
        const held = this.#behind.get(ferret) ?? new Set<string>();
        for (const server of names) held.add(server);
        this.#behind.set(ferret, held);
      }
      this.#loaded = true;
      this.#launchedEarly.clear();
      if (stale) await this.#save();
    } catch {
      this.#say('warden.mcp_behind_unread', 'what was listed could not be read');
    } finally {
      this.#loading = undefined;
    }
  }

  /** Writes what is listed now. Never over rows that were not read; a write that fails leaves memory as it is. */
  async #save(): Promise<void> {
    if (!this.#loaded) return;
    await this.#writes.run(async () => {
      const rows = Object.fromEntries([...this.#behind].map(([ferret, servers]) => [ferret, [...servers].sort()]));
      try {
        await this.ports.store.write(rows);
      } catch {
        this.#say('warden.mcp_behind_unsaved', 'what is listed could not be written');
      }
    });
  }

  #say(event: string, why: string): void {
    if (this.#said) return;
    this.#said = true;
    this.ports.log(event, { why });
  }
}

/**
 * MCP BEHIND (Warden limits case 12, "older ferrets miss sign-in"): a ferret that launched before an MCP server was
 * signed in, or whose server's wrapper moved port or came back from park, cannot call it until it restarts. MCP says
 * which (`mcp.ferrets-behind`); the Warden only LISTS them, by ferret and server, names only, in its own status.
 * It never restarts, moves, asks or messages anybody for this: the owner or the lead restarts with the existing Restart.
 *
 * A row stays for as long as the ferret runs and still misses the server, the owner's interactive ferrets included. It
 * goes ONLY when the ferret stops (read when the list is read), when the ferret launches again (its new launch reads
 * what is signed in), or when the server's connection is gone. While the server waits for a new sign-in its rows are
 * kept and not shown: those are the ferrets the list is for, and the person's sign-in names them again. What is listed
 * is kept in the Warden's state, so a daemon restart forgets nothing.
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

/** One MCP connection as the list needs it: the server's name and whether it waits for a new sign-in. */
interface BehindConnection {
  readonly component: string;
  readonly state: string;
}

export interface McpBehindPorts {
  ferret(id: string): Promise<BehindRead>;
  /** Every connection MCP knows, read once per list. Unreadable (MCP off, a failed read) drops nothing and hides nothing. */
  connections(): Promise<readonly BehindConnection[] | undefined>;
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
  /** Memory holds something the saved rows may not: an event added it, or the last write did not happen. */
  #unsaved = false;

  constructor(private readonly ports: McpBehindPorts) {}

  /** MCP says these ferrets cannot call this server until they restart. An event that adds nothing writes nothing. */
  async behind(event: BehindEvent): Promise<void> {
    for (const ferret of new Set(event.ferrets)) {
      const servers = this.#behind.get(ferret) ?? new Set<string>();
      if (!servers.has(event.server)) this.#unsaved = true;
      servers.add(event.server);
      this.#behind.set(ferret, servers);
    }
    await this.#load();
    if (this.#unsaved) await this.#save();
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

  /** The rows to show: proved running, still missing a server whose connection is there and signed in. Reading changes no ferret. */
  async list(): Promise<readonly BehindRow[]> {
    await this.#load();
    const connections = await this.#connections();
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
        if (connections?.gone.has(server) === true) {
          servers.delete(server);
          changed = true;
        }
      if (servers.size === 0) this.#behind.delete(ferret);
      else if (live !== undefined) {
        const shown = [...servers].filter(server => connections?.waiting.has(server) !== true);
        if (shown.length > 0) rows.push({ ferret, servers: shown.sort() });
      }
    }
    if (changed) await this.#save();
    return rows.sort((a, b) => (a.ferret < b.ferret ? -1 : 1));
  }

  /**
   * The servers the rows name, read ONCE for the whole list. `gone`: no connection at all, proved by two reads in a row
   * (a read that overlapped a sign-in finishing must not drop a row). `waiting`: the connection needs a new sign-in.
   * Nothing is said about a server when the connections cannot be read.
   */
  async #connections(): Promise<{ gone: ReadonlySet<string>; waiting: ReadonlySet<string> } | undefined> {
    const named = new Set([...this.#behind.values()].flatMap(servers => [...servers]));
    if (named.size === 0) return undefined;
    const first = await this.ports.connections().catch(() => undefined);
    if (first === undefined) return undefined;
    const missing = (read: readonly BehindConnection[]): string[] =>
      [...named].filter(server => !read.some(one => one.component === server));
    const absent = missing(first);
    const again = absent.length === 0 ? first : await this.ports.connections().catch(() => undefined);
    if (again === undefined) return undefined;
    const gone = new Set(missing(again).filter(server => absent.includes(server)));
    const waiting = new Set(again.filter(one => one.state === 'needs-sign-in').map(one => one.component));
    return { gone, waiting };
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
      this.#unsaved = false;
      try {
        await this.ports.store.write(rows);
      } catch {
        this.#unsaved = true;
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

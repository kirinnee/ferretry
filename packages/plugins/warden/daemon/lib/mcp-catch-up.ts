/**
 * MCP CATCH-UP (Warden limits case 12, "older ferrets miss sign-in"): a ferret that launched before an MCP server was
 * signed in, or whose server's wrapper moved port or came back from park, cannot call it until it restarts. MCP says
 * which (`mcp.ferrets-behind`); the Warden restarts each AUTONOMOUS one at a quiet moment, through Ferrets' Restart CLI
 * (same runtime, conversation kept, refused when work in flight would be lost). It asks nobody and tells no lead, ever.
 *
 * QUIET: its turn ended, it is not the owner's (interactive), and nobody holds its screen; read again inside the
 * Warden's act lane right before the restart. A stopped ferret is never restarted (that would start it). A ferret whose
 * model or effort a restart would change is not restarted.
 *
 * A refused restart waits longer each time; after a day of refusals it is given up, once in the log. What is waiting is
 * kept in the Warden's state, so a daemon restart forgets nothing.
 */
import type { MachineMembersStore } from './machine-notices.ts';
import type { PayloadOf } from '@ferretry/kernel/contract';
import type { McpFerretsBehind } from '@ferretry/plugin-mcp/contract';
import { SerialQueue } from './serial-queue.ts';

export type CatchUpEvent = PayloadOf<typeof McpFerretsBehind>;

/** A (ferret, server) pair is queued at most once in this long: a repeated event adds nothing. */
export const MCP_CATCH_UP_WINDOW_MS = 10 * 60_000;

/** The first wait after a restart was refused; it doubles up to {@link MCP_CATCH_UP_RETRY_CAP_MS}. */
export const MCP_CATCH_UP_RETRY_MS = 60_000;

/** The longest a refused restart waits. Each refusal is journalled on the ferret, so it is not asked every look. */
export const MCP_CATCH_UP_RETRY_CAP_MS = 30 * 60_000;

/** A ferret still refused this long after its first refusal is given up: its next start reads what is signed in. */
export const MCP_CATCH_UP_GIVE_UP_MS = 24 * 60 * 60_000;

/** What catch-up reads of one ferret. `model` and `effort` are its recorded start choice: what a restart launches. */
export interface CatchUpFerret {
  readonly state: 'starting' | 'working' | 'idle' | 'stopped';
  /** Absent: the owner's (interactive). */
  readonly mode?: 'auto' | 'interactive';
  readonly runtime?: string;
  readonly model?: string;
  readonly effort?: string;
}

/** `gone`: proved no longer there. `undefined`: it could not be read. */
export type CatchUpRead = CatchUpFerret | 'gone' | undefined;

/** The model and effort a ferret is on now, as the Warden's login moves read them. */
export interface CatchUpLaunch {
  readonly model: string;
  readonly effort?: string;
}

export type CatchUpDecision =
  | { readonly act: 'drop'; readonly why: 'gone' | 'stopped' | 'interactive' | 'no-runtime' }
  | { readonly act: 'wait' }
  | { readonly act: 'restart'; readonly runtime: string };

/** What the ferret's own record allows. Holds (a person, the Warden's own switches) are judged beside this. */
export function decideCatchUp(ferret: CatchUpRead): CatchUpDecision {
  if (ferret === undefined) return { act: 'wait' };
  if (ferret === 'gone') return { act: 'drop', why: 'gone' };
  if (ferret.state === 'stopped') return { act: 'drop', why: 'stopped' };
  if (ferret.mode !== 'auto') return { act: 'drop', why: 'interactive' };
  if (ferret.runtime === undefined) return { act: 'drop', why: 'no-runtime' };
  return ferret.state === 'idle' ? { act: 'restart', runtime: ferret.runtime } : { act: 'wait' };
}

/** A `[1m]`-style selector suffix, which a harness drops from the model it reports. */
const bare = (model: string): string => model.replace(/\[[^\]]*\]$/u, '');

/** The same model: give or take the selector, or a family alias (`opus`) of the full id the harness reports. */
const sameModel = (started: string, live: string): boolean => {
  const asked = bare(started);
  return asked === bare(live) || (!/\d/u.test(asked) && bare(live).split('-').includes(asked));
};

/**
 * Whether a restart, which launches the recorded choice, keeps what the ferret is on now. Unknown is no. A choice the
 * start did not name is the login's default before and after, so there is nothing to compare.
 */
export function restartKeeps(ferret: CatchUpFerret, live: CatchUpLaunch | undefined): boolean {
  if (live === undefined) return false;
  if (ferret.model !== undefined && !sameModel(ferret.model, live.model)) return false;
  return ferret.effort === undefined || ferret.effort === live.effort;
}

const pairKey = (ferret: string, server: string): string => JSON.stringify([ferret, server]);

/** Which of the listed ferrets are newly owed this server: each once, and not one queued for it inside the window. */
export function admitCatchUp(
  queuedAt: ReadonlyMap<string, number>,
  server: string,
  ferrets: readonly string[],
  now: number,
): readonly string[] {
  return [...new Set(ferrets)].filter(ferret => {
    const at = queuedAt.get(pairKey(ferret, server));
    return at === undefined || now - at >= MCP_CATCH_UP_WINDOW_MS;
  });
}

/** How a restart went. `code` is the refusal's own word; its sentence is not kept (it can name commands and paths). */
export type CatchUpRestart = { readonly ok: true } | { readonly ok: false; readonly code: string };

export interface McpCatchUpPorts {
  ferret(id: string): Promise<CatchUpRead>;
  launch(id: string): Promise<CatchUpLaunch | undefined>;
  /** Why a person holds the ferret's screen, or why that cannot be proved clear; `undefined` when it is free. */
  held(id: string): Promise<string | undefined>;
  /** A check before any act: why the Warden must not act now. Absent: no hold. */
  holdActs?(): Promise<string | undefined>;
  /** Ferrets' Restart CLI. Absent when this daemon's Ferrets cannot restart: catch-up then does nothing. */
  readonly restart?: ((ferret: string, runtime: string, keep: CatchUpLaunch) => Promise<CatchUpRestart>) | undefined;
  /** The Warden's act lane: no other act of its runs while this one does. */
  lane<T>(work: () => Promise<T>): Promise<T>;
  /** Lists a restart made under the Warden's recent actions. */
  restarted(ferret: string, servers: readonly string[]): Promise<void>;
  /** What is waiting: one row per ferret, `[v2, refused since, refusals, not before, ...servers]`. */
  readonly store: MachineMembersStore;
  now(): number;
  log(event: string, data: Readonly<Record<string, string>>): void;
}

interface Pending {
  readonly servers: Set<string>;
  refusedSince: number;
  refusals: number;
  notBefore: number;
}

const unchecked = 'the check could not be made';

export class McpCatchUp {
  readonly #pending = new Map<string, Pending>();
  readonly #queuedAt = new Map<string, number>();
  readonly #writes = new SerialQueue();
  /** Ferrets that launched before the saved rows were read: their rows are stale. */
  readonly #launchedEarly = new Set<string>();
  #loading: Promise<void> | undefined;
  #loaded = false;
  #looking = false;
  #saidUnable = false;

  constructor(private readonly ports: McpCatchUpPorts) {}

  /** MCP says these ferrets cannot call this server until they restart. */
  async behind(event: CatchUpEvent): Promise<void> {
    if (this.ports.restart === undefined) {
      this.#unable();
      return;
    }
    await this.#load();
    const now = this.ports.now();
    for (const [key, at] of this.#queuedAt) if (now - at >= MCP_CATCH_UP_WINDOW_MS) this.#queuedAt.delete(key);
    for (const ferret of admitCatchUp(this.#queuedAt, event.server, event.ferrets, now)) {
      this.#queuedAt.set(pairKey(ferret, event.server), now);
      const waiting = this.#pending.get(ferret);
      if (waiting === undefined)
        this.#pending.set(ferret, {
          servers: new Set([event.server]),
          refusedSince: 0,
          refusals: 0,
          notBefore: now,
        });
      else waiting.servers.add(event.server);
    }
    await this.#save();
  }

  /** The ferret launched again, or left the live set: its new launch reads what is signed in, so nothing is owed. */
  async launched(ferret: string): Promise<void> {
    if (!this.#loaded) this.#launchedEarly.add(ferret);
    if (this.#pending.delete(ferret)) await this.#save();
  }

  /** One pass over the waiting ferrets. Overlapping calls do nothing. */
  async look(): Promise<void> {
    if (this.#looking) return;
    this.#looking = true;
    try {
      await this.#load();
      for (const [ferret, entry] of [...this.#pending]) await this.#one(ferret, entry);
    } finally {
      this.#looking = false;
    }
  }

  /** Reads the saved rows once. A read that fails is tried again at the next call. */
  async #load(): Promise<void> {
    if (this.#loaded || this.ports.restart === undefined) return;
    this.#loading ??= this.#restore();
    await this.#loading;
  }

  async #restore(): Promise<void> {
    try {
      const rows = await this.ports.store.read();
      for (const [ferret, row] of Object.entries(rows)) {
        const [since, refusals, notBefore, ...servers] =
          row[0] === 'v2' ? row.slice(1) : [row[0] ?? '0', '0', '0', ...row.slice(1)];
        if (this.#launchedEarly.has(ferret) || servers.length === 0) continue;
        this.#pending.set(ferret, {
          servers: new Set(servers),
          refusedSince: Number(since) || 0,
          refusals: Number(refusals) || 0,
          notBefore: Number(notBefore) || 0,
        });
      }
      this.#loaded = true;
      this.#launchedEarly.clear();
    } catch {
      this.ports.log('warden.mcp_catch_up_unsaved', { why: 'what was waiting could not be read' });
    } finally {
      this.#loading = undefined;
    }
  }

  /** Writes what is waiting now. Never over rows that were not read; a write that fails leaves memory as it is. */
  async #save(): Promise<void> {
    if (!this.#loaded) return;
    await this.#writes.run(async () => {
      const rows = Object.fromEntries(
        [...this.#pending].map(([ferret, entry]) => [
          ferret,
          ['v2', String(entry.refusedSince), String(entry.refusals), String(entry.notBefore), ...entry.servers],
        ]),
      );
      await this.ports.store.write(rows).catch(() => {
        this.ports.log('warden.mcp_catch_up_unsaved', { why: 'what is waiting could not be written' });
      });
    });
  }

  async #forget(ferret: string): Promise<void> {
    this.#pending.delete(ferret);
    await this.#save();
  }

  async #read(ferret: string): Promise<CatchUpRead> {
    return await this.ports.ferret(ferret).catch(() => undefined);
  }

  async #blocked(ferret: string): Promise<boolean> {
    if ((await this.ports.holdActs?.().catch(() => unchecked)) !== undefined) return true;
    return (await this.ports.held(ferret).catch(() => unchecked)) !== undefined;
  }

  async #one(ferret: string, entry: Pending): Promise<void> {
    if (entry.refusedSince !== 0 && this.ports.now() - entry.refusedSince >= MCP_CATCH_UP_GIVE_UP_MS) {
      await this.#forget(ferret);
      this.ports.log('warden.mcp_catch_up_gave_up', { ferret, servers: [...entry.servers].join(', ') });
      return;
    }
    if (entry.notBefore > this.ports.now()) return;
    const first = decideCatchUp(await this.#read(ferret));
    if (first.act === 'drop') {
      await this.#forget(ferret);
      this.ports.log('warden.mcp_catch_up_dropped', { ferret, why: first.why });
      return;
    }
    // Asked outside the lane first, so a held ferret never occupies it.
    if (first.act === 'wait' || (await this.#blocked(ferret))) return;
    const restarted = await this.ports.lane(async () => await this.#restart(ferret, entry));
    if (restarted) await this.ports.restarted(ferret, [...entry.servers]).catch(() => undefined);
  }

  /** Inside the act lane: everything is read again, right before the restart. */
  async #restart(ferret: string, entry: Pending): Promise<boolean> {
    const restart = this.ports.restart;
    if (restart === undefined || (await this.#blocked(ferret))) return false;
    const live = await this.ports.launch(ferret).catch(() => undefined);
    // The ferret's own record is read last: one stopped or busy meanwhile is not restarted.
    const read = await this.#read(ferret);
    const decision = decideCatchUp(read);
    if (decision.act !== 'restart' || this.#pending.get(ferret) !== entry) return false;
    if (live === undefined || !restartKeeps(read as CatchUpFerret, live)) {
      await this.#refused(ferret, entry, 'would_not_keep_model');
      return false;
    }
    const outcome = await restart(ferret, decision.runtime, live).catch(() => ({ ok: false, code: 'failed' }) as const);
    if (!outcome.ok) {
      if (outcome.code === 'plugin_unavailable') this.#unable();
      await this.#refused(ferret, entry, outcome.code);
      return false;
    }
    await this.#forget(ferret);
    this.ports.log('warden.mcp_catch_up_restarted', { ferret, servers: [...entry.servers].join(', ') });
    return true;
  }

  async #refused(ferret: string, entry: Pending, code: string): Promise<void> {
    const now = this.ports.now();
    entry.refusedSince ||= now;
    entry.refusals += 1;
    entry.notBefore = now + Math.min(MCP_CATCH_UP_RETRY_MS * 2 ** (entry.refusals - 1), MCP_CATCH_UP_RETRY_CAP_MS);
    this.ports.log('warden.mcp_catch_up_waiting', { ferret, code });
    await this.#save();
  }

  #unable(): void {
    if (this.#saidUnable) return;
    this.#saidUnable = true;
    this.ports.log('warden.mcp_catch_up_unavailable', {
      why: 'Ferrets cannot restart a ferret here; a ferret picks a new MCP sign-in up at its next start',
    });
  }
}

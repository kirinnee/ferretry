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
import { z } from 'zod';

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

/**
 * A same-runtime move launches the stored options, not `keep`. Defaults and aliases cannot prove exact retention.
 * Ferrets also checks the effective settings, including live fast mode and admission, under its resume queue.
 */
export function restartKeeps(ferret: CatchUpFerret, live: CatchUpLaunch | undefined): boolean {
  if (live === undefined) return false;
  return (
    ferret.model !== undefined &&
    ferret.effort !== undefined &&
    ferret.model === live.model &&
    ferret.effort === live.effort
  );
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
  readonly restart?:
    | ((
        ferret: string,
        runtime: string,
        keep: CatchUpLaunch,
        stillAllowed: () => Promise<boolean>,
      ) => Promise<CatchUpRestart>)
    | undefined;
  /** The Warden's act lane: no other act of its runs while this one does. */
  lane<T>(work: () => Promise<T>): Promise<T>;
  /** Lists a restart made under the Warden's recent actions. */
  restarted(ferret: string, servers: readonly string[]): Promise<void>;
  /** Validated v3 JSON rows: pending servers/backoff plus recent pair timestamps, including completed work. */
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

const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const name = z.string().min(1);
const saved = z
  .strictObject({
    refusedSince: time,
    refusals: time,
    notBefore: time,
    servers: z.array(name),
    handled: z.array(z.strictObject({ server: name, at: time })),
  })
  .refine(row => (row.refusedSince === 0) === (row.refusals === 0) && row.notBefore >= row.refusedSince);
const timing = z
  .string()
  .regex(/^(0|[1-9]\d*)$/u)
  .transform(Number)
  .pipe(time);
const oldRow = z.union([
  z.tuple([z.literal('v2'), timing, timing, timing, name]).rest(name),
  z.tuple([timing, name]).rest(name),
]);

/** Validate the entire row, including migration rows: no damaged timing becomes an immediately due restart. */
function restoreRow(row: unknown, now: number): z.infer<typeof saved> | undefined {
  const v3 = z.tuple([z.literal('v3'), z.string()]).safeParse(row);
  if (v3.success) {
    try {
      const parsed = saved.safeParse(JSON.parse(v3.data[1]));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }
  const old = oldRow.safeParse(row);
  if (!old.success) return undefined;
  const values = old.data;
  const v2 = values[0] === 'v2';
  const servers = values.slice(v2 ? 4 : 1) as string[];
  const parsed = saved.safeParse({
    refusedSince: v2 ? values[1] : values[0],
    refusals: v2 ? values[2] : values[0] === 0 ? 0 : 1,
    notBefore: v2 ? values[3] : values[0],
    servers,
    handled: servers.map(server => ({ server, at: now })),
  });
  return parsed.success ? parsed.data : undefined;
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
  #saidReadFailure = false;

  constructor(private readonly ports: McpCatchUpPorts) {}

  /** Advice only, including while automatic restarts are off: no claim, move or restart is made by this read. */
  async outdated(): Promise<readonly { ferret: string; servers: string[] }[]> {
    await this.#load();
    const rows: { ferret: string; servers: string[] }[] = [];
    for (const [ferret, entry] of this.#pending) {
      const live = await this.#read(ferret);
      if (live !== undefined && live !== 'gone' && live.state !== 'stopped')
        rows.push({ ferret, servers: [...entry.servers] });
    }
    return rows;
  }

  /** MCP says these ferrets cannot call this server until they restart. */
  async behind(event: CatchUpEvent): Promise<void> {
    if (this.ports.restart === undefined) {
      this.#unable();
      return;
    }
    await this.#load();
    if (!this.#loaded) return;
    const now = this.ports.now();
    this.#prune();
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
      if (!this.#loaded) return;
      if (this.#prune()) await this.#save();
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
      const rows = z.record(name, z.unknown()).safeParse(await this.ports.store.read());
      if (!rows.success) {
        this.ports.log('warden.mcp_catch_up_damaged', { why: 'the saved file was dropped' });
        this.#loaded = true;
        this.#launchedEarly.clear();
        return;
      }
      for (const [ferret, raw] of Object.entries(rows.data)) {
        const row = restoreRow(raw, this.ports.now());
        if (row === undefined) {
          this.ports.log('warden.mcp_catch_up_damaged', { why: 'a saved row was dropped' });
          continue;
        }
        for (const { server, at } of row.handled) this.#queuedAt.set(pairKey(ferret, server), at);
        if (!this.#launchedEarly.has(ferret) && row.servers.length !== 0)
          this.#pending.set(ferret, { ...row, servers: new Set(row.servers) });
      }
      this.#loaded = true;
      this.#launchedEarly.clear();
    } catch {
      if (!this.#saidReadFailure) {
        this.#saidReadFailure = true;
        this.ports.log('warden.mcp_catch_up_unsaved', { why: 'what was waiting could not be read' });
      }
    } finally {
      this.#loading = undefined;
    }
  }

  /** Writes what is waiting now. Never over rows that were not read; a write that fails leaves memory as it is. */
  async #save(): Promise<boolean> {
    if (!this.#loaded) return false;
    return await this.#writes.run(async () => {
      const ledger = new Map<string, { server: string; at: number }[]>();
      for (const [key, at] of this.#queuedAt) {
        const [ferret, server] = JSON.parse(key) as [string, string];
        const entries = ledger.get(ferret) ?? [];
        entries.push({ server, at });
        ledger.set(ferret, entries);
      }
      const rows = Object.fromEntries(
        [...new Set([...this.#pending.keys(), ...ledger.keys()])].map(ferret => {
          const entry = this.#pending.get(ferret);
          return [
            ferret,
            [
              'v3',
              JSON.stringify({
                refusedSince: entry?.refusedSince ?? 0,
                refusals: entry?.refusals ?? 0,
                notBefore: entry?.notBefore ?? 0,
                servers: [...(entry?.servers ?? [])],
                handled: ledger.get(ferret) ?? [],
              }),
            ],
          ];
        }),
      );
      try {
        await this.ports.store.write(rows);
        return true;
      } catch {
        this.ports.log('warden.mcp_catch_up_unsaved', { why: 'what is waiting could not be written' });
        return false;
      }
    });
  }

  #prune(): boolean {
    let pruned = false;
    for (const [key, at] of this.#queuedAt)
      if (this.ports.now() - at >= MCP_CATCH_UP_WINDOW_MS) {
        this.#queuedAt.delete(key);
        pruned = true;
      }
    return pruned;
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
    if (await this.#blocked(ferret)) return false;
    const read = await this.#read(ferret);
    const decision = decideCatchUp(read);
    if (decision.act !== 'restart' || this.#pending.get(ferret) !== entry) return false;
    if (live === undefined || !restartKeeps(read as CatchUpFerret, live)) {
      await this.#refused(ferret, entry, 'would_not_keep_model');
      return false;
    }
    const stillAllowed = async (): Promise<boolean> => {
      if (await this.#blocked(ferret)) return false;
      const fresh = decideCatchUp(await this.#read(ferret));
      return (
        fresh.act === 'restart' &&
        fresh.runtime === decision.runtime &&
        this.#pending.get(ferret) === entry &&
        !(await this.#blocked(ferret))
      );
    };
    if (!(await stillAllowed())) return false;
    // Claim the whole attempt durably BEFORE it can restart. If the process dies or the completion write fails,
    // the saved pending row cannot run again until this window expires. Other saves carry the same claim too.
    const notBefore = entry.notBefore;
    entry.notBefore = this.ports.now() + MCP_CATCH_UP_WINDOW_MS;
    for (const server of entry.servers) this.#queuedAt.set(pairKey(ferret, server), this.ports.now());
    if (!(await this.#save())) {
      entry.notBefore = notBefore;
      return false;
    }
    if (!(await stillAllowed())) return false;
    const outcome = await restart(ferret, decision.runtime, live, stillAllowed).catch(
      () => ({ ok: false, code: 'failed' }) as const,
    );
    if (!outcome.ok) {
      if (outcome.code === 'plugin_unavailable') this.#unable();
      await this.#refused(ferret, entry, outcome.code);
      return false;
    }
    for (const server of entry.servers) this.#queuedAt.set(pairKey(ferret, server), this.ports.now());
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

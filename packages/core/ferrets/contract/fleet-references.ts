/**
 * THE FLEET A TEXT'S `:agent` AND `@file` ARE PROVED AGAINST, for any page that is not the ferret's own chat (a topic's page, a task's page):
 * ONE reader of the list every page already reads (`GET /v1/ferrets`, through the kernel's held read, so the body is kept on the device and a
 * second asker costs the daemon's `304`), and the two readers of a text built over it. No daemon contract: the route is the one Ferrets
 * already serves, and no page keeps a copy of its own.
 *
 * - NOTHING IS READ BEFORE A TEXT NEEDS IT. The list is asked for by the first `:name` or `@path` a text holds (the resolver below is what
 *   the reader calls for such a token); a text with neither never asks.
 * - `:agent` is proved from the names as Ferrets spells them (`provedAgentReference`). A list not read yet, or a read that failed, proves
 *   nothing: the token stays words, and becomes a link when the list arrives (the subscriber is told), without the words moving.
 * - `@file` is proved only in the folder of THE FERRET WHOSE TEXT IT IS. No ferret (a task nobody works, an old topic), no folder, no opener
 *   or a list that is not here: it stays words, never a guess in another ferret's folder.
 *
 * It is React-free on purpose (a plugin may not import another's app half): a plugin holds {@link FleetNames} through
 * `useSyncExternalStore` and hands the facts to {@link fleetReferenceFields}. A contract imports no kernel and reads no clock: the plugin hands in
 * the two ports ({@link FleetPorts}), its kernel's held read and its own `now`.
 */
import type { FerretsFileOpen } from './app-hooks/file-open.provided-hook.ts';
import { displayCallsign } from './callsign.ts';
import { provedAgentReference } from './agent-address.ts';
import { heldFerretMedia } from './ferret-files.ts';
import { type FileProofClient, openReferencedFile, resolveFilePaths } from './file-reference.ts';

/** The list every page reads. */
export const FERRETS_LIST_ROUTE = 'GET /v1/ferrets';

/** What the proofs need of one ferret. */
export interface FleetMember {
  readonly callsign: string;
  /** The callsign as Ferrets spells it (what `:agent` is proved against). */
  readonly handle?: string;
  /** Ferrets' state: whether `:callsign` may link to it. */
  readonly status?: string;
  /** What it works in (its folder): where an `@file` is proved. */
  readonly cwd?: string;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** Ferrets' list answer, row by row, read as loosely as the list is: a row with no id is dropped. */
export const parseFleet = (value: unknown): ReadonlyMap<string, FleetMember> => {
  const rows = Array.isArray(value)
    ? value
    : Array.isArray((value as { ferrets?: unknown } | null)?.ferrets)
      ? (value as { ferrets: unknown[] }).ferrets
      : [];
  const fleet = new Map<string, FleetMember>();
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue;
    const fields = row as Record<string, unknown>;
    const id = text(fields.id);
    if (id === undefined) continue;
    const handle = text(fields.name);
    const status = text(fields.state);
    const cwd = text(fields.folder);
    fleet.set(id, {
      callsign: displayCallsign(handle ?? id),
      ...(handle === undefined ? {} : { handle }),
      ...(status === undefined ? {} : { status }),
      ...(cwd === undefined ? {} : { cwd }),
    });
  }
  return fleet;
};

/** What a folder is listed through: the plugin's own client. */
export type FleetClient = FileProofClient;

/** What the plugin hands a store: its kernel's held read of the list (`heldRead(client, route, { quiet: true })`) and its clock. No defaults. */
export interface FleetPorts {
  readonly read: (route: string) => Promise<{ readonly body: unknown; readonly unchanged: boolean }>;
  readonly now: () => number;
}

const NONE: ReadonlyMap<string, FleetMember> = new Map();

/** The least time (ms) between two asks of the list again for a name it does not know, for the whole app. */
export const FLEET_AGAIN_MS = 60_000;

/** When the list was last asked for again, by any store of this app: one budget, so ten pages cost one read a minute. */
let lastAgainAt = Number.NEGATIVE_INFINITY;

/** For tests: forgets the app-wide budget. */
export const forgetFleetAgain = (): void => {
  lastAgainAt = Number.NEGATIVE_INFINITY;
};

/** One client's fleet: read once on demand, kept, told to every subscriber when it arrives. A failed read may be asked for again. */
export class FleetNames {
  #fleet: ReadonlyMap<string, FleetMember> = NONE;
  #reading: Promise<void> | undefined;
  #state: 'unread' | 'read' | 'failed' = 'unread';
  readonly #listeners = new Set<() => void>();
  #readAt = Number.NEGATIVE_INFINITY;
  #again: Promise<void> | undefined;
  readonly #read: FleetPorts['read'];
  readonly #now: () => number;

  constructor(ports: FleetPorts) {
    this.#read = ports.read;
    this.#now = ports.now;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): ReadonlyMap<string, FleetMember> => this.#fleet;

  state = (): 'unread' | 'read' | 'failed' => this.#state;

  /**
   * A text on screen holds a `:name` the list does not know: a ferret started after the list was read. Asks the list again with its etag (a `304`
   * when nothing moved), at most once in {@link FLEET_AGAIN_MS} for the whole app and never on a timer; nothing while a read is on its way or
   * before the first one. A failed read changes nothing, and the subscribers hear of it only when the list really changed.
   */
  noteUnknown(): void {
    if (this.#state !== 'read' || this.#again !== undefined) return;
    const now = this.#now();
    if (now - Math.max(lastAgainAt, this.#readAt) < FLEET_AGAIN_MS) return;
    lastAgainAt = now;
    this.#again = this.#read(FERRETS_LIST_ROUTE)
      .then(
        answer => {
          this.#readAt = this.#now();
          if (answer.unchanged) return;
          this.#fleet = parseFleet(answer.body);
          for (const listener of this.#listeners) listener();
        },
        () => undefined,
      )
      .finally(() => {
        this.#again = undefined;
      });
  }

  /** Asks for the list when nobody has (once; a failure lets the next ask try again). Resolves when the answer is in or failed. */
  ensure(): Promise<void> {
    this.#reading ??= this.#read(FERRETS_LIST_ROUTE).then(
      answer => {
        this.#fleet = parseFleet(answer.body);
        this.#state = 'read';
        this.#readAt = this.#now();
        for (const listener of this.#listeners) listener();
      },
      () => {
        this.#reading = undefined;
        this.#state = 'failed';
        for (const listener of this.#listeners) listener();
      },
    );
    return this.#reading;
  }
}

const stores = new WeakMap<object, FleetNames>();

/** The one store of this client (a plugin's client is one object for its life); the ports are those of the first ask. */
export const fleetOf = (client: FleetClient, ports: FleetPorts): FleetNames => {
  const held = stores.get(client);
  if (held !== undefined) return held;
  const made = new FleetNames(ports);
  stores.set(client, made);
  return made;
};

export interface FleetReferenceInput {
  readonly daemonId: string;
  /** The ferret the text belongs to; none: an `@file` proves nothing. */
  readonly ferret: string | undefined;
  readonly store: FleetNames;
  /** The names `store` holds now (what a snapshot gave): the surface is made again when they move. */
  readonly fleet: ReadonlyMap<string, FleetMember>;
  readonly client: FleetClient;
  /** Ferrets' `ferrets.file-open` (narrowed); without it an `@file` has no opener. */
  readonly fileOpen: FerretsFileOpen | undefined;
  /** Brings the Files panel on screen after the opener asked for a path. */
  readonly showFiles: () => void;
}

/** The reader fields of a reference surface this proves: `agentReferenceResolver`, `resolveFilePaths` and `onCodeReferenceOpen`, and `media`: the files its text shows. */
export const fleetReferenceFields = (input: FleetReferenceInput) => {
  const { daemonId, ferret, store, fleet, client, fileOpen, showFiles } = input;
  return {
    agentReferenceResolver: (lookup: {
      readonly sessionId?: string | undefined;
      readonly name?: string | undefined;
    }) => {
      // Called for a `:name` the text holds, so it is the first thing that needs the list.
      void store.ensure();
      const proved = provedAgentReference(
        lookup,
        [...fleet].map(([id, member]) => ({ id, name: member.handle, status: member.status ?? 'idle' })),
      );
      // A name the list does not know may be a ferret started since: ask again (rarely), and the link comes when the list does.
      if (proved === null) store.noteUnknown();
      return proved === null ? null : { daemonId, sessionId: proved.id, name: proved.name };
    },
    ...(ferret === undefined
      ? {}
      : {
          media: heldFerretMedia(client, ferret, async () => {
            await store.ensure();
            return store.getSnapshot().get(ferret)?.cwd;
          }),
        }),
    ...(ferret === undefined || fileOpen === undefined
      ? {}
      : {
          resolveFilePaths: async (candidates: readonly string[], signal: AbortSignal) => {
            await store.ensure();
            const folder = store.getSnapshot().get(ferret)?.cwd;
            // A list that did not come, or a ferret it does not hold: words, never a guess in another folder.
            if (store.state() !== 'read' || folder === undefined) return new Map<string, string>();
            return new Map(await resolveFilePaths(client, ferret, candidates, folder, signal));
          },
          onCodeReferenceOpen: (reference: Parameters<typeof openReferencedFile>[2]) => {
            if (openReferencedFile(fileOpen, ferret, reference)) showFiles();
          },
        }),
  };
};

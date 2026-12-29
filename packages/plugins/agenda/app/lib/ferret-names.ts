/**
 * THE FERRETS' NAMES, read after the first screen has painted (G1): an ask's row says only which ferret it is from (`from`,
 * an id), and the screen says who that is. It is Ferrets' own list (`GET /v1/ferrets`, a held read), asked once, never before
 * the first screen has drawn, and never needed for it: an id the list has not named yet shows as the callsign it spells.
 */

import { type AgendaCall, agendaHeldRead } from './agenda-call.ts';
import { displayCallsign } from '../shell.ts';
import { FERRETS_LIST } from './agenda-wire.ts';

/** What the screens say of a ferret. */
export interface FerretName {
  /** The callsign, drawn as the app draws one (`ms-98` → `Ms-98`). */
  readonly callsign: string;
  /** The callsign as Ferrets spells it (what `:agent` is proved against), when it has one. */
  readonly handle?: string;
  /** What it works on, when it has said. */
  readonly task?: string;
  /** Ferrets' state (`working`, `idle`, `stopped`…), which says whether `:callsign` may link to it. */
  readonly status?: string;
  /** What it works in (its folder), for proving an `@file`. */
  readonly cwd?: string;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** Ferrets' list answer, row by row, read as loosely as the list is: a row with no id is dropped. */
export const parseNames = (value: unknown): ReadonlyMap<string, FerretName> => {
  const rows = Array.isArray(value)
    ? value
    : Array.isArray((value as { ferrets?: unknown } | null)?.ferrets)
      ? (value as { ferrets: unknown[] }).ferrets
      : [];
  const names = new Map<string, FerretName>();
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue;
    const fields = row as Record<string, unknown>;
    const id = text(fields.id);
    if (id === undefined) continue;
    const task = text(fields.title);
    const handle = text(fields.name);
    const status = text(fields.state);
    const cwd = text(fields.folder);
    names.set(id, {
      callsign: displayCallsign(handle ?? id),
      ...(handle === undefined ? {} : { handle }),
      ...(task === undefined ? {} : { task }),
      ...(status === undefined ? {} : { status }),
      ...(cwd === undefined ? {} : { cwd }),
    });
  }
  return names;
};

const NONE: ReadonlyMap<string, FerretName> = new Map();

export class FerretNames {
  #names: ReadonlyMap<string, FerretName> = NONE;
  #reading: Promise<void> | undefined;
  #state: 'unread' | 'read' | 'failed' = 'unread';
  readonly #listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): ReadonlyMap<string, FerretName> => this.#names;

  /** Whether the list has been read: a deep link waits for a machine whose list is `unread`, and passes one whose read `failed`. */
  state = (): 'unread' | 'read' | 'failed' => this.#state;

  /**
   * The names Ferrets' own list drew (id -> the title it shows), handed over by the list that is already on the page: a name
   * is known with no read of this half's own. Adds ids this half does not know yet and keeps what a read of its own said.
   */
  learn(titles: ReadonlyMap<string, string>): void {
    let next: Map<string, FerretName> | undefined;
    for (const [id, title] of titles) {
      const known = this.#names.get(id);
      if (known?.task === title) continue;
      next ??= new Map(this.#names);
      next.set(id, { ...(known ?? { callsign: displayCallsign(id) }), task: title });
    }
    if (next === undefined) return;
    this.#names = next;
    for (const listener of this.#listeners) listener();
  }

  /** Reads the list once; a failed read leaves the names as they were and may be asked again. */
  read(client: AgendaCall): Promise<void> {
    this.#reading ??= agendaHeldRead(client, FERRETS_LIST).then(
      answer => {
        this.#names = parseNames(answer.body);
        this.#state = 'read';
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

/** What a row says of its ferret: the name the list gave, else the id's own callsign. */
export const ferretLabel = (names: ReadonlyMap<string, FerretName>, id: string | undefined): string | undefined =>
  id === undefined ? undefined : (names.get(id)?.callsign ?? displayCallsign(id));

/** The callsign the list gave a ferret, as a card says it ("Khyree"), or `undefined` while the list has not named it: never the task's title, never the id. */
export const calledBy = (names: ReadonlyMap<string, FerretName>, id: string): string | undefined => {
  const known = names.get(id);
  // A ferret the page only learned of (a title handed over, a row with no name) spells its id as a callsign: that is no name.
  return known?.handle === undefined ? undefined : known.callsign;
};

/** The name the list gave a ferret (the title it draws), or `undefined` while it has not said: never the raw id. */
export const knownFerretName = (names: ReadonlyMap<string, FerretName>, id: string): string | undefined => {
  const known = names.get(id);
  return known?.task ?? (known === undefined ? undefined : known.callsign);
};

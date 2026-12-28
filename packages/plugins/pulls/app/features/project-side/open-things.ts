/**
 * WHAT THE PROJECT PANEL HAS OPEN BESIDE A FERRET'S CHAT, each in a tab of its own: pull requests, runs of CI, issues. Kept for each
 * ferret on this device (addresses only: no text of a stranger's, no token). A stored value that is not exactly a list of addresses is
 * none, never trusted.
 */
import { z } from 'zod';
import { type Thing, ThingSchema, thingId } from '../../lib/thing.ts';

const PREFIX = 'fy.project-side.open-pr:';
/** The most kept open for one ferret: the one opened longest ago goes first. */
export const MAX_OPEN = 12;
const Stored = z.array(ThingSchema).max(MAX_OPEN);

/** The key for one ferret on one machine (two machines may hold ferrets with the same id). */
export const openThingsKey = (daemon: string, ferret: string): string => `${PREFIX}${JSON.stringify([daemon, ferret])}`;

/** Reads what was stored; nothing when it is not exactly that. */
export function parseThings(text: string | null): readonly Thing[] {
  if (text === null) return [];
  try {
    const read = Stored.safeParse(JSON.parse(text));
    return read.success ? read.data : [];
  } catch {
    return [];
  }
}

export interface OpenThings {
  readonly things: readonly Thing[];
  /** How often each thing was asked for in this visit, by its id: pressing the same comment again goes there again. */
  readonly asked: ReadonlyMap<string, number>;
  /** Where a thing was pressed IN THE PANEL in this visit: the id of the thing whose page it was on, or `''` for the panel's list. Back leads there. */
  readonly from: ReadonlyMap<string, string>;
}
const NONE: OpenThings = { things: [], asked: new Map(), from: new Map() };

/** The visit's own copy: it holds the place on each page, and stands where the store refuses. */
const held = new Map<string, OpenThings>();
const listeners = new Set<() => void>();

const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** What is open for this ferret now; the same object until it changes. */
export function openThings(daemon: string | undefined, ferret: string | undefined): OpenThings {
  if (daemon === undefined || ferret === undefined) return NONE;
  const key = openThingsKey(daemon, ferret);
  let state = held.get(key);
  if (state === undefined) {
    state = { ...NONE, things: parseThings(read(key)) };
    held.set(key, state);
  }
  return state;
}

function set(key: string, next: OpenThings): void {
  held.set(key, next);
  try {
    if (next.things.length === 0) window.localStorage.removeItem(key);
    // The schema drops the place: an address is what is kept.
    else window.localStorage.setItem(key, JSON.stringify(Stored.parse(next.things)));
  } catch {
    /* kept for this visit only */
  }
  for (const listener of [...listeners]) listener();
}

/** What was pressed somewhere beside a chat, by the id the shell carries to the panel of whichever chat is on screen. */
const asked = new Map<string, Thing>();
/** Holds a pressed thing for the panel that is about to show it; answers the id to name it by. */
export function askThing(thing: Thing): string {
  const id = thingId(thing);
  asked.set(id, thing);
  return id;
}
/** The pressed thing of that id. */
export const askedThing = (id: string): Thing | undefined => asked.get(id);

/** Opens a thing, or goes to the asked place in the one that is open already. */
export function openThing(
  daemon: string,
  ferret: string,
  thing: Thing,
  /** Pressed inside the panel: on the page of this thing (its id), or in the list (`''`). Absent: pressed anywhere else. */
  from?: string,
): string {
  const { things, asked: times, from: ways } = openThings(daemon, ferret);
  const id = thingId(thing);
  const next = things.some(each => thingId(each) === id)
    ? things.map(each => (thingId(each) === id ? thing : each))
    : [...things, thing].slice(-MAX_OPEN);
  const back = new Map(ways);
  if (from === undefined) back.delete(id);
  else if (from !== id) back.set(id, from);
  set(openThingsKey(daemon, ferret), {
    things: next,
    asked: new Map(times).set(id, (times.get(id) ?? 0) + 1),
    from: back,
  });
  return id;
}

export function closeThing(daemon: string, ferret: string, id: string): void {
  const state = openThings(daemon, ferret);
  const from = new Map([...state.from].filter(([thing, way]) => thing !== id && way !== id));
  set(openThingsKey(daemon, ferret), { ...state, things: state.things.filter(each => thingId(each) !== id), from });
}

/** Subscribes to changes of any ferret's open things (and of the store in another window). Returns how to stop. */
export function subscribeOpenThings(notify: () => void): () => void {
  const elsewhere = (event: StorageEvent): void => {
    if (event.key !== null && !event.key.startsWith(PREFIX)) return;
    for (const [key, state] of held) {
      if (event.key !== null && event.key !== key) continue;
      // What is open here too keeps its place on the page: only addresses travel between windows.
      const here = new Map(state.things.map(thing => [thingId(thing), thing]));
      held.set(key, { ...state, things: parseThings(read(key)).map(thing => here.get(thingId(thing)) ?? thing) });
    }
    notify();
  };
  listeners.add(notify);
  window.addEventListener('storage', elsewhere);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('storage', elsewhere);
  };
}

/** Forgets what every ferret of one computer has open: the stored keys and the visit's copy (it was unpaired). */
export function forgetOpenThings(daemon: string): void {
  const prefix = `${PREFIX}${JSON.stringify([daemon]).slice(0, -1)},`;
  try {
    for (const key of Object.keys(window.localStorage)) if (key.startsWith(prefix)) window.localStorage.removeItem(key);
  } catch {
    /* nothing stored that could be read */
  }
  for (const key of [...held.keys()]) if (key.startsWith(prefix)) held.delete(key);
  for (const listener of [...listeners]) listener();
}

/**
 * WHICH ITEMS THE PERSON CLOSED ON THIS DEVICE. An item that stood open and was closed, or whose question was put away over the message box, stays closed
 * here: it does not open by itself again and the message box is no reply to it, also after a reload and on the way back from another ferret, until he opens
 * it again or it asks something new. Its number at the message box stays. Nothing is sent: on another device it stands as before.
 *
 * It is noted as the item OPENS, so no way of closing it can be missed; while it stands open its own page decides, never this note.
 */
import type { AskFull, AskRow } from '../../contract/index.ts';
import { localKey } from '../shell.ts';
import type { AgendaRound } from './agenda-round.ts';
import { plainTitle } from './ask-view.ts';
import { currentRound, itemPageOf } from './item-page.ts';

export const CLOSED_ITEMS_KEY = localKey('agenda', 'closed-items');
/** How many items a device remembers: the oldest go first. */
const MAX_CLOSED = 200;

interface Closed {
  /** What it asked then, in one short word; empty when it was closed before that was read. */
  readonly asked: string;
  /** What its row in a list said then. */
  readonly row: string;
}

/** A short word for a long text: two of them are only ever compared. */
const shortOf = (text: string): string => {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
};

/** What an item ASKS: its question, its answers and which round it is. News in its text is no new question. `undefined` while it is not read. */
export const questionOf = (shown: AskFull | undefined, round: AgendaRound | undefined): string | undefined => {
  if (shown === undefined || (shown.type === 'agenda' && round === undefined)) return undefined;
  const page = round === undefined ? undefined : itemPageOf(round);
  return shortOf(
    JSON.stringify([
      plainTitle(shown.title),
      round === undefined
        ? (shown.options ?? []).map(option => option.label)
        : [round.action, page?.need, page?.steps, currentRound(round)],
    ]),
  );
};

const rowOf = (row: Pick<AskRow, 'at' | 'title'>): string => `${row.at} ${shortOf(plainTitle(row.title))}`;

const isClosed = (value: unknown): value is Closed => {
  const candidate = value as Partial<Closed> | null;
  return typeof candidate?.asked === 'string' && typeof candidate.row === 'string';
};
const parse = (raw: string | null): ReadonlyMap<string, Closed> => {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(parsed)) return new Map();
    return new Map(
      parsed.filter(
        (entry): entry is [string, Closed] =>
          Array.isArray(entry) && typeof entry[0] === 'string' && isClosed(entry[1]),
      ),
    );
  } catch {
    return new Map();
  }
};
const readRaw = (): string | null => {
  try {
    return globalThis.localStorage?.getItem(CLOSED_ITEMS_KEY) ?? null;
  } catch {
    return null;
  }
};
/** What the device holds, read once for each writing of it; a browser that keeps nothing still knows it until this page goes. */
let held: { readonly raw: string | null; readonly items: ReadonlyMap<string, Closed> } = {
  raw: null,
  items: new Map(),
};
const known = (): ReadonlyMap<string, Closed> => {
  const raw = readRaw();
  if (raw !== held.raw) held = { raw, items: parse(raw) };
  return held.items;
};
const write = (change: (items: Map<string, Closed>) => void): void => {
  const all = new Map(known());
  change(all);
  const items = new Map([...all].slice(-MAX_CLOSED));
  try {
    globalThis.localStorage?.setItem(CLOSED_ITEMS_KEY, JSON.stringify([...items]));
  } catch {
    // Storage that is full or denied: known until this page goes.
  }
  held = { raw: readRaw(), items };
};

const keyOf = (daemon: string, id: string): string => `${daemon}/${id}`;

export const closedItems = {
  /** `asked`: what it asks, `undefined` while that is not read. A page may be closed before that: then its row says which item was closed. */
  note: (daemon: string, row: Pick<AskRow, 'id' | 'at' | 'title'>, asked: string | undefined): void => {
    const key = keyOf(daemon, row.id);
    const before = known().get(key);
    const now = { asked: asked ?? '', row: rowOf(row) };
    if (before?.row === now.row && (asked === undefined || before.asked === asked)) return;
    write(items => {
      items.delete(key);
      items.set(key, now);
    });
  },
  /** It was closed here, and asks what it asked then. */
  asks: (daemon: string, row: Pick<AskRow, 'id' | 'at' | 'title'>, asked: string): boolean => {
    const closed = known().get(keyOf(daemon, row.id));
    return closed !== undefined && (closed.asked === asked || (closed.asked === '' && closed.row === rowOf(row)));
  },
  /** The same by its row alone, where nothing more of it is read. */
  stands: (daemon: string, row: Pick<AskRow, 'id' | 'at' | 'title'>): boolean =>
    known().get(keyOf(daemon, row.id))?.row === rowOf(row),
  /** It was answered or put off: when it comes back it is a new one. */
  forget: (daemon: string, id: string): void => {
    if (known().has(keyOf(daemon, id))) write(items => void items.delete(keyOf(daemon, id)));
  },
  /** A machine that is not paired any more. */
  forgetMachine: (daemon: string): void =>
    write(items => {
      for (const key of [...items.keys()]) if (key.startsWith(`${daemon}/`)) items.delete(key);
    }),
};

/**
 * THE ACTS OF AN ITEM, as its page draws them (owner, 28 Dec 2026: the act of an item is its bottom button; several specs stand each in its own tab
 * with its own Approve, and a list that ticks itself). An act is a question of its own that the program put on this item (`contract/v2/hung.ts` in Asks):
 * what it is, its version and its state come from the machine, never from a ferret's words. PURE.
 */
import type { HungAct } from '@ferretry/core-asks/contract/v2';
import type { SpecSeen } from '../../contract/slots.ts';
import type { AgendaRound } from './agenda-round.ts';
import { itemPageOf } from './item-page.ts';

/** What this app has a button for. A kind it does not know is drawn nowhere: a newer app does. */
type PressedHere = HungAct & { readonly kind: 'spec' | 'design' };

const pressedHere = (act: HungAct): act is PressedHere => act.kind === 'spec' || act.kind === 'design';

export interface ItemActs {
  /** One for each thing, its newest version, in the order the item shows them. */
  readonly each: readonly PressedHere[];
  /**
   * Each act has its button in its own tab, and none stands at the bottom. It goes by how many things the item HAS, not by how many still wait: with two of three
   * done the last button does not jump to the bottom under a finger.
   */
  readonly several: boolean;
}

export type ItemAct = ItemActs['each'][number];

const NONE: ItemActs = { each: [], several: false };

/** A question that rests and stands alone (its item is gone, or shows it no longer): its own page has the same line and the same way back to its button. */
const itself = (read: AgendaRound): ItemAct => ({
  id: read.id,
  kind: 'spec',
  thing: read.id,
  version: 1,
  asked: Number(read.etag.split('.v')[1] ?? 1),
  title: '',
  state: 'resting',
});

/** The acts of a read of an item; none for an item without, and for a machine that knows of none yet. */
export function itemActsOf(read: AgendaRound | undefined): ItemActs {
  if (read?.rests === true) return { each: [itself(read)], several: false };
  const hung = read?.hung;
  if (read === undefined || !Array.isArray(hung) || hung.length === 0) return NONE;
  const shown = (itemPageOf(read)?.tabs ?? []).flatMap(tab =>
    tab.kind === 'work' && (tab.work === 'spec' || tab.work === 'design') ? [`${tab.work}:${tab.task}`] : [],
  );
  const newest = new Map<string, ItemAct>();
  for (const act of (hung as readonly HungAct[]).filter(pressedHere)) {
    const thing = `${act.kind}:${act.thing}`;
    const held = newest.get(thing);
    // The same version asked again (its task was joined and taken back, or put aside): what waits counts, else the question asked last.
    if (held === undefined || act.version > held.version || (act.version === held.version && held.state === 'ended'))
      newest.set(thing, act);
  }
  const place = (act: ItemAct): number => {
    const at = shown.indexOf(`${act.kind}:${act.thing}`);
    return at < 0 ? shown.length : at;
  };
  const each = [...newest.values()].sort((a, b) => place(a) - place(b));
  const things = new Set([...shown, ...newest.keys()]).size;
  // The item's own question has the bottom: never one press for two things.
  return { each, several: each.length > 0 && (things > 1 || read.action.type !== 'got-it') };
}

/** Whether something here still waits for the person: then the item's own "Got it" is no answer to it. */
export const actsWait = (acts: ItemActs): boolean => acts.each.some(act => act.state !== 'ended');

/** `Load the map later`: the question's title without the words that only say what kind of question it is. */
export const actName = (act: Pick<ItemAct, 'title' | 'thing'>): string =>
  act.title.replace(/^Approve the (?:spec|design): /u, '').trim() || act.thing;

/** The same for a tab, cut at a word: the row of tabs is short. */
export const actTabName = (act: Pick<ItemAct, 'title' | 'thing'>): string => tabName(actName(act));

export const tabName = (name: string): string => {
  if (name.length <= TAB_LETTERS) return name;
  const cut = name.slice(0, TAB_LETTERS);
  return `${cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut}…`;
};
const TAB_LETTERS = 24;

export const actNoun = (act: Pick<ItemAct, 'kind'>): string => (act.kind === 'design' ? 'design' : 'spec');

/** What an act that is over says in a list, in the app's words; a ferret's words stand nowhere here. */
export const actEnd = (act: ItemAct): string | undefined => {
  if (act.ended === undefined) return undefined;
  if (act.ended.said === 'yes') return 'Approved';
  if (act.ended.said === 'no') return 'Not now';
  return act.ended.words === '' ? 'Not asked any more' : act.ended.words;
};

/**
 * What can be done with an act by what of it stands on the screen. `read`: open its tab first. `changed`: the text here is another version than the one asked
 * about. `newer`: the one asked about came while an older one is read, and the Board's view offers it. `no`: its owner takes no yes for it now. `press`: this very version was shown whole.
 */
export const actStands = (
  act: ItemAct,
  seen: SpecSeen | null | undefined,
): 'read' | 'changed' | 'newer' | 'no' | 'press' => {
  if (seen === null || seen === undefined) return 'read';
  if (seen.newest === act.version && seen.version < act.version) return 'newer';
  if (seen.newest > act.version || seen.version !== act.version) return 'changed';
  if (!seen.whole) return 'read';
  return seen.canApprove ? 'press' : 'no';
};

/** The tab of the item that shows the thing of an act. */
export const itemActTab = (read: AgendaRound, act: Pick<ItemAct, 'kind' | 'thing'>): string | undefined =>
  itemPageOf(read)?.tabs.find(tab => tab.kind === 'work' && tab.work === act.kind && tab.task === act.thing)?.id;

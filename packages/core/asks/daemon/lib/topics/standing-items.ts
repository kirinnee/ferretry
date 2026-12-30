/**
 * A LEAD'S OWN QUESTION THAT STANDS WITH ANOTHER LEAD'S. Two leads of one project ask the owner the same thing; the second gives its question up in
 * favour of the first (`fy agenda merge A9 --into A7 --same`), so the owner is asked once. Its item closes like any joined one, and its `tidy` fact
 * says that it stands: `stands: { heard }`, no table and no column (an older build keeps the key and tells only the ferret of the other item).
 *
 *  - THE ANSWER REACHES BOTH. Whatever the owner says on an item is one `deliver` row of the outbox, and there are two commits that write one
 *    (`service.ts`). {@link besideTheAnswer} adds the message for each standing ferret to that same commit, whatever road the answer took.
 *  - It is TOLD: the message is the other ferret's, never the owner's word, so nothing of the standing ferret is approved by it. The answer may
 *    start the standing ferret as one to its own item would, for it gave its question up for this very answer; every other word is held and starts nobody.
 *  - An item that only TELLS (a Got it that waits for its press) stands with another that tells, and with a question too: what it found lies in a tab before
 *    the owner answers, and it asks nothing that the answer could be taken for. A question never stands with one that only tells: the Got it there would be
 *    no answer to it ({@link standsWith}).
 *  - The first answer, or that the owner puts it away, ends the standing. A line they add to that answer is told too. What they ask back is told, and it goes on standing.
 *  - `heard` is the number of the newest act the standing ferret heard of (`ask_acts.seq`, which only grows). What it did not hear yet (an older build
 *    took the answer) is told by the pass (`standing-pass.ts`), which also opens the question again when the other is closed without an answer.
 */
import type { Statement } from '@ferretry/kernel/worker-db';
import {
  answeredInChat,
  askReference,
  isOwner,
  saysHeavy,
  titleSaysHeavy,
  withoutQuestionBackLine,
} from '../../../contract/v2/index.ts';
import { planOpenActs } from '../hung/statements.ts';
import type { AsksStorePort } from '../store/ports.ts';
import { type AskDb, idText } from '../store/rows.ts';
import { itemKeysOf, planItemKeys } from './item-keys.ts';
import { asksTheOwner } from './new-need.ts';
import type { StoredAgenda } from './service-parts.ts';
import type { ObjectDb } from './statements.ts';
import { type TidyFact, tidyFactsOf } from './tidy.ts';

/** Behind the mark of a joined item (`joined:<instant>`) while its question stands: what the pass looks for. */
const STANDS = '+stands';
export const standsMark = (at: string): string => `joined:${at}${STANDS}`;
/** Which marks the pass reads. */
export const STANDS_MARKS = `joined:%${STANDS}`;

/** The longest chain that is followed, as for every join. */
const MAX_CHAIN = 16;
/** The most questions that may stand with one item: each is a tab the owner reads. */
export const MAX_STANDING = 3;

export interface StandingItem {
  readonly id: number;
  readonly ferret: string;
  readonly heard: number;
  /** The version its join made: any later write ended it. */
  readonly v: number;
  /** It was answered or put away there: only a line added to that answer still concerns it. */
  readonly done: boolean;
  /** It asks nothing and waits for a Got it, as the other does. */
  readonly tells: boolean;
  /** Its tab on the item it was joined into. */
  readonly tab?: string;
}

/** What a fact says of a question that still stands; `undefined`: an ordinary join, or it was answered. */
export const standsOf = (fact: TidyFact | undefined): TidyFact['stands'] => {
  const stands = stoodOf(fact);
  return stands?.done === true ? undefined : stands;
};
const stoodOf = (fact: TidyFact | undefined): TidyFact['stands'] => {
  const stands = fact?.kind === 'joined' && fact.what === 'item' ? fact.stands : undefined;
  return typeof stands?.heard === 'number' ? stands : undefined;
};

/** The questions that stand with an item, also through items that were joined into it. */
export const standingOn = async (store: AsksStorePort, end: number): Promise<readonly StandingItem[]> =>
  (await stoodOn(store, end)).filter(item => !item.done);

/** Those and the ones that were answered there. */
async function stoodOn(store: AsksStorePort, end: number): Promise<readonly StandingItem[]> {
  const found: StandingItem[] = [];
  const seen = new Set([end]);
  let layer: readonly number[] = [end];
  for (let hop = 0; hop < MAX_CHAIN && layer.length > 0; hop += 1) {
    const next: number[] = [];
    for (const at of layer) {
      const ids = itemKeysOf(await store.one(planItemKeys(at))).joinedFrom.filter(id => !seen.has(id));
      for (const [id, fact] of await tidyFactsOf({ deps: { store } }, ids)) {
        if (fact.kind !== 'joined' || fact.what !== 'item' || fact.into !== idText(at)) continue;
        seen.add(id);
        next.push(id);
        const stands = stoodOf(fact);
        const ferret = stands === undefined ? null : ((await store.ask(id))?.from_ferret ?? null);
        if (stands === undefined || ferret === null) continue;
        const tab = (fact.moved as { readonly tab?: { readonly id: string } } | undefined)?.tab?.id;
        found.push({
          id,
          ferret,
          heard: stands.heard,
          v: fact.v,
          done: stands.done === true,
          tells: stands.tells === true,
          ...(tab === undefined ? {} : { tab }),
        });
      }
    }
    layer = next;
  }
  return found;
}

/**
 * Whether an answer on an item gives no right, by the one rule for what may be answered in a chat: no Request, no question of the program, none a yes
 * hangs on.
 */
export const givesNoRight = async (store: AsksStorePort, row: AskDb, object: ObjectDb): Promise<boolean> =>
  row.kind === 'agenda' &&
  answeredInChat({
    raisedBy: row.raised_by,
    raiser: row.raiser,
    raiseKey: row.raise_key,
    request: object.request_json ?? undefined,
    acts: (await store.one<{ n: number }>(planOpenActs(row.id)))?.n ?? 0,
  });

export type PlainKind = 'asks' | 'tells';

/** The one rule for which goes with which. `theirs` is `undefined` when that one is no plain item (any more). */
export const standsWith = (mine: PlainKind, theirs: PlainKind | undefined): boolean =>
  theirs === 'asks' || (theirs === 'tells' && mine === 'tells');

/** What a plain item of a ferret does: it asks something, or it only tells and waits for a Got it. `undefined`: an answer to it gives a right. */
export async function plainKind(store: AsksStorePort, row: AskDb, object: ObjectDb): Promise<PlainKind | undefined> {
  const { rounds, page } = JSON.parse(object.body_json) as StoredAgenda;
  const last = rounds.at(-1);
  if (last === undefined || !(await givesNoRight(store, row, object))) return undefined;
  return asksTheOwner(last.action, page) ? 'asks' : 'tells';
}

/**
 * What follows a Got it, read by what it DOES: "Then I buy it" and "Then I pay the invoice" are a silent yes; "cost", "fee" and "bill" are only the subject
 * ("I can work out a cost per order").
 */
const gotItDoes = (after: string): boolean => titleSaysHeavy(after) || /\b(?:pays?|charges?)\b/iu.test(after);

/**
 * Whether an answer to it is about money, deleting something or going public: what follows and the options by the one rule of words
 * the chat has (`saysHeavy`), the title of a question by `titleSaysHeavy`. Of one that only tells what follows its Got it is read, by {@link gotItDoes}; its
 * title is not, beside another that tells.
 */
export const isHeavy = (
  row: Pick<AskDb, 'title'>,
  { rounds, page }: Pick<StoredAgenda, 'rounds' | 'page'>,
): boolean => {
  const last = rounds.at(-1);
  if (last === undefined) return false;
  if (!asksTheOwner(last.action, page)) return gotItDoes(last.after);
  const options = last.action.type === 'choice' ? last.action.options : [];
  return (
    saysHeavy([last.after, ...options.flatMap(option => [option.label, option.detail])]) || titleSaysHeavy(row.title)
  );
};

/**
 * Moves the number of a standing question on: to this act, or to the newest of an item, and no act before it is told again. It names the number it read, so of two
 * that write it one is decided anew. `done`: it was answered or put away, and stands no more.
 */
export const heardUpTo = (
  item: StandingItem,
  act: number | { readonly newestOf: number },
  done: boolean,
): Statement[] => [
  {
    sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.stands.heard',
            max(?, ${typeof act === 'number' ? '?' : `(${NEWEST_ACT})`})${
              done ? ", '$.tidy.stands.done', json('true')" : ''
            })
          WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?) AND json_extract(content_json, '$.tidy.stands.heard') = ?
            AND json_extract(content_json, '$.tidy.stands.done') IS NULL
            AND EXISTS (SELECT 1 FROM asks WHERE id = ? AND version = ? AND state = 'archived')`,
    params: [item.heard, typeof act === 'number' ? act : act.newestOf, item.id, item.id, item.heard, item.id, item.v],
    expectChanges: 1,
  },
  ...(done
    ? [
        {
          sql: `UPDATE ask_objects SET verify_pending = replace(verify_pending, '${STANDS}', '') WHERE ask_id = ?`,
          params: [item.id],
          expectChanges: 1,
        },
      ]
    : []),
];

/** What the owner did there: answered it, put it away, asked something back, or added a line to an answer. */
export type SaidThere = 'answered' | 'away' | 'back' | 'more';

export const NEWEST_ACT = 'SELECT coalesce(max(seq), 0) AS n FROM ask_acts WHERE ask_id = ? LIMIT 1';

interface Outgoing {
  readonly effectId: string;
  readonly kind: string;
  readonly payload: string;
}

const and = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) as string}`;

/**
 * What an answer's message carries to start its ferret when that is stopped (`drainer.ts`): the question it gave up would have started it. No word of the owner
 * or of the other ferret is in the line, for it does not come as that ferret's.
 */
export const wakes = (
  mine: string,
  other: string,
  name: string,
  at: string,
): { readonly wake: string; readonly at: string } => ({
  wake: `${mine} was answered with ${other}, which it stood with. What was said comes as a message of ${name}; to read it now: fy topic agenda show ${other.slice(1)}`,
  at,
});

/** One message for each ferret whose questions stand there: which of them, whose item it is, and the owner's words with the question they were said to. */
export function toldBeside(
  standing: readonly StandingItem[],
  /** `asks`: it is a question, so the owner's answer says nothing of what only stood there to be read. */
  there: { readonly id: number; readonly ferret: string; readonly name: string; readonly asks: boolean },
  /** `at`: when the owner gave it; a stop that came after it stays a stop. */
  said: { readonly what: SaidThere; readonly text: string; readonly sendId: string; readonly at: string },
): readonly Outgoing[] {
  const other = askReference(idText(there.id));
  // The ferret of the item itself hears the owner's answer as its own.
  return [...new Set(standing.map(item => item.ferret))]
    .filter(each => each !== there.ferret)
    .map(ferret => {
      const mine = standing.filter(item => item.ferret === ferret);
      const refs = and(mine.map(item => askReference(idText(item.id))));
      const tells = mine.every(item => item.tells);
      const stood = `your ${tells ? 'item' : 'question'}${mine.length === 1 ? '' : 's'} ${refs}`;
      const where = `${other} of ${there.name}`;
      const unread =
        tells && there.asks
          ? `and ${stood} stood with it, in a tab there; nobody knows whether they read it. If your next step hangs on that, tell them once more.`
          : undefined;
      const heads: Readonly<Record<SaidThere, string>> = {
        answered:
          unread !== undefined
            ? `The owner answered ${where}, ${unread} What they said to the words below is told to you, and is no yes for a task, a plan or a topic of yours.`
            : `The owner answered ${where}, and ${stood} stood with it. This is told to you: it is ${tells ? 'what they said to the words below, with yours in a tab' : 'the answer to the question below'}, and no yes for a task, a plan or a topic of yours. If it is not what you ${tells ? 'told them, tell' : 'asked, ask'} anew.`,
        away: `The owner put ${where} away without an answer, ${unread ?? `and ${stood} stood with it: do not ask it again.`}`,
        back: `The owner asked something back on ${where}, and ${stood} ${mine.length === 1 ? 'stands' : 'stand'} with it. It is for ${there.name} to answer; you hear the owner's answer when it comes.`,
        more: `The owner added a line to what they said on ${where}, where ${stood} stood.`,
      };
      return {
        effectId: `stands:${idText(mine[0]?.id as number)}:${said.sendId}`,
        kind: 'deliver',
        // The other ferret's message, never the owner's word to this one.
        payload: JSON.stringify({
          ferret,
          // The line that tells the item's own ferret how to answer is not for this one: it is for the other ferret to answer.
          text: `${heads[said.what]}\n\n${said.what === 'back' ? withoutQuestionBackLine(said.text) : said.text}`,
          hold: true,
          ...(said.what === 'answered' && !tells ? wakes(refs, other, there.name, said.at) : {}),
          from: there.ferret,
        }),
      };
    });
}

/**
 * What the commit of an answer gains, or `undefined`: nothing stands with the item. An item that is something else since the join (a Request, one a yes
 * hangs on, a question that only told before) tells nobody, nor does one that was closed with all its ferret had (`swept`): the number moves on, and the pass opens what stood with it again.
 */
export async function besideTheAnswer(
  deps: {
    readonly store: AsksStorePort;
    readonly nameOf?: (ferret: string) => Promise<string | undefined>;
    /** The words of one ferret's item go to another: every known secret value is replaced by its marker. */
    readonly mask: (text: string) => Promise<string>;
  },
  row: AskDb,
  object: ObjectDb | undefined,
  by: string,
  effect: Outgoing,
  what: SaidThere | 'swept',
  at: string,
): Promise<{ readonly statements: readonly Statement[]; readonly outbox: readonly Outgoing[] } | undefined> {
  if (object === undefined || row.from_ferret === null || !isOwner(by)) return undefined;
  const { store } = deps;
  const stood = await stoodOn(store, row.id);
  // A line goes with the answer it was added to: whoever heard another answer since, or none, does not hear it.
  const newest =
    what === 'more' ? ((await store.one<{ n: number }>({ sql: NEWEST_ACT, params: [row.id] }))?.n ?? 0) : undefined;
  const all = stood.filter(item => (newest === undefined ? !item.done : item.done && item.heard === newest));
  if (all.length === 0) return undefined;
  if (what === 'swept')
    return { statements: all.flatMap(item => heardUpTo(item, { newestOf: row.id }, false)), outbox: [] };
  const kind = await plainKind(store, row, object);
  const standing = what === 'more' ? all : all.filter(item => standsWith(item.tells ? 'tells' : 'asks', kind));
  const others = all.filter(item => !standing.includes(item));
  const name = (await deps.nameOf?.(row.from_ferret).catch((): undefined => undefined)) ?? 'another ferret';
  const text = await deps.mask((JSON.parse(effect.payload) as { readonly text: string }).text);
  return {
    statements: [
      ...(what === 'more' ? [] : standing.flatMap(item => heardUpTo(item, { newestOf: row.id }, what !== 'back'))),
      ...others.flatMap(item => heardUpTo(item, { newestOf: row.id }, false)),
    ],
    outbox: toldBeside(
      standing,
      { id: row.id, ferret: row.from_ferret, name, asks: kind === 'asks' },
      { what, text, sendId: effect.effectId, at },
    ),
  };
}

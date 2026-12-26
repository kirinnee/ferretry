import { idInWords } from '@ferretry/core-asks/contract/v2';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import type { LoopNow, LoopNowState } from '../../../contract/loop-now.ts';

/**
 * WHERE EACH TASK'S LOOP IS NOW, as the Board holds it (the line "now" on a card; the lane Doing while a run goes on is `round-runs.ts`).
 * Loops tells the WHOLE present state of one task each time (`LoopNowSource`); this keeps the newest per task and never needs a
 * stored file of its own: at boot the Board asks Loops for all of it again. No ids ever reach a card: a ferret with no name is
 * left out of the words, never shown by its id.
 */

/** The names a card may say for ferrets (the call name); `undefined` for a ferret whose name is unknown. */
export type NameOf = (ferret: string) => string | undefined;

/**
 * What a card says of a role of a round: the verb (one worker, several workers), the noun for an unnamed worker, and whether the role
 * HAS a seat to be filled by a ferret (all but the judge and the quick fix, which a program does: the round may stand open with nobody in it).
 */
const ROLES: Readonly<
  Record<string, { readonly verb: string; readonly verbs: string; readonly noun: string; readonly seat: boolean }>
> = {
  builder: { verb: 'builds', verbs: 'build', noun: 'The builder', seat: true },
  reviewer: { verb: 'reviews', verbs: 'review', noun: 'A reviewer', seat: true },
  dampener: { verb: 'settles it', verbs: 'settle it', noun: 'The dampener', seat: true },
  'quick-fix': { verb: 'fixes it', verbs: 'fix it', noun: 'The fixer', seat: false },
  judge: { verb: 'judges it', verbs: 'judge it', noun: 'The judge', seat: false },
  checkpointer: {
    verb: 'checks whether it is worth going on',
    verbs: 'check whether it is worth going on',
    noun: 'The checkpointer',
    seat: true,
  },
  redesign: {
    verb: 'checks whether the design is right',
    verbs: 'check whether the design is right',
    noun: 'The designer',
    seat: true,
  },
};

/** A task reference (`F12`, `&F12`) in words: nothing a card says. A ferret's id or any other id is `idInWords`'s. */
const TASK_REF = /(?:^|[^A-Za-z0-9])&?[A-Z]\d+\b/;

/** Whether words carry an id of any kind (a task, a ferret, a commit): the owner never meets one on a card. */
const hasId = (words: string): boolean => TASK_REF.test(words) || idInWords(words) !== undefined;

/** What a card says of an ended loop whose sentence names an id; a loop that waits for the owner never says it waits (the mark "needs you" does). */
const ENDED_PLAIN: Readonly<Record<'passed' | 'stopped' | 'asked', string>> = {
  passed: 'The loop passed',
  stopped: 'The loop stopped',
  asked: 'The loop stopped',
};

/**
 * The call name a card says for a ferret, as every reader spells it (`displayCallsign`): `undefined` when it has none, only the placeholder,
 * or a name that is an id.
 */
export const callNameOf = (raw: string, ferret: string): string | undefined => {
  const name = raw.trim();
  if (name === '' || name === ferret || name === 'interactive' || idInWords(name) !== undefined) return undefined;
  return displayCallsign(name);
};

/** The most names a card lists; more is said as a count. */
const MOST_NAMES = 3;

/** `A`, `A and B`, `A, B and C`; with more than three: `A, B and 3 more`. */
const listed = (names: readonly string[]): string => {
  if (names.length > MOST_NAMES) return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};

/** The longest line a card says (the card view allows 300): a longer one is cut at a word and ends in an ellipsis, never unreadable. */
const MOST_LETTERS = 280;
const clipped = (words: string): string =>
  words.length <= MOST_LETTERS ? words : `${words.slice(0, MOST_LETTERS - 1).replace(/\s+\S*$/u, '')}…`;

const instantOf = (text: string): number => {
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? 0 : parsed;
};

/** Whether `next` is newer than `held`: a later generation, or the same generation with a later (or equal and later-seen) instant. */
const newer = (held: LoopNow, next: LoopNow): boolean =>
  next.generation !== held.generation ? next.generation > held.generation : instantOf(next.at) >= instantOf(held.at);

/** The words of one present state: the loop began, a round runs, or it ended (Loops's own sentence). Never an id. */
export const nowWords = (state: LoopNowState, nameOf: NameOf): string => clipped(wordsOf(state, nameOf));

const wordsOf = (state: LoopNowState, nameOf: NameOf): string => {
  switch (state.kind) {
    case 'began':
      return 'The loop began';
    case 'ended':
      // Loops's sentence may name a task or a ferret: a card says no ids, so such a sentence gives way to a plain one. A loop that waits for
      // the owner is said to have stopped; "needs you" is the mark that asks.
      return state.how === 'asked' || hasId(state.words) ? ENDED_PLAIN[state.how] : state.words;
    case 'working': {
      const round =
        state.of !== undefined && state.of > 1 ? `Round ${state.round} of ${state.of}` : `Round ${state.round}`;
      if (state.role === 'checks') return `${round}. Checks run`;
      const role = ROLES[state.role];
      if (role === undefined) return `${round} runs`;
      // An open seat is not work: nobody builds or reviews until a ferret sits in it.
      if (role.seat && state.ferrets.length === 0) {
        const waits = state.waitsFor === undefined || hasId(state.waitsFor) ? undefined : state.waitsFor.trim();
        return waits === undefined || waits === ''
          ? `${round}. ${role.noun} comes next`
          : `${round}. Waits for ${waits}`;
      }
      const names = state.ferrets.flatMap(ferret => nameOf(ferret) ?? []);
      if (names.length < 2) return `${round}. ${names[0] ?? role.noun} ${role.verb}`;
      return `${round}. ${listed(names)} ${role.verbs}`;
    }
  }
};

interface Held {
  readonly state: LoopNow;
  /** The words of the card line, made when the state arrived (the names of the ferrets were read then). */
  readonly words: string;
}

export class LoopNowBoard {
  readonly #held = new Map<string, Held>();

  /**
   * Takes one task's present state, with the call names of its ferrets. `true` only when the WORDS of its line changed (or it had none): the
   * newer state is always kept, but a state that says the same words again (a later instant, a new look) announces nothing, so a card is not
   * written again for it. `false` also when an older state was ignored.
   */
  apply(next: LoopNow, nameOf: NameOf): boolean {
    const held = this.#held.get(next.task);
    if (held !== undefined && !newer(held.state, next)) return false;
    const words = nowWords(next.now, nameOf);
    this.#held.set(next.task, { state: next, words });
    return held?.words !== words;
  }

  /**
   * Loops's answer to "what is now" (its `all`): every loop that is going on or ended lately, whole. Each named task is applied as a push is (an
   * older state never overwrites a newer one); a task it does NOT name has no loop, and what was held of it is forgotten, unless it was told AFTER
   * the answer was asked for (`askedAtMs`). Returns the tasks whose line changed.
   */
  applyAll(all: readonly LoopNow[], askedAtMs: number, nameOf: NameOf): readonly string[] {
    const changed = new Set<string>();
    const named = new Set<string>();
    for (const each of all) {
      named.add(each.task);
      if (this.apply(each, nameOf)) changed.add(each.task);
    }
    for (const [task, held] of [...this.#held]) {
      if (named.has(task) || instantOf(held.state.at) >= askedAtMs) continue;
      this.#held.delete(task);
      changed.add(task);
    }
    return [...changed];
  }

  /** The line "now" of a task, or `undefined` when Loops told nothing about it. */
  line(task: string): string | undefined {
    return this.#held.get(task)?.words;
  }
}

import type { LoopNow, LoopNowState } from '../../../contract/loop-now.ts';

/**
 * WHERE EACH TASK'S LOOP IS NOW, as the Board holds it (the line "now" on a card; the lane Doing while a run goes on is `round-runs.ts`).
 * Loops tells the WHOLE present state of one task each time (`LoopNowSource`); this keeps the newest per task and never needs a
 * stored file of its own: at boot the Board asks Loops for all of it again. No ids ever reach a card: a ferret with no name is
 * left out of the words, never shown by its id.
 */

/** The names a card may say for ferrets (the call name); `undefined` for a ferret whose name is unknown. */
export type NameOf = (ferret: string) => string | undefined;

/** The verb of a role of a round; an unknown role gets none, and the words say "Round 2 runs". */
const VERBS: Readonly<Record<string, { readonly verb: string; readonly noun: string }>> = {
  builder: { verb: 'builds', noun: 'The builder' },
  reviewer: { verb: 'reviews', noun: 'A reviewer' },
  dampener: { verb: 'settles it', noun: 'The dampener' },
  'quick-fix': { verb: 'fixes it', noun: 'The fixer' },
  judge: { verb: 'judges it', noun: 'The judge' },
  checkpointer: { verb: 'saves a checkpoint', noun: 'The checkpointer' },
  redesign: { verb: 'redesigns it', noun: 'The designer' },
};

/** A task reference (`F12`, `&F12`) or a ferret's session id in words: nothing a card says. */
const TASK_REF = /(?:^|[^A-Za-z0-9])&?[A-Z]\d+\b|\bmy[0-9a-z]{3,}-[0-9a-f]{4,}\b/;

/** What a card says of an ended loop when Loops's own sentence names a task. */
const ENDED_PLAIN: Readonly<Record<'passed' | 'stopped' | 'asked', string>> = {
  passed: 'The loop passed',
  stopped: 'The loop stopped',
  asked: 'The loop is waiting for your word',
};

const instantOf = (text: string): number => {
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? 0 : parsed;
};

/** Whether `next` is newer than `held`: a later generation, or the same generation with a later (or equal and later-seen) instant. */
const newer = (held: LoopNow, next: LoopNow): boolean =>
  next.generation !== held.generation ? next.generation > held.generation : instantOf(next.at) >= instantOf(held.at);

/** The words of one present state: the loop began, a round runs, or it ended (Loops's own sentence). Never an id. */
export const nowWords = (state: LoopNowState, nameOf: NameOf): string => {
  switch (state.kind) {
    case 'began':
      return 'The loop began';
    case 'ended':
      // Loops's sentence may name a task ("F12 is parked"): a card says no ids, so such a sentence gives way to a plain one.
      return TASK_REF.test(state.words) ? ENDED_PLAIN[state.how] : state.words;
    case 'working': {
      const round = state.of > 1 ? `Round ${state.round} of ${state.of}` : `Round ${state.round}`;
      if (state.role === 'checks') return `${round}. Checks run`;
      const role = VERBS[state.role];
      if (role === undefined) return `${round} runs`;
      const names = state.ferrets.flatMap(ferret => nameOf(ferret) ?? []);
      const who = names.length === 0 ? role.noun : names.length === 1 ? (names[0] ?? role.noun) : names.join(' and ');
      return `${round}. ${who} ${role.verb}`;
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

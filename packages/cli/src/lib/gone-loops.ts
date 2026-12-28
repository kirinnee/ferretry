/** The words of Loops that are gone, and what each is refused with (gathered by `gone-words.ts`). */
import { type GoneWord, quoted, type TypedLine } from './gone-words.ts';

/** A value typed after a flag, in one line; a placeholder when none was typed. */
const said = (typed: TypedLine, name: string, placeholder: string): string => {
  const value = typed.flag(name);
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ') : placeholder;
};

/** The id of a task as it was typed, WITHOUT the sign (`&F12` gives `F12`: a shell cuts a line at `&`), or a placeholder when none was. */
const taskOf = (typed: TypedLine): string =>
  typed.args.find(each => /^&?[A-Za-z]\d+$/u.test(each))?.replace(/^&/u, '') ?? '<task>';

export const GONE_LOOP_WORDS: readonly GoneWord[] = [
  {
    words: ['task', 'triage'],
    flag: ['loop', 'loop-why', 'loop-said'],
    name: '--loop`, `--loop-why`, `--loop-said',
    plural: true,
    why: 'A task knows no loop any more, and nothing was triaged.',
    command: typed => typed.without('loop', 'loop-why', 'loop-said'),
  },
  {
    words: ['task', 'loop'],
    why: 'A task knows no loop any more, so there is nothing to answer. Whoever wants a loop starts one with `fy round start`, which starts paid ferrets: it is not pasted here.',
    command: typed => `${typed.binary} task show ${taskOf(typed)}`,
  },
  {
    words: ['round', 'design'],
    why: 'A loop no longer stops to ask for a design review, so nobody answers one. If you were told to, write your opinion on the task.',
    command: typed =>
      `${typed.binary} task note ${taskOf(typed)} ${quoted(`${said(typed, 'decision', '<patch or redesign>')}: ${said(typed, 'invariant', '<the one invariant>')} (${said(typed, 'why', '<why>')})`)}`,
  },
  {
    words: ['round', 'start'],
    flag: ['fixer', 'verifier'],
    name: '--fixer`, `--verifier',
    plural: true,
    why: "The builder's runtime repairs what the reviewers find, and the first reviewer's runtime verifies it.",
    command: typed => typed.without('fixer', 'verifier'),
  },
];

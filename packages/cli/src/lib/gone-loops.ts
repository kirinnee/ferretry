/** The words of Loops that are gone, and what each is refused with (gathered by `gone-words.ts`). */
import { type GoneWord, quoted, type TypedLine } from './gone-words.ts';

/** A value typed after a flag, in one line; a placeholder when none was typed. */
const said = (typed: TypedLine, name: string, placeholder: string): string => {
  const value = typed.flag(name);
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ') : placeholder;
};

export const GONE_LOOP_WORDS: readonly GoneWord[] = [
  {
    words: ['round', 'design'],
    why: 'A loop no longer stops to ask for a design review, so nobody answers one. If you were told to, write your opinion on the task.',
    command: typed =>
      `${typed.binary} task note ${typed.args.find(each => /^[A-Za-z]\d+$/u.test(each)) ?? '<task>'} ${quoted(`${said(typed, 'decision', '<patch or redesign>')}: ${said(typed, 'invariant', '<the one invariant>')} (${said(typed, 'why', '<why>')})`)}`,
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

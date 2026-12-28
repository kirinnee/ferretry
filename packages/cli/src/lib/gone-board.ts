/** The words of the Board that are gone, and what each is refused with (gathered by `gone-words.ts`). */
import { type GoneWord, quoted, type TypedLine } from './gone-words.ts';

const taskOf = (typed: TypedLine): string => typed.args.find(each => /^&?[A-Za-z]\d+$/u.test(each)) ?? '<task>';

/** What was said of the loop, as one line of a note: the answer, why, and the owner's words when they were typed. */
const answered = (typed: TypedLine): string => {
  const [why, said] = ['why', 'said'].map(name => typed.flag(name));
  return [
    `loop: ${typed.args.find(each => /^(?:yes|no)$/iu.test(each)) ?? 'no'}`,
    ...(typeof why === 'string' ? [why] : []),
    ...(typeof said === 'string' ? [`the owner said: ${said}`] : []),
  ]
    .join('. ')
    .replace(/\s+/gu, ' ');
};

export const GONE_BOARD_WORDS: readonly GoneWord[] = [
  {
    words: ['task', 'loop'],
    why: 'A task knows no loop any more: a loop runs only when somebody starts one, with `fy round start`. What you wanted to say goes on the task as a note.',
    command: typed => `${typed.binary} task note ${taskOf(typed)} ${quoted(answered(typed))}`,
  },
  {
    words: ['task', 'triage'],
    flag: ['loop', 'loop-why', 'loop-said'],
    name: '--loop`, `--loop-why`, `--loop-said',
    plural: true,
    why: 'A task knows no loop any more, and nothing was triaged. For a loop, start one after the plan: `fy round start`.',
    command: typed => typed.without('loop', 'loop-why', 'loop-said'),
  },
];

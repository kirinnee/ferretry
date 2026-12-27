/**
 * DOES AN ANSWER FROM THE AGENDA ACT? (orion, 2026-12-23, from everlee's ANSWERS-THAT-DO-NOTHING). A list row offers a one-tap
 * answer (Approve, Done, Use default) only when the raiser really acts on it; every other row says Open (an approval or a held
 * change: Review) and opens the item. It is an ALLOW list, so a raiser nobody thought of gets Open and never Approve.
 *
 * Each entry names the code that reads the answer (file:line, as of this commit). A notice keeps "Got it" from anybody.
 */
import type { AskRow } from '../../contract/index.ts';

/** A raiser whose answer acts: the kinds of ask it acts on, and the code that reads the answer. */
export interface ActingRaiser {
  readonly types: readonly AskRow['type'][];
  readonly proof: string;
}

const QUESTION_TYPES: readonly AskRow['type'][] = [
  'permission',
  'agenda',
  'choice',
  'yesno',
  'review',
  'reply',
  'form',
];

/** Raisers whose answer is read and acted on, BY KIND of ask too (allow by raiser AND type): any other kind of theirs says Open. */
export const RAISERS_THAT_ACT: Readonly<Record<string, ActingRaiser>> = {
  tools: { types: ['permission'], proof: 'plugins/tools/daemon/index.ts:192 registerSource apply' },
  warden: {
    types: ['permission', 'choice'],
    proof:
      'plugins/warden/daemon/features/050-moves.feature.ts:212 registerSource (move proposals); its machine-pressure task (machine-pressure-notice.ts:96-103) acts on nothing',
  },
  board: { types: ['agenda'], proof: 'plugins/board/daemon/index.ts:109 registerSource apply: world.applyAnswer' },
  conversation: {
    types: QUESTION_TYPES,
    proof:
      'plugins/conversation/daemon/features/questions.feature.ts:181 registerSource (a ferret\u2019s question; its task kind does not)',
  },
  'git-accounts': {
    types: ['yesno', 'permission'],
    proof:
      'plugins/git-accounts/daemon/features/owner-question/owner-question.ts:165 registerSource (merge consent, Ask me)',
  },
  create: {
    types: ['permission'],
    proof: 'plugins/create/daemon/lib/spend.ts:199-238 reads approve/reject from the answers feed (a dear paid call)',
  },
};

/**
 * Whether answering this row from the list does something: an ask a FERRET raised itself goes to that ferret (`raisedBy: 'agent'`),
 * and a plugin's ask acts only when that plugin is on {@link RAISERS_THAT_ACT} FOR THAT KIND of ask.
 */
export const actsOnAnswer = (row: Pick<AskRow, 'raisedBy' | 'raiser' | 'type'>): boolean => {
  if (row.raisedBy === 'agent') return true;
  if (row.raiser === undefined || !Object.hasOwn(RAISERS_THAT_ACT, row.raiser)) return false;
  return RAISERS_THAT_ACT[row.raiser]?.types.includes(row.type) === true;
};

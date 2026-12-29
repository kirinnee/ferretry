import { GH_QUESTION_KEY, MERGE_QUESTION_KEY } from '@ferretry/core-asks/contract/v2';
import type { AskFull } from '../../contract/index.ts';

const PLAIN_YES: readonly string[] = ['Yes', 'Allow once'];
const OF_A_PULL = new RegExp(`^${MERGE_QUESTION_KEY}[0-9a-f]{24}:`, 'u');
/** Git accounts writes these under and over a push (`merge-consent/resolver.ts`, `askOfPush`), and nobody else can write in its question. */
const PUSH_LINE = /^- A direct push, with no pull request, in /mu;
const DELETES = 'No pull request: deletes ';

/**
 * What the button of the plain yes says: what it allows. Known by who asks, by the key and by the daemon's own lines, never by the title; what is SENT stays the
 * option the question carries. A question that does not prove what it is keeps its word.
 */
export const yesSays = (
  ask: Partial<Pick<AskFull, 'raiser' | 'raiseKey' | 'why'>>,
  label: string,
  /** What the yes to a merge says beside its box (`mergeWordsBeside`). */
  ofMerge?: string | undefined,
): string => {
  const { raiser, raiseKey = '', why = '' } = ask;
  if (!PLAIN_YES.includes(label)) return label;
  if (raiser === 'tools' && raiseKey.startsWith('tool-ask:')) return 'Allow this tool';
  if (raiser !== 'git-accounts') return label;
  if (raiseKey.startsWith(GH_QUESTION_KEY)) return 'Allow this command';
  if (!raiseKey.startsWith(MERGE_QUESTION_KEY)) return label;
  if (OF_A_PULL.test(raiseKey)) return ofMerge ?? label;
  if (!PUSH_LINE.test(why)) return label;
  return why.startsWith(DELETES) ? 'Delete this branch' : 'Allow this push';
};

import { GH_QUESTION_KEY, MERGE_QUESTION_KEY } from '@ferretry/core-asks/contract/v2';
import type { AskFull } from '../../contract/index.ts';

const PLAIN_YES: readonly string[] = ['Yes', 'Allow once'];
const OF_A_PULL = new RegExp(`^${MERGE_QUESTION_KEY}[0-9a-f]{24}:`, 'u');
/** Git accounts writes these under and over a push (`merge-consent/resolver.ts`, `askOfPush`), and nobody else can write in its question. */
const PUSH_LINE = /^- A direct push, with no pull request, in /mu;
/** What Create asks before a dear call; its price is what the yes spends. */
const SPENDS = /^Spend (\$\d[\d.,]*) on /u;
/** The first words of how a tool is asked for (`asks-needs.ts` of Tools). */
const TOOL_SAYS: readonly (readonly [string, string])[] = [
  ['Approve installs ', 'Install this tool'],
  ['Approve updates ', 'Update this tool'],
];
const DELETES = 'No pull request: deletes ';

/** The short thing a permission allows. One that acknowledges only, or that a ferret worded itself, proves nothing and has none. */
const permissionSays = ({
  raiser,
  title = '',
  howToResolve = '',
}: Partial<Pick<AskFull, 'raiser' | 'title' | 'howToResolve'>>): string | undefined => {
  if (raiser === 'create') {
    const price = SPENDS.exec(title)?.[1];
    return price === undefined ? undefined : `Spend ${price}`;
  }
  return raiser === 'tools' ? TOOL_SAYS.find(([begins]) => howToResolve.startsWith(begins))?.[1] : undefined;
};

/**
 * What the button of the plain yes says: what it allows. Known by who asks, by the key and by the daemon's own lines, never by the title; what is SENT stays the
 * option the question carries. A question that does not prove what it is keeps its word.
 */
export const yesSays = (
  ask: Partial<Pick<AskFull, 'type' | 'raiser' | 'raiseKey' | 'why' | 'title' | 'howToResolve'>>,
  label: string,
  /** What the yes to a merge says beside its box (`mergeWordsBeside`). */
  ofMerge?: string | undefined,
): string => {
  const { raiser, raiseKey = '', why = '' } = ask;
  if (ask.type === 'permission' && label === 'Approve') return permissionSays(ask) ?? label;
  if (!PLAIN_YES.includes(label)) return label;
  if (raiser === 'tools' && raiseKey.startsWith('tool-ask:')) return 'Allow this tool';
  if (raiser !== 'git-accounts') return label;
  if (raiseKey.startsWith(GH_QUESTION_KEY)) return 'Allow this command';
  if (!raiseKey.startsWith(MERGE_QUESTION_KEY)) return label;
  if (OF_A_PULL.test(raiseKey)) return ofMerge ?? label;
  if (!PUSH_LINE.test(why)) return label;
  return why.startsWith(DELETES) ? 'Delete this branch' : 'Allow this push';
};

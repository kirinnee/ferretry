import {
  type AccountDefaultLine,
  type AccountDefaultsFile,
  accountDefaultLines,
  accountDefaultScopeWords,
} from './routes/accounts.ts';

const addressOf = (line: AccountDefaultLine): string => JSON.stringify([line.scope, line.within ?? null, line.key]);

/** One line an account act (rename, merge) is moving to the account the owner already named, while the write is in flight. */
interface FollowedLine {
  readonly address: string;
  readonly account: string;
}

/**
 * The lines an owner's account act (a rename or a merge) is moving RIGHT NOW. A line that only follows the account it
 * already named is no new choice, so it needs no `approve-account-default` proof (owner ruling 2026-12-17: a lasting act
 * is a default ADDED or CHANGED by the owner's choice). Held by the one writer that announces them, for the one write.
 */
const following: FollowedLine[] = [];

/**
 * Announces the lines `after` moves from `before` as following an account act, until the returned release runs. Only a
 * line that exists on both sides counts; the judgement skips exactly that address AND that new account, so any other
 * change the same write carries is still judged.
 */
export function announceFollowedDefaults(before: AccountDefaultsFile, after: AccountDefaultsFile): () => void {
  const was = new Map(accountDefaultLines(before).map(line => [addressOf(line), line.account]));
  const mine: FollowedLine[] = accountDefaultLines(after)
    .filter(line => was.has(addressOf(line)) && was.get(addressOf(line)) !== line.account)
    .map(line => ({ address: addressOf(line), account: line.account }));
  following.push(...mine);
  return () => {
    for (const line of mine) following.splice(following.indexOf(line), 1);
  };
}

/**
 * What a write of the file puts in the owner's name. `both` is the old judgement (an added or changed line AND a
 * removed one); `added-or-changed` is the one the file is held by: removing a line only takes a default away, so it is
 * never a loosening, and a line an account act is following is not a new choice either.
 */
export function accountDefaultsDifferences(
  before: AccountDefaultsFile,
  after: AccountDefaultsFile | undefined,
  of: 'both' | 'added-or-changed' = 'both',
): readonly string[] {
  const was = new Map(accountDefaultLines(before).map(line => [addressOf(line), line]));
  const now = new Map(accountDefaultLines(after ?? {}).map(line => [addressOf(line), line]));
  const sentences: string[] = [];
  for (const [where, line] of of === 'both' ? [...now, ...was] : [...now]) {
    if (was.get(where)?.account === now.get(where)?.account) continue;
    if (of === 'added-or-changed' && following.some(f => f.address === where && f.account === now.get(where)?.account))
      continue;
    const sentence = `changes which account a sign-in item offers first for ${line.key} in ${accountDefaultScopeWords(line)}`;
    if (!sentences.includes(sentence)) sentences.push(sentence);
  }
  return sentences;
}

/**
 * A Codex Pro login's stored size goes only when a refresh really read ANOTHER plan word we know (Plus, Team, Free ...). A refresh that
 * failed, read no word at all, or a word we do not know, keeps what the person typed: one bad minute at the maker must not take it away
 * and ask them again. The daemon then removes that ONE key from the person's own file, through the usual write with its etag: if the
 * person has the file open or just changed it, theirs wins and the next reading tries again; a file that is broken or held is not touched.
 * The size only draws a number: nothing that starts, moves or stops a ferret reads it.
 */
import { isOtherKnownCodexPlan, type LoginView } from '../../../contract/index.ts';

export interface CodexSizeSweepDeps {
  readonly logins: () => Promise<readonly LoginView[]>;
  /** The state of one login's own file. */
  readonly state: (id: string) => 'absent' | 'valid' | 'invalid' | 'held';
  /** The etag of that file right now. */
  readonly etag: (id: string) => string;
  /** The one write: only the key `codexProSize`, removed. `written` means it landed; anything else means nothing changed. */
  readonly clear: (id: string, ifMatch: string) => Promise<'written' | 'refused'>;
}

/** The logins whose stored size was removed this time. */
export async function sweepCodexSizes(deps: CodexSizeSweepDeps): Promise<readonly string[]> {
  const cleared: string[] = [];
  for (const login of await deps.logins()) {
    if (login.codexProSize === undefined) continue;
    if (!isOtherKnownCodexPlan(login.status.planType)) continue;
    if (deps.state(login.id) !== 'valid') continue;
    // The etag is read just before the write: an edit made since is not ours to overwrite.
    if ((await deps.clear(login.id, deps.etag(login.id))) === 'written') cleared.push(login.id);
  }
  return cleared;
}

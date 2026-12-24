import type { LeadStanding } from '../lead-standing.ts';

/** What telling needs: who is still there, and a send that says whether it was delivered. */
export interface TellDeps {
  readonly tell: (ferret: string, sendId: string, message: string) => Promise<boolean>;
  readonly leadStanding: (ferret: string) => Promise<LeadStanding>;
}

/**
 * Tells each ferret once under `sendId:<ferret>`. A ferret that is GONE (not found, with every record loaded) is skipped (nobody to
 * tell); one that exists and could not be told, or whose records are not loaded yet, holds the item open for the next pass. `true`
 * once everybody who can be told was.
 */
export async function tellAll(
  deps: TellDeps,
  ferrets: readonly (string | undefined)[],
  sendId: string,
  message: string,
): Promise<boolean> {
  let all = true;
  for (const ferret of new Set(ferrets.filter((each): each is string => each !== undefined))) {
    const standing = await deps.leadStanding(ferret);
    if (standing === 'gone') continue;
    if (standing === 'unknown') {
      all = false;
      continue;
    }
    if (!(await deps.tell(ferret, `${sendId}:${ferret}`, message))) all = false;
  }
  return all;
}

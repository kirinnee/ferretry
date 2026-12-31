/**
 * WHO GOES THROUGH AN OPEN DOOR (docs/bypass.md, "Doors that are open"). The table says that a door is open; this says whether it is for this
 * ferret and this call. Who is below whom comes from Ferrets' own lineage, never from a field of the call.
 */
import type { AgentControlReader } from '../../contract/bound.ts';
import { errorResponse, type PlainApiResponse, type RouteParameters } from '../../contract/http.ts';
import type { FerretId } from '../../contract/ids.ts';
import { ASK_LEAD_CODE, OWN_PROMPT } from './bypass.ts';
import type { Door } from './doors.ts';

/** A chain longer than this is no chain of leads. */
const DEEPEST = 50;

/** What a lead decides about its helper, so a helper does not decide it about itself. */
const ITS_LEADS: ReadonlySet<string> = new Set(['PATCH /v1/ferrets/:ferretId/pack']);

export type TurnedBack = (
  key: string,
  open: NonNullable<Door['open']>,
  ferret: FerretId,
  params: RouteParameters,
) => PlainApiResponse | undefined;

/** The answer for a ferret that does not go through by itself; `undefined` when it does. */
export function turnedBack(
  reader: () => Pick<AgentControlReader, 'callsignOf' | 'standingOf' | 'leadOf'> | undefined,
  binary: string,
): TurnedBack {
  const leadOf = (ferret: FerretId): FerretId | undefined => reader()?.leadOf?.(ferret);
  const below = (target: FerretId, ferret: FerretId): boolean => {
    let at: FerretId | undefined = target;
    for (let step = 0; step < DEEPEST && at !== undefined; step += 1) {
      at = leadOf(at);
      if (at === ferret) return true;
    }
    return false;
  };
  /** The no every person-only door gives: it carries the line that asks the owner. */
  const asks = (words: string): PlainApiResponse => errorResponse(403, words, 'owner_only');

  return (key, open, ferret, params) => {
    const target = params.get('ferretId') as FerretId | undefined;
    if (target !== undefined) {
      if (target === ferret && OWN_PROMPT.has(key)) return asks('A ferret does not answer its own question.');
      if (target !== ferret && !below(target, ferret))
        return asks('That ferret is not yours: you did not start it, nor did a helper of yours.');
      if (target !== ferret || !ITS_LEADS.has(key)) return undefined;
    }
    if (open !== 'lead') return undefined;
    const lead = leadOf(ferret);
    if (lead === undefined) return undefined;
    const standing = reader()?.standingOf?.(lead) ?? 'here';
    // Its lead is not there any more: nobody could do it for the helper, so the owner is asked.
    if (standing === 'ended' || standing === 'gone')
      return asks('This acts on other ferrets or on a whole project, so a lead does it, and yours has ended.');
    return errorResponse(
      403,
      `This acts on other ferrets or on a whole project, so it is for your lead: ${binary} send ${reader()?.callsignOf?.(lead) ?? lead} "<what to do, and why>"`,
      ASK_LEAD_CODE,
    );
  };
}

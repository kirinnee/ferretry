/**
 * WHOSE HELPER A ROW IS. A helper's record names its lead by id. Where the lead is in the list too, its title is read from there, whatever group
 * it stands in (pinned, waiting on the owner, another folder). A lead the list does not hold (stopped and left out of the window, or archived) is
 * read once by its id; until that read answers, or where it fails, the row still says that it is a helper.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { FerretSummarySchema, type ListedFerret, listedOf } from '../../../contract/index.ts';
import { type LiveFerretsClient, callFailure } from '../../lib/client.ts';
import { ferretTitles } from '../../lib/ferret-title.ts';
import { isStopped } from './list-model.ts';

/** The lead of a row whose title is not known (yet). */
const SOME_LEAD = 'another ferret';
/** The most leads outside the list that are read by their id; a row past them still says that it is a helper. */
export const MAX_LEAD_READS = 24;

/** The leads these rows name that are not among them, each once. */
export const leadsOutside = (ferrets: readonly ListedFerret[], showStopped: boolean): readonly string[] => {
  const inside = new Set<string>(ferrets.map(ferret => ferret.id));
  const named = ferrets.flatMap(ferret =>
    ferret.parent === undefined || inside.has(ferret.parent) || (isStopped(ferret) && !showStopped)
      ? []
      : [ferret.parent as string],
  );
  return [...new Set(named)].slice(0, MAX_LEAD_READS);
};

/** The title of the lead of any row, or `undefined` for a ferret that has none. */
export function useLeadTitles(
  client: LiveFerretsClient,
  ferrets: readonly ListedFerret[],
  showStopped: boolean,
): (ferret: ListedFerret) => string | undefined {
  const [readOf, setRead] = useState<{
    readonly client: LiveFerretsClient;
    readonly titles: ReadonlyMap<string, string>;
  }>();
  const read = readOf?.client === client ? readOf.titles : undefined;
  const asked = useRef<{ readonly client: LiveFerretsClient; readonly ids: Set<string> } | undefined>(undefined);
  const outside = leadsOutside(ferrets, showStopped).join('\n');
  useEffect(() => {
    if (asked.current?.client !== client) asked.current = { client, ids: new Set() };
    const { ids } = asked.current;
    for (const id of outside === '' ? [] : outside.split('\n')) {
      if (ids.has(id)) continue;
      ids.add(id);
      // Nobody pressed for it: it opens no unlock window.
      client.call<unknown>('GET /v1/ferrets/:ferretId', { params: { ferretId: id }, quiet: true }).then(
        answer => {
          const parsed = FerretSummarySchema.safeParse(answer);
          if (!parsed.success) return;
          const { title } = ferretTitles(listedOf(parsed.data));
          setRead(before => ({
            client,
            titles: new Map([...(before?.client === client ? before.titles : []), [id, title]]),
          }));
        },
        (reason: unknown) => {
          // A ferret that is gone for good is asked for once. Any other failure may be the line: it is asked for again when the leads outside the
          // list change, or the list is opened anew.
          if (callFailure(reason)?.status !== 404) ids.delete(id);
        },
      );
    }
  }, [client, outside]);
  const inside = useMemo(
    () => new Map<string, string>(ferrets.map(ferret => [ferret.id, ferretTitles(ferret).title] as const)),
    [ferrets],
  );
  return ferret =>
    ferret.parent === undefined ? undefined : (inside.get(ferret.parent) ?? read?.get(ferret.parent) ?? SOME_LEAD);
}

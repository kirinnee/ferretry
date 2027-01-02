/** What is with one ferret since the owner replied (`lib/with-ferret.ts`): for its own list, and for the words on an item's page. */
import { useSyncExternalStore } from 'react';
import type { AskRow } from '../../contract/index.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { withFerretQuery } from '../lib/ask-find.ts';
import { type GivenReply, withRows } from '../lib/with-ferret.ts';
import { useAskList } from './use-ask-list.ts';

const useGiven = (runtime: AgendaRuntime): readonly GivenReply[] => {
  const { given } = runtime.answers;
  const read = (): readonly GivenReply[] => given.of(runtime.connection.daemonId);
  return useSyncExternalStore(given.subscribe, read, read);
};

/** The rows of this ferret's list with those in them. `whole`: the list stands open, so the ones it has answered by words are read too. */
export function useFerretList(
  runtime: AgendaRuntime,
  ferret: string,
  open: { readonly rows: readonly AskRow[]; readonly readAt: number | undefined },
  whole: boolean,
): readonly AskRow[] {
  const { list } = useAskList(runtime, withFerretQuery(ferret), { names: false, enabled: whole });
  const mine = useGiven(runtime).filter(({ row }) => row.reply?.ferret === ferret);
  const known = new Set(open.rows.map(row => row.id));
  const read = whole && list.readAt !== undefined;
  const away = withRows(read ? list.rows : [], read ? list.readAt : open.readAt, mine);
  return [...open.rows, ...away.filter(row => !known.has(row.id))];
}

/** How this item stands with its ferret: as the machine says it, and until then as this device does. */
export const useReplyOn = (runtime: AgendaRuntime, subject: AskRow | undefined): AskRow['reply'] => {
  const mine = useGiven(runtime).find(({ row }) => row.id === subject?.id);
  // The machine has it and this page still holds the version the owner replied to: nothing newer is known here.
  const stands = mine !== undefined && (mine.landed === undefined || mine.row.version === subject?.version);
  return subject?.reply ?? (stands ? mine.row.reply : undefined);
};

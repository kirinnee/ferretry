/**
 * WHAT THE SYNCED LIST CANNOT SAY BY ITSELF, asked for only when a person asks:
 *
 * - THE OUTDATED MARK. Whether a running ferret carries instructions a launch now would word differently is worked out when the
 *   list is READ (`GET /v1/ferrets`); no synced object has it. So the marks are read once when the ⋯ menu opens, and the rows and
 *   the menu's count say so from then on. (Gap: until the menu is opened once, no row wears the mark.)
 * - THE OLDER STOPPED FERRETS. The window leaves the oldest stopped ferrets out when it is full (`more`). "Show all" reads the
 *   whole list once and adds the stopped ferrets the window lacks. They are a read, not followed: they do not change under you.
 */

import { useCallback, useMemo, useState } from 'react';
import type { ListedFerret } from '../../../contract/index.ts';
import type { LiveFerretsClient } from '../../lib/client.ts';
import type { FerretListRead } from './use-ferret-list.ts';
import { readFerretList } from './list-wire.ts';
import { listedOf } from '../../../contract/index.ts';

export interface ListExtras {
  readonly ferrets: readonly ListedFerret[];
  /** The ⋯ menu opened: read the outdated marks (a synced list only). */
  readonly readMarks: () => void;
  /** "Show all": read the stopped ferrets the window left out (a synced list only). */
  readonly loadOlder: () => void;
  /** The older stopped ferrets have been read. */
  readonly olderLoaded: boolean;
  /** The list is a window and its older stopped ferrets have not been read: the line that offers them is due. */
  readonly olderOffered: boolean;
}

type Outdated = NonNullable<ListedFerret['outdated']>;

export function useListExtras(client: LiveFerretsClient, read: FerretListRead): ListExtras {
  const synced = read.kind === 'ready' && read.via === 'sync';
  const [marks, setMarks] = useState<ReadonlyMap<string, Outdated>>(new Map());
  const [older, setOlder] = useState<readonly ListedFerret[] | undefined>(undefined);
  const readAll = useCallback(
    async (): Promise<readonly ListedFerret[]> => (await readFerretList(client)).map(listedOf),
    [client],
  );
  const readMarks = useCallback(() => {
    if (!synced) return;
    void readAll().then(
      all =>
        setMarks(
          new Map(
            all.flatMap(ferret => (ferret.outdated === undefined ? [] : [[ferret.id, ferret.outdated] as const])),
          ),
        ),
      () => undefined,
    );
  }, [synced, readAll]);
  const loadOlder = useCallback(() => {
    if (synced)
      void readAll().then(
        all => setOlder(all.filter(ferret => ferret.state === 'stopped')),
        () => undefined,
      );
  }, [synced, readAll]);
  const rows = read.kind === 'ready' ? read.ferrets : undefined;
  const ferrets = useMemo<readonly ListedFerret[]>(() => {
    if (rows === undefined) return [];
    const marked =
      marks.size === 0
        ? rows
        : rows.map(ferret => {
            const mark = marks.get(ferret.id);
            return mark === undefined ? ferret : { ...ferret, outdated: mark };
          });
    if (!synced || older === undefined) return marked;
    const have = new Set(marked.map(ferret => ferret.id));
    return [...marked, ...older.filter(ferret => !have.has(ferret.id))];
  }, [rows, marks, older, synced]);
  return {
    ferrets,
    readMarks,
    loadOlder,
    olderLoaded: older !== undefined,
    olderOffered: read.kind === 'ready' && read.via === 'sync' && read.more && older === undefined,
  };
}

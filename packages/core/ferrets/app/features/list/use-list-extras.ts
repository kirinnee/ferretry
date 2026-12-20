/**
 * WHAT THE SYNCED LIST CANNOT SAY BY ITSELF, asked for only when a person asks:
 *
 * - THE OUTDATED MARK. Whether a running ferret carries instructions a launch now would word differently is worked out when the
 *   list is READ (`GET /v1/ferrets`); no synced object has it. So the marks are read once when the ⋯ menu opens, and the rows and
 *   the menu's count say so from then on. (Gap: until the menu is opened once, no row wears the mark.)
 * - THE OLDER STOPPED FERRETS. The window leaves the oldest stopped ferrets out when it is full (`more`). "Show all" reads the
 *   whole list once and adds the stopped ferrets the window lacks. They are a read, not followed: they do not change under you,
 *   so they end the moment the window is whole again (nothing is left out to add), and they belong to one machine's client and
 *   one generation of the device's memory: another machine or a wipe takes them away.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
const NO_MARKS: ReadonlyMap<string, Outdated> = new Map();

export function useListExtras(client: LiveFerretsClient, read: FerretListRead): ListExtras {
  const synced = read.kind === 'ready' && read.via === 'sync';
  const [markOf, setMarks] = useState<{
    readonly client: LiveFerretsClient;
    readonly map: ReadonlyMap<string, Outdated>;
  }>();
  const [olderOf, setOlder] = useState<
    | { readonly client: LiveFerretsClient; readonly generation: number; readonly rows: readonly ListedFerret[] }
    | undefined
  >(undefined);
  const generation = read.kind === 'ready' ? read.generation : 0;
  const whole = read.kind === 'ready' && !read.more;
  const older =
    olderOf !== undefined && olderOf.client === client && olderOf.generation === generation && !whole
      ? olderOf.rows
      : undefined;
  // Rows that ended with their window are forgotten, so a window that fills again does not bring them back.
  useEffect(() => {
    if (olderOf !== undefined && older === undefined) setOlder(undefined);
  }, [olderOf, older]);
  // An answer to "Show all" is taken only under the window it was asked under: each time the window becomes whole (or flips back),
  // or the client or the generation changes, the count moves and what was asked before it is thrown away.
  const asking = useRef({ count: 0, whole, client, generation });
  useEffect(() => {
    asking.current = { count: asking.current.count + 1, whole, client, generation };
  }, [whole, client, generation]);
  const marks = markOf?.client === client ? markOf.map : NO_MARKS;
  const readAll = useCallback(
    async (): Promise<readonly ListedFerret[]> => (await readFerretList(client)).map(listedOf),
    [client],
  );
  const readMarks = useCallback(() => {
    if (!synced) return;
    void readAll().then(
      all =>
        setMarks({
          client,
          map: new Map(
            all.flatMap(ferret => (ferret.outdated === undefined ? [] : [[ferret.id, ferret.outdated] as const])),
          ),
        }),
      () => undefined,
    );
  }, [synced, readAll, client]);
  const loadOlder = useCallback(() => {
    if (!synced) return;
    const asked = asking.current.count;
    void readAll().then(
      all => {
        if (asking.current.count === asked)
          setOlder({ client, generation, rows: all.filter(ferret => ferret.state === 'stopped') });
      },
      () => undefined,
    );
  }, [synced, readAll, client, generation]);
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

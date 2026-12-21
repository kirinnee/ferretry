import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { entry } from '../daemon/tail-log/support.ts';
import { tailRig } from './support.ts';

/** What one walk back through a log found. */
export interface Walk {
  /** Every record id read, in the order of the log (oldest first). */
  readonly ids: readonly string[];
  readonly pages: number;
  /** How the walk ended: `start` is the log's first record. */
  readonly ended: string;
  /** The rows the store handed back for each page (the page query's own rows), and each page's time in ms when a clock was given. */
  readonly rowsRead: number;
  readonly pageMs: readonly number[];
}

/**
 * A host over a real log of `count` records (`r1`..), a mirror linked to it, and a walk from the newest row back to the first
 * through the port. `arriving` rows are appended to the log between pages (they land above the cursor).
 */
export async function scrolled(
  count: number,
  over: { readonly arriving?: number; readonly max?: number; readonly now?: () => number } = {},
) {
  const rig = tailRig();
  rig.host.start();
  for (let n = 1; n <= count; n += 1)
    await rig.writer.append(entry({ n, body: JSON.stringify({ text: `words ${n}` }) }));
  await rig.writer.flush();
  const conn = await rig.connect();
  const mirror = createTailMirror({ newId: () => `m${Math.random()}` as never, clock: rig.time });
  await mirror.link(conn.peer);
  let rowsRead = 0;
  const page = rig.db.page;
  rig.db.page = (async (sql: string, params?: readonly unknown[]) => {
    const answer = await page(sql, params);
    if (answer.ok) rowsRead += answer.value.length;
    return answer;
  }) as typeof page;
  let arrived = 0;
  const walk = async (ferret = 'oak'): Promise<Walk> => {
    const seen: string[] = [];
    const pageMs: number[] = [];
    let before: { epoch: number; seq: number } | undefined;
    let ended = 'running';
    let pages = 0;
    for (; pages < count + 10 && ended === 'running'; ) {
      if (arrived < (over.arriving ?? 0)) {
        arrived += 1;
        await rig.writer.append(entry({ n: count + arrived, body: JSON.stringify({ text: 'late' }) }));
        await rig.writer.flush();
      }
      const started = over.now?.() ?? 0;
      const answer = await mirror.page(ferret, before, over.max ?? 50);
      pageMs.push((over.now?.() ?? 0) - started);
      pages += 1;
      if (!answer.ok) {
        ended = `refused:${answer.why}`;
        break;
      }
      const first = answer.value.records[0];
      if (first !== undefined) {
        seen.unshift(...answer.value.records.map(record => record.recordId));
        before = first.version;
      }
      if (answer.value.below !== 'more') ended = answer.value.below;
    }
    return { ids: seen, pages, ended, rowsRead, pageMs };
  };
  return { rig, mirror, conn, walk, arrived: () => arrived };
}

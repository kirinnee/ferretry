/** The meter worker's loop: one message at a time, in order, all reading and writing on its own thread; nothing throws to the thread. */
import { Meter, type MeterReads } from '../../lib/call-meter/meter.ts';
import type { RowsStore } from '../../lib/call-meter/rows-store.ts';
import type { FromMeter, ToMeter } from './wire.ts';

const FLUSH_EVERY_MS = 10_000;
const TRIM_EVERY_MS = 60_000;
const QUEUE_MAX = 5_000;

export function serveMeter(reads: MeterReads, store: RowsStore, post: (message: FromMeter) => void) {
  const meter = new Meter(reads);
  const removing = new Set<string>();
  let queued = 0;
  let chain: Promise<void> = Promise.resolve();
  let flushedAt = 0;
  let trimmedAt = 0;
  let trimming = false;
  const attempt = <T>(fn: () => T): T | undefined => {
    try {
      return fn();
    } catch {
      return undefined; // a store that fails loses rows, never a call's answer
    }
  };
  const maintain = (): void => {
    const now = reads.clock();
    if (now - flushedAt >= FLUSH_EVERY_MS) {
      flushedAt = now;
      const rows = meter.drain(); // a failed write is tried once more, then dropped and counted
      if (rows.length > 0 && !(attempt(() => store.write(rows)) ?? attempt(() => store.write(rows))))
        post({ t: 'dropped', n: rows.length });
    }
    // One step of five thousand rows per turn: a removed ferret's rows first, then the age and count trim.
    const gone = removing.values().next().value;
    if (gone !== undefined) {
      if (attempt(() => store.removeFerret(gone)) !== true) removing.delete(gone);
    } else if (trimming || now - trimmedAt >= TRIM_EVERY_MS) {
      trimmedAt = now;
      trimming = attempt(() => store.trim(now)) === true;
    }
    const dropped = meter.takeDropped();
    if (dropped > 0) post({ t: 'dropped', n: dropped });
  };
  const run = async (m: ToMeter): Promise<void> => {
    switch (m.t) {
      case 'root':
        return meter.setRoot(
          m.ferret,
          m.pid === undefined || m.start === undefined ? undefined : { pid: m.pid, start: m.start },
        );
      case 'start':
        return await meter.start(m.ferret, m.id, m.file, m.offset, m.at, m.bg);
      case 'end':
        return await meter.end(m.ferret, m.id, m.at, m.bg);
      case 'tick':
        await meter.tick(m.shed);
        maintain();
        return post({ t: 'ticked' });
      case 'ended':
        meter.forget(m.ferret);
        if (m.gone) removing.add(m.ferret);
        return;
      case 'known': {
        const known = new Set(m.ferrets);
        for (const ferret of attempt(() => store.ferrets()) ?? []) if (!known.has(ferret)) removing.add(ferret);
        return;
      }
      case 'rows':
        return post({ t: 'rows', req: m.req, rows: attempt(() => store.rows(m.ferret, m.file)) ?? [] });
    }
  };
  return (m: ToMeter): void => {
    if (queued >= QUEUE_MAX) return;
    queued++;
    chain = chain
      .then(async () => await run(m))
      .catch(() =>
        m.t === 'rows' ? post({ t: 'rows', req: m.req, rows: [] }) : m.t === 'tick' ? post({ t: 'ticked' }) : undefined,
      )
      .finally(() => void queued--);
  };
}

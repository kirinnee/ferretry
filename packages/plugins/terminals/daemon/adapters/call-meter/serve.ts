/**
 * The meter worker's loop: it answers each message from the main thread, one at a time and in order, and does all the
 * reading and writing on its own thread. A message it cannot take (the queue is full) is counted, never waited on, and
 * nothing here ever throws to the thread: a failure leaves a call or a row unmeasured.
 */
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

  const maintain = (now: number): void => {
    if (now - flushedAt >= FLUSH_EVERY_MS) {
      flushedAt = now;
      attempt(() => store.write(meter.drain()));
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
        return await meter.start(m.ferret, m.id, m.file, m.offset, m.at, m.now);
      case 'end':
        return await meter.end(m.ferret, m.id, m.at, m.now);
      case 'tick':
        await meter.tick(m.now, m.shed);
        return maintain(m.now);
      case 'ended':
        return meter.forget(m.ferret);
      case 'gone':
        meter.forget(m.ferret, false);
        removing.add(m.ferret);
        return;
      case 'rows':
        return post({ t: 'rows', req: m.req, rows: attempt(() => store.rows(m.ferret, m.file)) ?? [] });
    }
  };

  return (m: ToMeter): void => {
    if (queued >= QUEUE_MAX) return;
    queued++;
    chain = chain
      .then(async () => await run(m))
      .catch(() => (m.t === 'rows' ? post({ t: 'rows', req: m.req, rows: [] }) : undefined))
      .finally(() => void queued--);
  };
}

/** The call meter's thread: it reads /proc and keeps the rows, off the daemon's main thread. Its file stem is how a compiled binary finds it (`workers: ['call-meter']`). */
import { isProbeStart, workerState } from '@ferretry/kernel/worker';
import { CallMeterStore } from '../../contract/call-meter.ts';
import { procReads } from '../adapters/call-meter/proc-reads.ts';
import { serveMeter } from '../adapters/call-meter/serve.ts';
import type { FromMeter, ToMeter } from '../adapters/call-meter/wire.ts';
import { RowsStore } from '../lib/call-meter/rows-store.ts';

declare const self: {
  onmessage: ((event: MessageEvent<ToMeter | { probe: true }>) => void) | null;
  postMessage(message: FromMeter | { probe: true }): void;
};

if (isProbeStart()) {
  // `fyd --check` only proves the program loads in this build: it opens, reads and holds nothing.
  self.onmessage = event => {
    if ((event.data as { probe?: unknown }).probe === true) self.postMessage({ probe: true });
  };
} else {
  const look = procReads();
  const handle = serveMeter(
    { look, cost: () => performance.now() },
    new RowsStore(workerState().sqlite(CallMeterStore)),
    message => self.postMessage(message),
  );
  self.onmessage = event => handle(event.data as ToMeter);
}

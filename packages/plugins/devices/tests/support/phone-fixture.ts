import type { Log } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  ChannelReader,
  type DaemonMessage,
  DaemonMessageSchema,
  type LinkedWorker,
  type Picture,
  type RemotesApi,
  type WorkerMessage,
  encodeMessage,
  encodePicture,
} from '@ferretry/plugin-remotes/contract';
import { PhoneService } from '../../daemon/lib/phones.ts';
import { must } from './must.ts';

/** A log that remembers what was warned, so a test can say what the daemon told the operator. */
export function recordingLog(): Log & { readonly warned: string[] } {
  const warned: string[] = [];
  const log: Log & { readonly warned: string[] } = {
    warned,
    debug() {},
    info() {},
    warn: message => {
      warned.push(message);
    },
    error() {},
    child: () => log,
  };
  return log;
}

export const phone = (id: string, kind: 'android' | 'ios' = 'android') =>
  ({ id, kind, name: id, width: 100, height: 200 }) as const;

/** A worker whose bytes are in memory: what the daemon writes is read back as messages, and answers are pushed in. */
export function fakeWorker(id = 'w1', capabilities: LinkedWorker['capabilities'] = ['android']) {
  const data = new Set<(chunk: Uint8Array) => void>();
  const closed = new Set<() => void>();
  const writable = new Set<() => void>();
  const reader = new ChannelReader<DaemonMessage>(DaemonMessageSchema);
  const heard: DaemonMessage[] = [];
  let ended: string | undefined;
  /** How many bytes one `write` takes: all of them, or (set low) a link that takes a slice at a time. */
  let room = Number.POSITIVE_INFINITY;
  const bytes = {
    write(chunk: Uint8Array) {
      const taken = Math.min(room, chunk.length);
      const step = reader.feed(chunk.subarray(0, taken));
      if (step.ok) for (const f of step.frames) if (f.kind === 'message') heard.push(f.message);
      return taken;
    },
    onData: (l: (c: Uint8Array) => void) => {
      data.add(l);
      return () => data.delete(l);
    },
    onWritable: (l: () => void) => {
      writable.add(l);
      return () => writable.delete(l);
    },
    onClose: (l: () => void) => {
      closed.add(l);
      return () => closed.delete(l);
    },
    close: () => undefined,
  };
  const worker: LinkedWorker = {
    id,
    name: 'vm',
    capabilities,
    linkedAt: 'now',
    lane: () => bytes,
    endBadChannel: () => {
      ended = 'bad';
      for (const l of [...closed]) l();
    },
  };
  const say = (message: WorkerMessage) => {
    for (const l of [...data]) l(must(encodeMessage(message)));
  };
  const sayPicture = (picture: Picture) => {
    for (const l of [...data]) l(must(encodePicture(picture)));
  };
  const sayRaw = (run: Uint8Array) => {
    for (const l of [...data]) l(run);
  };
  /** Answers every ask with ok. */
  const autoYes = () => {
    const drain = () => {
      for (const m of heard.splice(0)) if ('req' in m) say({ t: 'result', req: m.req, ok: true });
    };
    return drain;
  };
  return {
    worker,
    say,
    sayPicture,
    sayRaw,
    heard,
    drop: () => {
      for (const l of [...closed]) l();
    },
    autoYes,
    ended: () => ended,
    takeSlices: (bytesPerWrite: number) => {
      room = bytesPerWrite;
    },
    becomeWritable: () => {
      for (const l of [...writable]) l();
    },
  };
}

export type FakeWorker = ReturnType<typeof fakeWorker>;

/** A phone service over in-memory workers, started, on a driven clock. */
export function phoneService(log: Log = recordingLog()) {
  const clock = fixedClock();
  const fakes = new Map<string, FakeWorker>();
  const listeners = new Set<(w: LinkedWorker) => void>();
  const remotes: Pick<RemotesApi, 'linked' | 'onLinked' | 'offers'> = {
    linked: () => [...fakes.values()].map(f => f.worker),
    onLinked: l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    offers: id => fakes.get(id)?.worker.capabilities,
  };
  let told = 0;
  const service = new PhoneService(remotes, clock, log, () => (told += 1));
  const stop = service.start();
  const link = (id: string, phones: number) => {
    const fake = fakeWorker(id);
    fakes.set(id, fake);
    for (const l of listeners) l(fake.worker);
    fake.say({ t: 'phones', phones: Array.from({ length: phones }, (_, i) => phone(`p${i}`)) });
    return fake;
  };
  /** Opens a phone: the fake worker says yes once it has heard the open. */
  const open = async (fake: FakeWorker, id: string, worker = fake.worker.id) => {
    const opening = service.open(worker, id);
    fake.autoYes()();
    return await opening;
  };
  return { service, link, open, clock, stop, listeners, told: () => told };
}

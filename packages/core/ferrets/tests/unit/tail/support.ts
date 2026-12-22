import type { BusFrame, BusPeer, BusRequestId } from '@ferretry/kernel/contract/bus';
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import {
  BusEngine,
  HELLO,
  MemoryTransport,
  OWNER,
  PRINCIPAL,
  type SizedTransport,
  fixedClock,
  settle,
  welcome,
} from '@ferretry/kernel/testing';
import { err, instantFromEpochMs, ok } from '@ferretry/std';
import type {
  DeliverEventWire,
  ProofEventWire,
  RegisterOp,
  SettledEventWire,
  Translator,
  TranslatorOutput,
  UnifiedRecord,
} from '../../../contract/index.ts';
import { createTailLogReader, type TailLogReader } from '../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../daemon/lib/tail-log/writer.ts';
import type { TailsApi, RegistersWire } from '../../../tail/lib/api.ts';
import { createTailHost, type TailHost } from '../../../tail/lib/host.ts';
import type { TranscriptFiles } from '../../../tail/lib/taps.ts';
import { literalMasker } from '../daemon/tail/masking.ts';
import { sqliteDouble } from '../daemon/tail-log/support.ts';

export { settle };

/** A translator for a transcript of lines like `{"id":"a","text":"hi"}`: whole lines only, one record each. */
export const lineTranslator: Translator<never> = {
  harness: 'fake',
  translate: ({ input }): TranslatorOutput => {
    if (input.source !== 'transcript')
      return { records: [], registers: [], proofs: [], gaps: [], cursor: 'none', consumed: 0 };
    const text = new TextDecoder().decode(input.bytes);
    const whole = text.slice(0, text.lastIndexOf('\n') + 1);
    const parsed = whole
      .split('\n')
      .filter(line => line !== '')
      .map(
        line =>
          JSON.parse(line) as {
            id: string;
            text?: string;
            kind?: UnifiedRecord['kind'];
            turn?: 'working' | 'idle';
            proves?: string;
          },
      );
    const records: UnifiedRecord[] = parsed.map(item => ({
      recordId: item.id,
      kind: item.kind ?? 'assistant-text',
      text: item.text,
    }));
    // A line that names a turn state sets the turn register: the only register the fake needs.
    const registers: RegisterOp[] = parsed.flatMap(item =>
      item.turn === undefined
        ? []
        : [{ register: 'turn' as const, value: { state: item.turn, since: instantFromEpochMs(1_000) } }],
    );
    const consumed = new TextEncoder().encode(whole).length;
    // A line that names a key proves the send that carried it.
    const proofs = parsed.flatMap(item =>
      item.proves === undefined ? [] : [{ key: item.proves, recordId: item.id, via: 'transcript' as const }],
    );
    return { records, registers, proofs, gaps: [], cursor: String(input.from + consumed), consumed };
  },
};

export const line = (id: string, text = `text of ${id}`, turn?: 'working' | 'idle', proves?: string): string =>
  `${JSON.stringify({ id, text, ...(turn === undefined ? {} : { turn }), ...(proves === undefined ? {} : { proves }) })}\n`;

/**
 * How far each file has been handed to a reader. A tap re-reads the last line it already has before it trusts a saved offset, so a
 * read that starts before this point carries that lead-in ahead of its new bytes: a fake that hands out one new line a read adds it.
 */
export function handedOut() {
  const ends = new Map<string, number>();
  return {
    lead: (file: string, from: number): number => Math.max(0, (ends.get(file) ?? 0) - from),
    note: (file: string, from: number, bytes: number): void =>
      void ends.set(file, Math.max(ends.get(file) ?? 0, from + bytes)),
  };
}

export interface MemoryFiles extends TranscriptFiles {
  readonly watched: Map<string, Set<() => void>>;
  append(file: string, text: string): void;
  replace(file: string, text: string): void;
  /** The same file, written over: its contents change and it is still the same object. */
  truncate(file: string, text: string): void;
  /** The file at this path becomes the object with this number again (a switch A -> B -> A at one path): same birth, so the same source. */
  restore(file: string, text: string, object: number): void;
  remove(file: string): void;
  readonly reads: { file: string; from: number; max: number }[];
  /** The next read answers this instead of the file. */
  unreadable: boolean;
}

/** `sourced`: every read also names the file's 16-hex source (what the real reader proves from a birth time); a file with no birth time has none. */
export function memoryFiles(options: { readonly sourced?: boolean } = {}): MemoryFiles {
  const content = new Map<string, Uint8Array>();
  /** Which object a path names: a file that is replaced or created anew is another object (another inode). */
  const objects = new Map<string, number>();
  let nextObject = 1;
  const born = (file: string): void => void objects.set(file, nextObject++);
  const watched = new Map<string, Set<() => void>>();
  const reads: MemoryFiles['reads'] = [];
  const wake = (file: string): void => {
    for (const waker of [...(watched.get(file) ?? [])]) waker();
  };
  const files: MemoryFiles = {
    watched,
    reads,
    unreadable: false,
    append: (file, text) => {
      if (!content.has(file)) born(file);
      const held = content.get(file) ?? new Uint8Array();
      const add = new TextEncoder().encode(text);
      const next = new Uint8Array(held.length + add.length);
      next.set(held);
      next.set(add, held.length);
      content.set(file, next);
      wake(file);
    },
    replace: (file, text) => {
      born(file);
      content.set(file, new TextEncoder().encode(text));
      wake(file);
    },
    truncate: (file, text) => {
      content.set(file, new TextEncoder().encode(text));
      wake(file);
    },
    restore: (file, text, object) => {
      objects.set(file, object);
      content.set(file, new TextEncoder().encode(text));
      wake(file);
    },
    remove: file => {
      content.delete(file);
      objects.delete(file);
    },
    read: async (file, from, max) => {
      reads.push({ file, from, max });
      if (files.unreadable) return err('unreadable');
      const held = content.get(file);
      if (held === undefined) return err('missing');
      const object = objects.get(file) ?? 0;
      return ok({
        bytes: held.slice(from, from + max),
        size: held.length,
        identity: String(object),
        ...(options.sourced === true ? { sourceId: object.toString(16).padStart(16, 'a') } : {}),
      });
    },
    watch: (file, waker) => {
      const set = watched.get(file) ?? new Set();
      set.add(waker);
      watched.set(file, set);
      return () => void set.delete(waker);
    },
  };
  return files;
}

export interface Connection {
  readonly peer: BusPeer<TailsApi>;
  readonly daemon: BusEngine;
  readonly process: BusEngine;
  readonly daemonT: MemoryTransport<BusFrame>;
  readonly processT: MemoryTransport<BusFrame>;
}

let ids = 0;
export const nextId = (): BusRequestId => `t${++ids}` as BusRequestId;

/** The Tail host rig: a real log over sqlite, a real host, memory transcript files, and as many connections as a test makes. */
export function tailRig(
  overrides: Partial<Parameters<typeof createTailHost>[0]> = {},
  wrapReader: (reader: TailLogReader) => TailLogReader = reader => reader,
  filesOptions: { readonly sourced?: boolean } = {},
) {
  const time = fixedClock();
  const db = sqliteDouble();
  // One record per transaction: a test does not wait on the batching timer.
  const writer = createTailLogWriter({ db, clock: time, limits: { events: 1, bytes: 1 << 30, delayMs: 100 } });
  const reader = wrapReader(createTailLogReader(db));
  const files = memoryFiles(filesOptions);
  const registers: RegistersWire[] = [];
  let emit: ((event: RegistersWire) => void) | undefined;
  const settled: SettledEventWire[] = [];
  const proofs: ProofEventWire[] = [];
  const deliveries: DeliverEventWire[] = [];
  let emitSend: {
    deliver?: (event: DeliverEventWire) => void;
    settled?: (event: SettledEventWire) => void;
    proof?: (event: ProofEventWire) => void;
  } = {};
  /** Whether the newest host is running: `crash` cuts its files, so a host that was killed reads nothing more. */
  let alive = { on: true, cancel: () => undefined as void };
  const build = (boot: string): TailHost => {
    const timers = new Set<Cancel>();
    const mine = {
      on: true,
      cancel: (): void => {
        for (const cancel of timers) cancel();
        timers.clear();
      },
    };
    alive = mine;
    const timed = (schedule: (run: () => void) => Cancel, job: () => void, repeat = false): Cancel => {
      if (!mine.on) return () => undefined;
      let cancel: Cancel = () => undefined;
      cancel = schedule(() => {
        if (!repeat) timers.delete(cancel);
        if (mine.on) job();
      });
      timers.add(cancel);
      return () => {
        timers.delete(cancel);
        cancel();
      };
    };
    const hostClock: Clock = {
      ...time,
      after: (delay, job) => timed(run => time.after(delay, run), job),
      every: (delay, job) => timed(run => time.every(delay, run), job, true),
    };
    const hostWriter = createTailLogWriter({
      db: {
        read: db.read,
        mutate: mutation =>
          mine.on
            ? db.mutate(mutation)
            : Promise.resolve(err({ kind: 'failed', message: 'the synthetic host is dead' })),
      },
      clock: hostClock,
      limits: { events: 1, bytes: 1 << 30, delayMs: 100 },
    });
    return createTailHost({
      boot,
      clock: hostClock,
      writer: hostWriter,
      reader,
      files: { ...files, read: (...args) => (mine.on ? files.read(...args) : Promise.resolve(err('unreadable'))) },
      translators: harness => (harness === 'fake' ? lineTranslator : undefined),
      masker: literalMasker(),
      emit: event => {
        registers.push(event);
        emit?.(event);
      },
      send: {
        deliver: event => {
          deliveries.push(event);
          emitSend.deliver?.(event);
          return true;
        },
        settled: event => {
          settled.push(event);
          emitSend.settled?.(event);
        },
        proof: event => {
          proofs.push(event);
          emitSend.proof?.(event);
        },
      },
      ...overrides,
    });
  };
  const current = { host: build('boot-1') };
  const connect = async (host: TailHost = current.host): Promise<Connection> => {
    const daemonT = new MemoryTransport<BusFrame>();
    const processT = new MemoryTransport<BusFrame>();
    daemonT.peer = processT as MemoryTransport<unknown>;
    processT.peer = daemonT as MemoryTransport<unknown>;
    const daemon = new BusEngine({
      side: 'host',
      transport: daemonT as SizedTransport<never>,
      clock: time,
      admit: () => ({ ok: true, welcome: welcome() }),
    });
    const process = new BusEngine({
      side: 'process',
      transport: processT as SizedTransport<never>,
      clock: time,
      hello: HELLO,
      methods: host.methods,
      handlers: host.handlers,
      sources: host.sources,
    });
    emit = event => process.emitter<TailsApi>().emit('tails.registers', event);
    emitSend = {
      deliver: event => process.emitter<TailsApi>().emit('tails.deliver', event),
      settled: event => process.emitter<TailsApi>().emit('tails.settled', event),
      proof: event => process.emitter<TailsApi>().emit('tails.proof', event),
    };
    daemon.start();
    process.start();
    await settle();
    return {
      peer: daemon.peer<TailsApi>({ caller: OWNER, principal: PRINCIPAL }),
      daemon,
      process,
      daemonT,
      processT,
    };
  };
  return {
    time,
    db,
    writer,
    reader,
    files,
    registers,
    settled,
    proofs,
    deliveries,
    connect,
    build,
    get host(): TailHost {
      return current.host;
    },
    /** A new Tail host over the same log and files, as after a crash: the old process is gone (its taps no longer read). */
    restart: async (boot: string): Promise<TailHost> => {
      await current.host.stop();
      alive.on = false;
      alive.cancel();
      current.host = build(boot);
      return current.host;
    },
    /** A host killed outright (kill -9): nothing is stopped or flushed, what it had not saved is gone, and a new one starts. */
    crash: (boot: string): TailHost => {
      alive.on = false;
      alive.cancel();
      current.host = build(boot);
      return current.host;
    },
  };
}

/** The line translator, with each row's own place in its file (`source.offset`/`length`, as the real translators give it). */
export const placingTranslator: Translator<never> = {
  harness: 'fake',
  translate: args => {
    const out = lineTranslator.translate(args);
    if (args.input.source !== 'transcript') return out;
    let offset = args.input.from;
    const records: UnifiedRecord[] = out.records.map(record => {
      const length = new TextEncoder().encode(line(record.recordId, record.text)).length;
      const placed = { ...record, source: { via: 'transcript' as const, offset, length: length - 1 } };
      offset += length;
      return placed;
    });
    return { ...out, records };
  },
};

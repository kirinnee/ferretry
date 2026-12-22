import { turnsOver } from './turns.ts';
import { fixedClock } from '@ferretry/kernel/testing';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import type { TailEvent, TailFeed, TailRecord, TailSubscribeOptions } from '@ferretry/core-ferrets/contract';
import { decodeDownlinkUnit, encodeHushFrame, type StreamSnapshot } from '../../../contract/index.ts';
import { VoiceStream, type StreamParts } from '../../../daemon/lib/stream/session.ts';
import { fakeCodecs, uplink } from './stream-codec.ts';
import { nextTurn } from '../turns.ts';

/** A chat stream following a fake `TailFeed` (V-3): shared by the unit and perf tests of the machine speaking from the tail. */
export const settle = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) await nextTurn();
};

/** 0.1 s of sound per character, at level 0.5. */
const sound = (text: string): Float32Array => new Float32Array(text.length * 1_600).fill(0.5);

let seq = 0;
export const record = (kind: TailRecord['kind'], recordId: string, text?: string): TailEvent => {
  seq += 1;
  return {
    type: 'record',
    record: { recordId, version: { epoch: 1, seq }, kind, ...(text === undefined ? {} : { text }) },
  };
};
export const user = (id = 'u1'): TailEvent => record('user', id, 'check the build');
export const said = (text: string, id = 'a1'): TailEvent => record('assistant-text', id, text);
export const call = (id = 't1'): TailEvent => record('tool-call', id, 'ls');
export const turn = (text: 'start' | 'end', id = 'x1'): TailEvent => record('turn', id, text);

/** A feed the test drives by hand: what was subscribed, and the events each live subscription still has to read. */
export function fakeFeed(options: { failWith?: Error } = {}) {
  const subscribed: { ferretId: string; from: unknown; options: TailSubscribeOptions | undefined }[] = [];
  const live = new Set<{ queue: TailEvent[]; wake: (() => void) | undefined }>();
  const feed: TailFeed = {
    subscribe(ferretId, from, opts) {
      subscribed.push({ ferretId, from, options: opts });
      if (options.failWith !== undefined) throw options.failWith;
      return {
        async *[Symbol.asyncIterator]() {
          const mine: { queue: TailEvent[]; wake: (() => void) | undefined } = { queue: [], wake: undefined };
          live.add(mine);
          opts?.signal?.addEventListener('abort', () => mine.wake?.());
          try {
            while (opts?.signal?.aborted !== true) {
              const next = mine.queue.shift();
              if (next !== undefined) yield next;
              else await new Promise<void>(resolve => (mine.wake = resolve));
            }
          } finally {
            live.delete(mine);
          }
        },
      };
    },
  };
  return {
    feed,
    subscribed,
    push(...events: TailEvent[]): void {
      for (const sub of live) {
        sub.queue.push(...events);
        sub.wake?.();
      }
    },
    get open(): number {
      return live.size;
    },
  };
}

interface RigOptions {
  feed?: ReturnType<typeof fakeFeed>;
  start?: object;
  noTail?: boolean;
  gate?: Promise<void>;
  logged?: { message: string; fields?: unknown }[];
}

export const CHAT = {
  t: 'start',
  v: 2,
  codec: 'opus',
  class: 'clean',
  purpose: 'chat',
  ferretId: 'desk',
  reply: 'machine',
};

export async function rig(options: RigOptions = {}) {
  const clock = fixedClock();
  const frames: Uint8Array[] = [];
  const closes: { code: number; reason: string }[] = [];
  const spoken: string[] = [];
  const feed = options.feed ?? fakeFeed();
  const downstream: SocketDownstream = {
    send(frame) {
      frames.push(frame as Uint8Array);
      return (frame as Uint8Array).byteLength;
    },
    close(code, reason) {
      closes.push({ code, reason });
    },
    bufferedBytes: () => 0,
  };
  let counter = 0;
  let released = 0;
  const stream = new VoiceStream({
    codecs: fakeCodecs(),
    engine: {
      detectSpeech: async () => [],
      openTurn: turnsOver(async () => ({ text: '', decodeMs: 0, realTimeFactor: 0 })),
    },
    reply: {
      view: async () => ({ state: 'ready' }) as Awaited<ReturnType<NonNullable<StreamParts['reply']>['view']>>,
      warm: async () => undefined,
      speak: async text => {
        spoken.push(text);
        await options.gate;
        return { samples: sound(text), speakMs: 100 };
      },
    },
    ...(options.noTail === true ? {} : { tail: feed.feed }),
    clock,
    downstream,
    streamId: 's1',
    nonce: () => `${(counter++).toString(16).padStart(16, '0')}`,
    send: async () => ({ ok: true }),
    mayChat: () => true,
    resolveFerret: async reference => `id-of-${reference}`,
    recordSent: () => undefined,
    claimFerret: () => () => {
      released += 1;
    },
    onEnd: () => undefined,
    log: { info: (message, fields) => void options.logged?.push({ message, fields }) },
  });
  await stream.open();
  stream.fromClient(JSON.stringify(options.start ?? CHAT));
  let echo: string | undefined;
  const units = (): { snapshot: StreamSnapshot; samples: number }[] =>
    frames.map(frame => {
      const { snapshot } = decodeDownlinkUnit('clean', frame);
      return { snapshot, samples: (snapshot.audio?.samples ?? 0) + (snapshot.audio?.next?.samples ?? 0) };
    });
  const r = {
    clock,
    closes,
    spoken,
    feed,
    stream,
    units,
    /** The phone: the person talked over the reply, `cut` says where their ears were. */
    hush: (cut: { id: number; samples: number }) => stream.fromClient(encodeHushFrame(cut)),
    get released() {
      return released;
    },
    /** The phone: one silent unit per 40 ms for `ms`, echoing the newest nonce. */
    async run(ms: number) {
      for (let at = 0; at < ms; at += 40) {
        await clock.advance(40);
        const latest = units().at(-1);
        if (latest !== undefined) echo = latest.snapshot.nonce;
        stream.fromClient(uplink('clean', { echo }));
        if (at % 200 === 160) await settle();
      }
      await settle();
    },
    /** Lines (ids) that have started to go down. */
    audibleIds: () => [
      ...new Set(
        units().flatMap(unit => [
          ...(unit.snapshot.audio === undefined ? [] : [unit.snapshot.audio.id]),
          ...(unit.snapshot.audio?.next === undefined ? [] : [unit.snapshot.audio.next.id]),
        ]),
      ),
    ],
  };
  await r.run(600);
  return r;
}

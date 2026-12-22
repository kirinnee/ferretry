import {
  type ByteLink,
  ChannelReader,
  type DaemonMessage,
  DaemonMessageSchema,
  MAX_PHONES_PER_WORKER,
  type Phone,
  PhoneSchema,
  type PhoneKey,
  type RemoteCapability,
  type WorkerMessage,
  canReadTree,
  canType,
  encodeMessage,
  encodePicture,
  keyAbility,
  touchAbility,
} from '../../contract/index.ts';
import type { Listed, PhoneBackend, Result } from './backend.ts';
import { clean, treeRows } from './clean.ts';
import type { Flights } from './flights.ts';
import { FingerTracker, type Gesture } from './gesture.ts';
import { checked } from './outgoing.ts';
import { toJpeg } from './picture.ts';
import { LaneWriter } from './writer.ts';

/**
 * THE PHONES LANE, ON THE WORKER: it lists the phones this machine's drivers can show, and for a phone this LINK opened, takes its
 * pictures and does what the daemon sends. The worker keeps its own rules and does not trust the daemon:
 *
 *   - it captures, types, taps or reads the tree only for a phone it listed AND this link opened; a phone never opened cannot be touched;
 *   - when the link or the lane ends it stops every capture, drops every waiting act, forgets every open phone, and KILLS every tool
 *     call still running for them: nothing survives into the next link, and nothing half-done lands on a phone after a close;
 *   - everything is bounded: one capture at a time per phone, a picture only after the last one left the lane, an unchanged screen is
 *     not sent again, input runs in order one act at a time in a queue of {@link MAX_QUEUE} (past it the NEWEST act is dropped and one
 *     line says so; no text and no position is ever logged); and the tool calls in flight are counted OUTSIDE an open phone
 *     (`Flights`, owned by the worker, so a close or a redial cannot reset them) and a phone is not opened again while its last
 *     calls are still ending;
 *   - what a phone writes (its name, labels, size) is cleaned and checked against the channel's own table before it is sent, and every
 *     message goes through that table again on the way out, so a phone can never end the link;
 *   - a phone that fails is `ended` for that phone only; a fault of the lane itself ends the link (the caller's `onClose`);
 *   - a timer or an answer that comes back late acts on the open phone it was made for (the state object), never on whatever
 *     holds that phone's id by then.
 */

export const MAX_QUEUE = 8;
const MAX_OPEN = 8;
const OPEN_ANSWER_MS = 8_000;
const LIST_EVERY_MS = 10_000;
const CAPTURE_GAP_MS = 250;
/** Screenshots that fail this many times in a row end the phone. */
const CAPTURE_FAILURES = 3;
const TEXT_COALESCE_MAX = 200;
const BUSY = 'This phone is still finishing what it was last asked. Try again in a moment.';

export interface ServePhonesConfig {
  readonly backends: readonly PhoneBackend[];
  /** What the hello offered: a phone of any other kind is never listed. */
  readonly offers: readonly RemoteCapability[];
  /** The tool calls in flight, owned by the worker (not by this link). */
  readonly flights: Flights;
  /** Runs `run` after `delayMs`; the returned function cancels it. */
  readonly timer: (delayMs: number, run: () => void) => () => void;
  readonly now: () => number;
  readonly say: (line: string) => void;
  readonly listEveryMs?: number;
  readonly captureGapMs?: number;
}

type Act =
  | { readonly kind: 'gesture'; readonly gesture: Gesture }
  | { readonly kind: 'text'; text: string }
  | { readonly kind: 'key'; readonly key: PhoneKey };

interface OpenPhone {
  alive: boolean;
  readonly id: string;
  readonly backend: PhoneBackend;
  /** Aborted when this phone stops: the tool calls made for it are killed. */
  readonly abort: AbortController;
  /** Which phone this id named when it was opened (`adb`'s transport id): another one with the same id is not this one. */
  readonly generation: string | undefined;
  readonly finger: FingerTracker;
  readonly queue: Act[];
  running: boolean;
  dropping: boolean;
  treeBusy: boolean;
  lastHash: string | undefined;
  serial: number;
  cancelGap: (() => void) | undefined;
  wake: (() => void) | undefined;
}

interface Entry {
  readonly phone: Phone;
  readonly backend: PhoneBackend;
  readonly generation: string | undefined;
}

const nextSerial = (state: OpenPhone): number => {
  state.serial = (state.serial + 1) % 0xffff_ffff;
  return state.serial;
};
const hashOf = (bytes: Uint8Array): string => String(Bun.hash(bytes));

export function servePhones(config: ServePhonesConfig, lane: ByteLink): () => void {
  const reader = new ChannelReader<DaemonMessage>(DaemonMessageSchema);
  let over = false;
  /** Aborted when the lane ends: every call made for a listing is killed with it. */
  const laneAbort = new AbortController();
  const cancels: (() => void)[] = [];
  const writer = new LaneWriter(lane, sentence => {
    config.say(`The phones lane is being closed: ${sentence}`);
    lane.close();
  });
  /** Phones the drivers listed at the last look, with the backend that owns each. */
  let listed = new Map<string, Entry>();
  /** What each backend last said when its list WORKED: a list that fails (a busy tool is normal) keeps this, never an empty answer. */
  const lastGood = new Map<PhoneBackend, readonly Listed[]>();
  let listedKey: string | undefined;
  let lastNote = '';
  const left = new Set<string>();
  /** Real phones already said once in the log (by this count, never by serial). */
  const sawReal = new Set<string>();
  const open = new Map<string, OpenPhone>();

  /** Every message passes the channel's own table; one that does not is dropped, a request still gets its answer. */
  const send = (message: WorkerMessage): void => {
    const out = checked(message);
    if (out.dropped !== undefined) config.say(`A "${out.dropped}" message did not fit the channel and was not sent.`);
    if (out.send === undefined) return;
    const frame = encodeMessage(out.send);
    if (frame !== undefined) writer.message(frame);
  };
  const refuse = (req: number, sentence: string): void =>
    send({ t: 'result', req, ok: false, sentence: clean(sentence, 200) || 'That did not work.' });

  /** A call to a phone's backend: counted in the worker's flights, killed when that phone stops, refused with a sentence when it is busy. */
  const fly = <T>(
    id: string,
    signal: AbortSignal,
    work: (signal: AbortSignal) => Promise<Result<T>>,
  ): Promise<Result<T>> =>
    config.flights.start(id, () => work(signal)) ?? Promise.resolve({ ok: false as const, sentence: BUSY });

  const publish = (): void => {
    const phones = [...listed.values()].map(entry => entry.phone).slice(0, MAX_PHONES_PER_WORKER);
    const key = JSON.stringify(phones);
    if (key === listedKey) return;
    listedKey = key;
    send({ t: 'phones', phones });
  };

  const stopPhone = (state: OpenPhone): void => {
    if (open.get(state.id) === state) open.delete(state.id);
    if (!state.alive) return;
    state.alive = false;
    state.queue.length = 0;
    state.finger.reset();
    state.cancelGap?.();
    state.wake?.();
    state.abort.abort();
    writer.drop(state.id);
    state.backend.forget(state.id);
  };
  const endPhone = (state: OpenPhone): void => {
    const wasOpen = open.get(state.id) === state;
    stopPhone(state);
    if (wasOpen) send({ t: 'ended', phone: state.id });
  };

  // ---- the list ----
  let looking = false;
  const look = async (): Promise<void> => {
    if (looking || over) return;
    looking = true;
    try {
      const next = new Map<string, Entry>();
      const notes: string[] = [];
      for (const backend of config.backends) {
        const found = await fly('*list', laneAbort.signal, signal => backend.list(signal));
        if (over) return;
        if (!found.ok) notes.push(found.sentence);
        else lastGood.set(backend, found.value);
        for (const phone of lastGood.get(backend) ?? []) {
          if (!config.offers.includes(phone.kind) || next.has(phone.id) || next.size >= MAX_PHONES_PER_WORKER) continue;
          const shape = open.has(phone.id) ? listed.get(phone.id)?.phone : undefined;
          const candidate = {
            id: phone.id,
            kind: phone.kind,
            name: clean(phone.name, 64) || phone.id,
            width: shape?.width ?? phone.width,
            height: shape?.height ?? phone.height,
          };
          const fits = PhoneSchema.safeParse(candidate);
          if (!fits.success) {
            // What a phone says about itself is not trusted to fit: it is left out, once, and the others are listed.
            if (!left.has(phone.id)) config.say('A phone was left out of the list: what it reported did not fit.');
            left.add(phone.id);
            continue;
          }
          left.delete(phone.id);
          if (phone.real === true && !sawReal.has(phone.id)) {
            sawReal.add(phone.id);
            config.say(
              'A real phone is listed: anyone allowed to use phones on this daemon can see and use it. Unplug it or turn off USB debugging to keep it out.',
            );
          }
          next.set(phone.id, { backend, phone: fits.data, generation: phone.generation });
        }
      }
      const note = notes.join(' ');
      if (note !== lastNote) {
        lastNote = note;
        if (note !== '') config.say(`Phones: ${note}`);
      }
      listed = next;
      publish();
      // An open phone leaves only when a look that WORKED no longer names it, or names ANOTHER phone under the same id.
      for (const state of [...open.values()]) {
        const now = next.get(state.id);
        if (now === undefined || now.generation !== state.generation) endPhone(state);
      }
    } finally {
      looking = false;
    }
  };

  // ---- one open phone's picture loop ----
  const capture = async (state: OpenPhone): Promise<void> => {
    const id = state.id;
    let failures = 0;
    const gap = (): Promise<void> =>
      new Promise(done => {
        state.wake = done;
        state.cancelGap = config.timer(config.captureGapMs ?? CAPTURE_GAP_MS, done);
      });
    while (state.alive && !over) {
      const taken = await fly(id, state.abort.signal, signal => state.backend.screenshot(id, signal));
      if (!state.alive || over) return;
      let problem: string | undefined;
      if (!taken.ok) problem = taken.sentence;
      else {
        const hash = hashOf(taken.value);
        if (hash === state.lastHash) {
          failures = 0;
          await gap();
          continue;
        }
        const converted = await toJpeg(taken.value);
        if (!state.alive || over) return;
        if (!converted.ok) problem = converted.sentence;
        else {
          const { jpeg, width, height } = converted.value;
          const frame = encodePicture({ phone: id, serial: nextSerial(state), width, height, jpeg });
          if (frame === undefined) problem = 'The screen picture could not be framed.';
          else {
            const entry = listed.get(id);
            if (
              open.get(id) === state &&
              entry !== undefined &&
              (entry.phone.width !== width || entry.phone.height !== height)
            ) {
              listed.set(id, { ...entry, phone: { ...entry.phone, width, height } });
              await fly(id, state.abort.signal, async signal => {
                await state.backend.resized(id, width, height, signal);
                return { ok: true as const, value: undefined };
              });
              if (!state.alive || over) return;
              publish();
            }
            state.lastHash = hash;
            failures = 0;
            const gone = !(await writer.picture(id, frame));
            if (gone || !state.alive) return;
          }
        }
      }
      if (problem !== undefined) {
        failures += 1;
        state.lastHash = undefined;
        if (failures >= CAPTURE_FAILURES) {
          config.say(`A phone stopped answering, so its screen was ended: ${problem}`);
          endPhone(state);
          return;
        }
      }
      await gap();
    }
  };

  // ---- input, in order, one act at a time per phone ----
  const perform = (state: OpenPhone, act: Act): Promise<Result<void>> => {
    const id = state.id;
    const b = state.backend;
    return fly(id, state.abort.signal, signal => {
      if (act.kind === 'text') return b.type(id, act.text, signal);
      if (act.kind === 'key') return b.key(id, act.key, signal);
      const g = act.gesture;
      if (g.kind === 'tap') return b.tap(id, g.x, g.y, signal);
      if (g.kind === 'long') return b.longPress(id, g.x, g.y, g.ms, signal);
      return b.swipe(id, g.from, g.to, g.ms, signal);
    });
  };
  const drain = async (state: OpenPhone): Promise<void> => {
    if (state.running) return;
    state.running = true;
    try {
      while (state.alive && !over) {
        const act = state.queue.shift();
        if (act === undefined) break;
        state.dropping = false;
        const done = await perform(state, act);
        // The act's own words stay out of the log: a text or a position may be a secret. Only that one failed, and what kind.
        if (!done.ok && state.alive)
          config.say(`A ${act.kind === 'gesture' ? act.gesture.kind : act.kind} did not work on a phone.`);
      }
    } finally {
      state.running = false;
    }
  };
  const enqueue = (state: OpenPhone, act: Act): void => {
    const last = state.queue.at(-1);
    if (act.kind === 'text' && last?.kind === 'text' && last.text.length + act.text.length <= TEXT_COALESCE_MAX) {
      last.text += act.text;
      return;
    }
    if (state.queue.length >= MAX_QUEUE) {
      if (!state.dropping) {
        state.dropping = true;
        config.say('A phone is busy: the newest acts are being dropped until it catches up.');
      }
      return;
    }
    state.queue.push(act);
    void drain(state);
  };

  // ---- what the daemon says ----
  const onOpen = async (req: number, id: string): Promise<void> => {
    const entry = listed.get(id);
    if (entry === undefined) return refuse(req, 'That phone is not running on this machine.');
    const already = open.get(id);
    if (already !== undefined) return send({ t: 'result', req, ok: true });
    if (open.size >= MAX_OPEN) return refuse(req, 'This machine is showing as many phones as it may.');
    // The last screen of this phone may still have a tool call ending: no new one starts over it.
    if (config.flights.count(id) > 0) return refuse(req, BUSY);
    const state: OpenPhone = {
      alive: true,
      id,
      backend: entry.backend,
      abort: new AbortController(),
      generation: entry.generation,
      finger: new FingerTracker(config.now),
      queue: [],
      running: false,
      dropping: false,
      treeBusy: false,
      lastHash: undefined,
      serial: 0,
      cancelGap: undefined,
      wake: undefined,
    };
    open.set(id, state);
    let answered = false;
    const cancelLate = config.timer(OPEN_ANSWER_MS, () => {
      if (answered) return;
      answered = true;
      // THIS screen, never whatever holds the id by now.
      stopPhone(state);
      refuse(req, 'The phone did not answer in time.');
    });
    const ready = await fly(id, state.abort.signal, signal => entry.backend.open(id, signal));
    cancelLate();
    if (answered) return;
    answered = true;
    if (over) return;
    // Closed (or ended) while the phone was answering: the daemon is still told, as a tree is.
    if (!state.alive) return refuse(req, 'The phone was closed before it answered.');
    if (!ready.ok) {
      stopPhone(state);
      return refuse(req, ready.sentence);
    }
    send({ t: 'result', req, ok: true });
    void capture(state);
  };

  const onTree = async (req: number, id: string): Promise<void> => {
    const state = open.get(id);
    const kind = listed.get(id)?.phone.kind;
    if (state === undefined || kind === undefined) return refuse(req, 'That phone is not open.');
    if (!canReadTree(kind)) return refuse(req, 'This phone cannot give the text of its screen.');
    if (state.treeBusy) return refuse(req, 'The screen text is already being read.');
    state.treeBusy = true;
    try {
      const read = await fly(id, state.abort.signal, signal => state.backend.tree(id, signal));
      if (over || !state.alive) return refuse(req, 'The phone was closed before it answered.');
      if (!read.ok) return refuse(req, read.sentence);
      send({ t: 'tree', req, nodes: [...treeRows(read.value)] });
    } finally {
      state.treeBusy = false;
    }
  };

  const onMessage = (message: DaemonMessage): void => {
    switch (message.t) {
      case 'open':
        void onOpen(message.req, message.phone);
        return;
      case 'close': {
        const state = open.get(message.phone);
        if (state !== undefined) stopPhone(state);
        send({ t: 'result', req: message.req, ok: true });
        return;
      }
      case 'tree':
        void onTree(message.req, message.phone);
        return;
      case 'touch': {
        const state = open.get(message.phone);
        const kind = listed.get(message.phone)?.phone.kind;
        if (state === undefined || kind === undefined || touchAbility(kind) === 'none') return;
        const gesture = state.finger.touch(message.action, message.pointer, message.x, message.y);
        if (gesture === undefined) return;
        // A watch takes taps only: a swipe or a long press is not turned into something else.
        if (touchAbility(kind) === 'tap' && gesture.kind !== 'tap') return;
        enqueue(state, { kind: 'gesture', gesture });
        return;
      }
      case 'key': {
        const state = open.get(message.phone);
        const kind = listed.get(message.phone)?.phone.kind;
        if (state === undefined || kind === undefined || !keyAbility(kind, message.key).can) return;
        enqueue(state, { kind: 'key', key: message.key });
        return;
      }
      case 'text': {
        const state = open.get(message.phone);
        const kind = listed.get(message.phone)?.phone.kind;
        if (state === undefined || kind === undefined || !canType(kind)) return;
        enqueue(state, { kind: 'text', text: message.text });
        return;
      }
    }
  };

  cancels.push(
    lane.onData(run => {
      if (over) return;
      const step = reader.feed(run);
      if (!step.ok) {
        // A frame the daemon could not have meant: the lane is a fault, and a fault of a lane is a fault of the link.
        config.say('The phones lane was closed: a frame did not read.');
        lane.close();
        return;
      }
      for (const frame of step.frames) if (frame.kind === 'message') onMessage(frame.message);
    }),
  );

  const end = (): void => {
    if (over) return;
    over = true;
    for (const cancel of cancels) cancel();
    for (const state of [...open.values()]) stopPhone(state);
    laneAbort.abort();
    listed = new Map();
    writer.end();
  };
  cancels.push(lane.onClose(end));

  const every = config.listEveryMs ?? LIST_EVERY_MS;
  let cancelLook: (() => void) | undefined;
  const again = (): void => {
    if (over) return;
    void look().finally(() => {
      if (!over) cancelLook = config.timer(every, again);
    });
  };
  again();
  cancels.push(() => cancelLook?.());
  return end;
}

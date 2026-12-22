import {
  type ByteLink,
  ChannelReader,
  type DaemonMessage,
  DaemonMessageSchema,
  MAX_PHONES_PER_WORKER,
  type Phone,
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
import type { PhoneBackend, Result } from './backend.ts';
import { clean, treeRows } from './clean.ts';
import { FingerTracker, type Gesture } from './gesture.ts';
import { toJpeg } from './picture.ts';
import { LaneWriter } from './writer.ts';

/**
 * THE PHONES LANE, ON THE WORKER: it lists the phones this machine's drivers can show, and for a phone this LINK opened, takes its
 * pictures and does what the daemon sends. The worker keeps its own rules and does not trust the daemon:
 *
 *   - it captures, types, taps or reads the tree only for a phone it listed AND this link opened; a phone never opened cannot be touched;
 *   - when the link or the lane ends it stops every capture, drops every waiting act and forgets every open phone: nothing survives;
 *   - everything is bounded: one capture at a time per phone, a picture only after the last one left the lane, an unchanged screen is
 *     not sent again, input runs in order one act at a time in a queue of {@link MAX_QUEUE} (past it the NEWEST act is dropped and one
 *     line says so; no text and no position is ever logged);
 *   - what a phone writes (its name, labels) is cleaned before it is encoded, so it can never end the link;
 *   - a phone that fails is `ended` for that phone only; a fault of the lane itself ends the link (the caller's `onClose`).
 */

export const MAX_QUEUE = 8;
const MAX_OPEN = 8;
const OPEN_ANSWER_MS = 8_000;
const LIST_EVERY_MS = 10_000;
const CAPTURE_GAP_MS = 250;
/** Screenshots that fail this many times in a row end the phone. */
const CAPTURE_FAILURES = 3;
const TEXT_COALESCE_MAX = 200;

export interface ServePhonesConfig {
  readonly backends: readonly PhoneBackend[];
  /** What the hello offered: a phone of any other kind is never listed. */
  readonly offers: readonly RemoteCapability[];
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
  readonly backend: PhoneBackend;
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

const nextSerial = (state: OpenPhone): number => {
  state.serial = (state.serial + 1) % 0xffff_ffff;
  return state.serial;
};
const hashOf = (bytes: Uint8Array): string => String(Bun.hash(bytes));

export function servePhones(config: ServePhonesConfig, lane: ByteLink): () => void {
  const reader = new ChannelReader<DaemonMessage>(DaemonMessageSchema);
  let over = false;
  const cancels: (() => void)[] = [];
  const writer = new LaneWriter(lane, sentence => {
    config.say(`The phones lane is being closed: ${sentence}`);
    lane.close();
  });
  /** Phones the drivers listed at the last look, with the backend that owns each. */
  let listed = new Map<string, { phone: Phone; backend: PhoneBackend }>();
  let listedKey: string | undefined;
  let lastNote = '';
  const open = new Map<string, OpenPhone>();

  const send = (message: WorkerMessage): void => {
    const frame = encodeMessage(message);
    if (frame !== undefined) writer.message(frame);
  };
  const refuse = (req: number, sentence: string): void =>
    send({ t: 'result', req, ok: false, sentence: clean(sentence, 200) || 'That did not work.' });

  const publish = (): void => {
    const phones = [...listed.values()].map(entry => entry.phone).slice(0, MAX_PHONES_PER_WORKER);
    const key = JSON.stringify(phones);
    if (key === listedKey) return;
    listedKey = key;
    send({ t: 'phones', phones });
  };

  const stopPhone = (id: string): OpenPhone | undefined => {
    const state = open.get(id);
    if (state === undefined) return undefined;
    open.delete(id);
    state.alive = false;
    state.queue.length = 0;
    state.finger.reset();
    state.cancelGap?.();
    state.wake?.();
    writer.drop(id);
    state.backend.forget(id);
    return state;
  };
  const endPhone = (id: string): void => {
    if (stopPhone(id) !== undefined) send({ t: 'ended', phone: id });
  };

  // ---- the list ----
  let looking = false;
  const look = async (): Promise<void> => {
    if (looking || over) return;
    looking = true;
    try {
      const next = new Map<string, { phone: Phone; backend: PhoneBackend }>();
      const notes: string[] = [];
      for (const backend of config.backends) {
        const found = await backend.list();
        if (over) return;
        if (!found.ok) {
          notes.push(found.sentence);
          continue;
        }
        for (const phone of found.value) {
          if (!config.offers.includes(phone.kind) || next.has(phone.id) || next.size >= MAX_PHONES_PER_WORKER) continue;
          const shape = open.has(phone.id) ? listed.get(phone.id)?.phone : undefined;
          next.set(phone.id, {
            backend,
            phone: {
              id: phone.id,
              kind: phone.kind,
              name: clean(phone.name, 64) || phone.id,
              width: shape?.width ?? phone.width,
              height: shape?.height ?? phone.height,
            },
          });
        }
      }
      const note = notes.join(' ');
      if (note !== lastNote) {
        lastNote = note;
        if (note !== '') config.say(`Phones: ${note}`);
      }
      listed = next;
      publish();
      for (const id of [...open.keys()]) if (!next.has(id)) endPhone(id);
    } finally {
      looking = false;
    }
  };

  // ---- one open phone's picture loop ----
  const capture = async (id: string, state: OpenPhone): Promise<void> => {
    let failures = 0;
    const gap = (): Promise<void> =>
      new Promise(done => {
        state.wake = done;
        state.cancelGap = config.timer(config.captureGapMs ?? CAPTURE_GAP_MS, done);
      });
    while (state.alive && !over) {
      const taken = await state.backend.screenshot(id);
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
          const frame = encodePicture({
            phone: id,
            serial: nextSerial(state),
            width,
            height,
            jpeg,
          });
          if (frame === undefined) problem = 'The screen picture could not be framed.';
          else {
            const entry = listed.get(id);
            if (entry !== undefined && (entry.phone.width !== width || entry.phone.height !== height)) {
              listed.set(id, { ...entry, phone: { ...entry.phone, width, height } });
              await state.backend.resized(id, width, height);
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
          endPhone(id);
          return;
        }
      }
      await gap();
    }
  };

  // ---- input, in order, one act at a time per phone ----
  const perform = async (id: string, state: OpenPhone, act: Act): Promise<Result<void>> => {
    const b = state.backend;
    if (act.kind === 'text') return await b.type(id, act.text);
    if (act.kind === 'key') return await b.key(id, act.key);
    const g = act.gesture;
    if (g.kind === 'tap') return await b.tap(id, g.x, g.y);
    if (g.kind === 'long') return await b.longPress(id, g.x, g.y, g.ms);
    return await b.swipe(id, g.from, g.to, g.ms);
  };
  const drain = async (id: string, state: OpenPhone): Promise<void> => {
    if (state.running) return;
    state.running = true;
    try {
      while (state.alive && !over) {
        const act = state.queue.shift();
        if (act === undefined) break;
        state.dropping = false;
        const done = await perform(id, state, act);
        // The act's own words stay out of the log: a text or a position may be a secret. Only that one failed, and what kind.
        if (!done.ok) config.say(`A ${act.kind === 'gesture' ? act.gesture.kind : act.kind} did not work on a phone.`);
      }
    } finally {
      state.running = false;
    }
  };
  const enqueue = (id: string, state: OpenPhone, act: Act): void => {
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
    void drain(id, state);
  };

  // ---- what the daemon says ----
  const openedPhone = (id: string): OpenPhone | undefined => open.get(id);

  const onOpen = async (req: number, id: string): Promise<void> => {
    const entry = listed.get(id);
    if (entry === undefined) return refuse(req, 'That phone is not running on this machine.');
    if (open.has(id)) return send({ t: 'result', req, ok: true });
    if (open.size >= MAX_OPEN) return refuse(req, 'This machine is showing as many phones as it may.');
    const state: OpenPhone = {
      alive: true,
      backend: entry.backend,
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
      stopPhone(id);
      refuse(req, 'The phone did not answer in time.');
    });
    const ready = await entry.backend.open(id);
    cancelLate();
    if (answered) return;
    answered = true;
    if (over || !state.alive) return;
    if (!ready.ok) {
      stopPhone(id);
      return refuse(req, ready.sentence);
    }
    send({ t: 'result', req, ok: true });
    void capture(id, state);
  };

  const onTree = async (req: number, id: string): Promise<void> => {
    const state = openedPhone(id);
    const kind = listed.get(id)?.phone.kind;
    if (state === undefined || kind === undefined) return refuse(req, 'That phone is not open.');
    if (!canReadTree(kind)) return refuse(req, 'This phone cannot give the text of its screen.');
    if (state.treeBusy) return refuse(req, 'The screen text is already being read.');
    state.treeBusy = true;
    try {
      const read = await state.backend.tree(id);
      if (over || !state.alive) return;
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
      case 'close':
        stopPhone(message.phone);
        send({ t: 'result', req: message.req, ok: true });
        return;
      case 'tree':
        void onTree(message.req, message.phone);
        return;
      case 'touch': {
        const state = openedPhone(message.phone);
        const kind = listed.get(message.phone)?.phone.kind;
        if (state === undefined || kind === undefined || touchAbility(kind) === 'none') return;
        const gesture = state.finger.touch(message.action, message.pointer, message.x, message.y);
        if (gesture === undefined) return;
        // A watch takes taps only: a swipe or a long press is not turned into something else.
        if (touchAbility(kind) === 'tap' && gesture.kind !== 'tap') return;
        enqueue(message.phone, state, { kind: 'gesture', gesture });
        return;
      }
      case 'key': {
        const state = openedPhone(message.phone);
        const kind = listed.get(message.phone)?.phone.kind;
        if (state === undefined || kind === undefined || !keyAbility(kind, message.key).can) return;
        enqueue(message.phone, state, { kind: 'key', key: message.key });
        return;
      }
      case 'text': {
        const state = openedPhone(message.phone);
        const kind = listed.get(message.phone)?.phone.kind;
        if (state === undefined || kind === undefined || !canType(kind)) return;
        enqueue(message.phone, state, { kind: 'text', text: message.text });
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
    for (const id of [...open.keys()]) stopPhone(id);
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

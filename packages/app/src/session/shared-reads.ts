import type { TransportAnswer, TransportRequest } from '../client/transport.ts';

/**
 * ONE ANSWER FOR IDENTICAL READS ALREADY ON THEIR WAY (R519). Moved from today's `shared-reads.ts`, onto the
 * transport's request shape.
 *
 * Opening the app mounts every surface at once, and several of them ask one daemon the same question in the same
 * instant. Every one is a metered round trip that answers exactly what the identical request beside it is already
 * answering. So a read that is IDENTICAL — same method, same path, same query, same headers, no body — to one still in
 * flight joins it instead of being sent, and each caller gets its own copy of the one answer. Only a read that is in
 * flight is shared: nothing is cached.
 *
 * NEVER AN ANSWER FROM BEFORE A CHANGE. A page reads again BECAUSE the machine said that something changed, or because its
 * own write was answered; a read that left before that would bring back what was true then, and nobody would ask again. So
 * {@link SharedReads.changed} closes every read on its way to newcomers. The first who asks after it is sent at once; while
 * that one and the older one are both on their way and it is closed too, the next waits for the older one to end, for
 * {@link LONGEST_WAIT_MS} at the most, and all who ask meanwhile share it. So a machine whose news never stops has two reads
 * of a kind on their way and one that waits, and one that hangs holds nobody. An older one that is still on its way when a
 * newer one answers is answered with that: what was true before never comes last.
 *
 * Anything with a body, or any method but `GET` and `HEAD`, is passed straight through, because two identical writes are
 * two writes.
 *
 * ONE TRANSPORT IS ONE DAEMON AND ONE DEVICE, so there is no scope to tell two machines' reads apart (today's `scope`
 * parameter): a read is only ever shared between callers of the same sealed sessions.
 *
 * EVERY CALLER KEEPS ITS OWN DEADLINE. A caller whose signal fires is answered with that signal's reason at once, and
 * leaves; the shared request itself is cancelled only when every caller has left, so one impatient caller cannot fail
 * the others, and an abandoned read does not keep the carrier busy.
 */

/** One request in, one answer out: the transport's own `request`. */
export type ReadSender = (request: TransportRequest) => Promise<TransportAnswer>;

export interface SharedReads {
  readonly request: ReadSender;
  /** The machine said that something changed: no read asked for from now on is answered by one that left before. */
  readonly changed: () => void;
}

interface Flight {
  readonly answer: Promise<TransportAnswer>;
  readonly controller: AbortController;
  /** Callers still waiting on this flight. */
  waiting: number;
  /** It was sent: until then nothing that changes can make it old. */
  left: boolean;
  /** Something changed since it left, so nobody joins it any more. */
  old: boolean;
  over: boolean;
  /** A newer one answered first: its answer is this one's too. */
  readonly overtake: (answer: TransportAnswer) => void;
  /** The one it was sent beside, which had grown old; let go once this one is over. */
  beside: Flight | undefined;
}

/** How long a read waits for an older one that does not end. */
export const LONGEST_WAIT_MS = 2_000;

const SHAREABLE = new Set(['GET', 'HEAD']);

/** Method, path, query and every header (names folded, sorted): two requests with this key are the same read. */
const readKey = (request: TransportRequest, method: string): string => {
  const sorted = (record: Readonly<Record<string, string>> | undefined, fold: boolean) =>
    Object.entries(record ?? {})
      .map(([name, value]) => [fold ? name.toLowerCase() : name, value] as const)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return JSON.stringify([method, request.path, sorted(request.query, false), sorted(request.headers, true)]);
};

/** Each caller's own answer: nobody may mutate what another caller reads. */
const copyOf = (answer: TransportAnswer): TransportAnswer => ({
  status: answer.status,
  headers: { ...answer.headers },
  body: structuredClone(answer.body),
});

/** Runs something later, and answers how to take that back. */
export type Later = (run: () => void, ms: number) => () => void;

const byTheClock: Later = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** Settles once `read` ended, well or not, or was waited for long enough. */
const waited = (read: Promise<unknown>, later: Later): Promise<void> =>
  new Promise(resolve => {
    const forget = later(resolve, LONGEST_WAIT_MS);
    const ended = (): void => {
      forget();
      resolve();
    };
    read.then(ended, ended);
  });

/** Wraps `send` so an identical read already in flight is joined rather than sent again. */
export const sharingIdenticalReads = (send: ReadSender, later: Later = byTheClock): SharedReads => {
  /** The newest flight of each read. */
  const flights = new Map<string, Flight>();

  const changed = (): void => {
    for (const flight of flights.values()) if (flight.left) flight.old = true;
  };

  const start = (key: string, request: TransportRequest, beside?: Flight): Flight => {
    /** Two of them are on their way already: it waits for the older one, whatever becomes of that. */
    const before = beside?.beside?.over === false ? beside.beside : undefined;
    const controller = new AbortController();
    let overtake: Flight['overtake'] = () => undefined;
    const overtaken = new Promise<TransportAnswer>(resolve => {
      overtake = resolve;
    });
    const flight = { controller, waiting: 0, left: false, old: false, over: false, overtake, beside };
    const leave = (): Promise<TransportAnswer> => {
      flight.left = true;
      controller.signal.throwIfAborted();
      return send({ ...request, signal: controller.signal });
    };
    const created: Flight = Object.assign(flight, {
      answer: Promise.race([before === undefined ? leave() : waited(before.answer, later).then(leave), overtaken]),
    });
    const release = (): void => {
      created.over = true;
      created.beside = undefined;
      if (flights.get(key) === created) flights.delete(key);
    };
    created.answer.then(answer => {
      for (let older = created.beside; older !== undefined && !older.over; older = older.beside) {
        older.overtake(answer);
        older.controller.abort(new Error('a newer read answered first'));
      }
      release();
    }, release);
    flights.set(key, created);
    return created;
  };

  const join = (flight: Flight, key: string, signal: AbortSignal | undefined): Promise<TransportAnswer> =>
    new Promise<TransportAnswer>((resolve, reject) => {
      let settled = false;
      flight.waiting += 1;
      const leave = (): void => {
        settled = true;
        flight.waiting -= 1;
        signal?.removeEventListener('abort', abandon);
      };
      function abandon(): void {
        if (settled) return;
        leave();
        reject(signal?.reason);
        if (flight.waiting > 0) return;
        // Nobody is left to read it: free the slot first, so a later identical read starts afresh.
        if (flights.get(key) === flight) flights.delete(key);
        flight.controller.abort(signal?.reason);
      }
      if (signal?.aborted === true) {
        abandon();
        return;
      }
      signal?.addEventListener('abort', abandon, { once: true });
      flight.answer.then(
        answer => {
          if (settled) return;
          leave();
          resolve(copyOf(answer));
        },
        (reason: unknown) => {
          if (settled) return;
          leave();
          reject(reason);
        },
      );
    });

  const request: ReadSender = request => {
    const method = request.method.toUpperCase();
    if (!SHAREABLE.has(method)) {
      const answer = send(request);
      // Before the one who wrote hears of it, and also when nobody knows whether it was written.
      answer.then(changed, changed);
      return answer;
    }
    if (request.body != null) return send(request);
    const key = readKey(request, method);
    const flight = flights.get(key);
    return join(flight === undefined || flight.old ? start(key, request, flight) : flight, key, request.signal);
  };
  return { request, changed };
};

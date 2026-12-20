/**
 * THE TAIL HOST'S MASKER: the secrets live in the daemon, so the host asks the daemon to mask (`redaction.mask`) and holds
 * no secret and no matcher. The runtime (FT-7a) masks with a SYNCHRONOUS masker, so before an ingest masks anything it tells
 * this one every text it will mask (`prepare`); the answers are asked for in bounded requests, kept for that ingest alone
 * (the next `prepare` replaces them, so a secret added since can never be missed by an old answer) and `mask` answers from them.
 *
 * FAIL CLOSED, in every direction: a request that fails (link down, timeout, refused, an error), an answer that does not
 * match what was asked, or a text nobody prepared is never returned as it came. `prepare` says `false`, the ingest logs
 * nothing and keeps its place, and `ready()` says the masks are unavailable so nothing stored is served either.
 * The daemon is the only place a secret is known; this keeps no copy of one and the answers live only until the next ingest.
 */
import { type BusPayload, type BusResult, maskWireBytes, REDACTION_MASK_LIMITS } from '@ferretry/kernel/contract/bus';
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { Masker } from '../../daemon/lib/tail/conversation.ts';

/** While the daemon cannot mask, it is asked again this often: nothing else would find out that it can. */
export const MASK_REPROBE_MS = 5_000;

/** What one request's `texts` may weigh AS SENT (the JSON of the array on the wire, the daemon's own measure): quotes and escapes count. */
export const MASK_REQUEST_BYTES = REDACTION_MASK_LIMITS.bytes;
/**
 * The most a PREFIX of a text too large to mask whole may weigh as sent: half of one request, so that its two answers (`masked` and
 * `partial`, which a marker can make longer) stay inside the daemon's one response.
 */
export const MASK_CUT_BYTES = REDACTION_MASK_LIMITS.bytes / 2;
/** What a text is stored as when not even a prefix of it could be masked: a fixed sentence, no word of the original. */
export const MASK_CUT_REFUSED = '[this text was too large to mask, so none of it is kept]';
/** A prefix is cut shorter than this no more: below it the text is stored as {@link MASK_CUT_REFUSED}. */
const MASK_CUT_LEAST = 1024;
/** What `mask` returns for a text nobody prepared: never equal to a real text, so a cursor check fails and a record is held. */
export const MASKS_MISSING = '\u0000masks-missing\u0000';

type Answer = { readonly masked: string; readonly partial: string };

export interface MaskTransport {
  /** One `redaction.mask` call for `ferret`. Never rejects. */
  ask(ferret: string, texts: string[]): Promise<BusResult<BusPayload>>;
}

interface RemoteMasker extends Masker {
  readonly prepare: NonNullable<Masker['prepare']>;
  readonly done: NonNullable<Masker['done']>;
  readonly cutLength: NonNullable<Masker['cutLength']>;
}

/**
 * Every ferret's masker plus the one fact they share: whether the daemon could mask the last time anybody asked. As a
 * {@link Masker} itself it masks nothing (every text is missing) and only answers `ready`, which is what the host gates on.
 */
export interface MaskSupply extends Masker {
  readonly ready: NonNullable<Masker['ready']>;
  readonly onReady: NonNullable<Masker['onReady']>;
  forFerret(ferret: string): RemoteMasker;
  /** Asks once with nothing to mask: whether the daemon can mask at all right now (the host does this when it comes up). */
  probe(): Promise<boolean>;
  /** The host is going away: no later probe is made. */
  stop(): void;
}

const isAnswer = (value: unknown, count: number): value is { masked: string[]; partial: string[] } => {
  if (typeof value !== 'object' || value === null) return false;
  const { masked, partial } = value as Record<string, unknown>;
  const strings = (list: unknown): boolean =>
    Array.isArray(list) && list.length === count && list.every(item => typeof item === 'string');
  return strings(masked) && strings(partial);
};

/** What a text weighs inside the request array as sent (its encoding, quotes included; no brackets, no comma). */
const sizeOf = (text: string): number => maskWireBytes([text]) - 2;

/**
 * The longest prefix of `text` (cut on a whole character) that weighs at most `most` as sent, `undefined` when what fits is under
 * {@link MASK_CUT_LEAST}.
 */
function prefixOf(text: string, most: number): string | undefined {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (maskWireBytes([text.slice(0, middle)]) <= most) low = middle;
    else high = middle - 1;
  }
  // A cut between the two halves of one character is moved before it.
  const last = text.charCodeAt(low - 1);
  const cut = last >= 0xd800 && last <= 0xdbff ? low - 1 : low;
  return cut < MASK_CUT_LEAST ? undefined : text.slice(0, cut);
}

/**
 * Splits texts into requests that each fit {@link REDACTION_MASK_LIMITS} as the array is sent (`2` brackets, each text as encoded,
 * a comma between). Every text is expected to fit alone (a larger one is cut before this).
 */
function requestsFor(texts: readonly string[]): string[][] {
  const requests: string[][] = [];
  let current: string[] = [];
  let bytes = 2;
  for (const text of texts) {
    const size = sizeOf(text);
    if (current.length >= REDACTION_MASK_LIMITS.texts || bytes + size + current.length > MASK_REQUEST_BYTES) {
      requests.push(current);
      current = [];
      bytes = 2;
    }
    current.push(text);
    bytes += size;
  }
  if (current.length > 0) requests.push(current);
  return requests;
}

export function createMaskSupply(deps: {
  readonly transport: MaskTransport;
  readonly clock: Pick<Clock, 'after'>;
}): MaskSupply {
  let available = false;
  let stopped = false;
  let again: Cancel | undefined;
  const listeners = new Set<() => void>();
  const ferrets = new Map<string, RemoteMasker>();

  const setAvailable = (value: boolean): void => {
    const became = value && !available;
    available = value;
    if (value) {
      again?.();
      again = undefined;
    } else if (!stopped && again === undefined) {
      // One timer at a time, only while the masks are unavailable: a failed ask on a quiet machine is found out and mended here.
      again = deps.clock.after(milliseconds(MASK_REPROBE_MS), () => {
        again = undefined;
        void probing.prepare([]);
      });
    }
    if (became) for (const listener of [...listeners]) listener();
  };
  const maskerFor = (ferret: string): RemoteMasker => {
    const held = ferrets.get(ferret) ?? createRemoteMasker({ ferret, transport: deps.transport, setAvailable });
    ferrets.set(ferret, held);
    return held;
  };
  const probing = createRemoteMasker({ ferret: 'probe', transport: deps.transport, setAvailable });
  return {
    longest: 12,
    mask: () => MASKS_MISSING,
    ready: () => available,
    onReady: listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    forFerret: maskerFor,
    releaseFerret: ferret => {
      ferrets.get(ferret)?.done();
      ferrets.delete(ferret);
    },
    probe: () => probing.prepare([]),
    stop: () => {
      stopped = true;
      again?.();
      again = undefined;
      probing.done();
      for (const masker of ferrets.values()) masker.done();
      ferrets.clear();
    },
  };
}

function createRemoteMasker(deps: {
  readonly ferret: string;
  readonly transport: MaskTransport;
  readonly setAvailable: (value: boolean) => void;
}): RemoteMasker {
  let answers = new Map<string, Answer>();
  /** The texts whose answer is only that of a prefix, with the length of the original. */
  let cuts = new Map<string, number>();
  let generation = 0;
  const setAvailable = deps.setAvailable;

  const prepare = async (texts: readonly string[]): Promise<boolean> => {
    const mine = ++generation;
    // Replaced at once: nothing of an earlier ingest survives, and a failure below leaves no answer to be mistaken for one.
    answers = new Map();
    cuts = new Map();
    const wanted = [...new Set(texts)].filter(text => text.length > 0);
    // A text too large to mask whole is never a reason to stop the tail: a prefix of it is asked for instead.
    const asked = new Map<string, string | undefined>();
    for (const text of wanted) {
      asked.set(text, sizeOf(text) + 2 > MASK_REQUEST_BYTES ? prefixOf(text, MASK_CUT_BYTES) : text);
    }
    const requests = requestsFor([
      ...new Set([...asked.values()].filter((text): text is string => text !== undefined)),
    ]);
    if (requests.length === 0) requests.push([]);
    const gathered = new Map<string, Answer>();
    /** What a text the daemon would not answer whole was asked as instead, and `undefined` where nothing short enough is left. */
    const shorter = new Map<string, string | undefined>();
    /** One request; one the daemon calls too large (its answer would not fit one response) is halved and asked again. */
    const ask = async (request: string[]): Promise<boolean> => {
      const reply = await deps.transport.ask(deps.ferret, request);
      if (generation !== mine) return false;
      if (!reply.ok && reply.error.code === 'too-large') {
        if (request.length > 1) {
          const half = Math.ceil(request.length / 2);
          return (await ask(request.slice(0, half))) && (await ask(request.slice(half)));
        }
        const only = request[0] as string;
        const next = prefixOf(only, Math.floor(sizeOf(only) / 2));
        shorter.set(only, next);
        return next === undefined ? true : await ask([next]);
      }
      if (!reply.ok || !isAnswer(reply.value, request.length)) return false;
      const { masked, partial } = reply.value;
      for (const [index, text] of request.entries())
        gathered.set(text, { masked: masked[index] as string, partial: partial[index] as string });
      return true;
    };
    for (const request of requests) {
      if (!(await ask(request))) {
        if (generation === mine) setAvailable(false);
        return false;
      }
    }
    const finished = new Map<string, Answer>();
    const cut = new Map<string, number>();
    for (const text of wanted) {
      let at = asked.get(text);
      while (at !== undefined && shorter.has(at)) at = shorter.get(at);
      if (at === text) {
        const whole = gathered.get(text);
        if (whole !== undefined) finished.set(text, whole);
        continue;
      }
      // Only the PARTIAL of a prefix is used, never its `masked`: the cut may run through the start of a secret, which only the
      // partial holds back. Nothing safe left: a fixed sentence, none of the original.
      const safe = at === undefined ? '' : (gathered.get(at)?.partial ?? '');
      finished.set(text, safe === '' ? { masked: MASK_CUT_REFUSED, partial: '' } : { masked: safe, partial: safe });
      cut.set(text, text.length);
    }
    answers = finished;
    cuts = cut;
    setAvailable(true);
    return true;
  };

  return {
    // The longest secret is not known here; the daemon holds back at least 11 characters of a partial whatever it is.
    longest: 12,
    mask: text => (text.length === 0 ? text : (answers.get(text)?.masked ?? MASKS_MISSING)),
    maskPartial: text => answers.get(text)?.partial ?? '',
    cutLength: text => cuts.get(text),
    prepare,
    done: () => {
      generation += 1;
      answers = new Map();
      cuts = new Map();
    },
  };
}

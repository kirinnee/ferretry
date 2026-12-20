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
/** What `mask` returns for a text nobody prepared: never equal to a real text, so a cursor check fails and a record is held. */
export const MASKS_MISSING = '\u0000masks-missing\u0000';

type Answer = { readonly masked: string; readonly partial: string };

export interface MaskTransport {
  /** One `redaction.mask` call for `ferret`. Never rejects. */
  ask(ferret: string, texts: string[]): Promise<BusResult<BusPayload>>;
}

interface RemoteMasker extends Masker {
  readonly prepare: NonNullable<Masker['prepare']>;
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

/**
 * Splits texts into requests that each fit {@link REDACTION_MASK_LIMITS} as the array is sent (`2` brackets, each text as encoded,
 * a comma between); `undefined` when one text cannot fit alone.
 */
function requestsFor(texts: readonly string[]): string[][] | undefined {
  const requests: string[][] = [];
  let current: string[] = [];
  let bytes = 2;
  for (const text of texts) {
    const size = maskWireBytes([text]) - 2;
    if (size + 2 > MASK_REQUEST_BYTES) return undefined;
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
  const probing = maskerFor('probe');
  return {
    longest: 12,
    mask: () => MASKS_MISSING,
    ready: () => available,
    onReady: listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    forFerret: maskerFor,
    probe: () => probing.prepare([]),
    stop: () => {
      stopped = true;
      again?.();
      again = undefined;
    },
  };
}

function createRemoteMasker(deps: {
  readonly ferret: string;
  readonly transport: MaskTransport;
  readonly setAvailable: (value: boolean) => void;
}): RemoteMasker {
  let answers = new Map<string, Answer>();
  const setAvailable = deps.setAvailable;

  const prepare = async (texts: readonly string[]): Promise<boolean> => {
    // Replaced at once: nothing of an earlier ingest survives, and a failure below leaves no answer to be mistaken for one.
    answers = new Map();
    const wanted = [...new Set(texts)].filter(text => text.length > 0);
    const requests = requestsFor(wanted);
    if (requests === undefined) return false;
    if (requests.length === 0) requests.push([]);
    const gathered = new Map<string, Answer>();
    /** One request; one the daemon calls too large (its answer would not fit one response) is halved and asked again. */
    const ask = async (request: string[]): Promise<boolean> => {
      const reply = await deps.transport.ask(deps.ferret, request);
      if (!reply.ok && reply.error.code === 'too-large' && request.length > 1) {
        const half = Math.ceil(request.length / 2);
        return (await ask(request.slice(0, half))) && (await ask(request.slice(half)));
      }
      if (!reply.ok || !isAnswer(reply.value, request.length)) return false;
      const { masked, partial } = reply.value;
      for (const [index, text] of request.entries())
        gathered.set(text, { masked: masked[index] as string, partial: partial[index] as string });
      return true;
    };
    for (const request of requests) {
      if (!(await ask(request))) {
        setAvailable(false);
        return false;
      }
    }
    answers = gathered;
    setAvailable(true);
    return true;
  };

  return {
    // The longest secret is not known here; the daemon holds back at least 11 characters of a partial whatever it is.
    longest: 12,
    mask: text => (text.length === 0 ? text : (answers.get(text)?.masked ?? MASKS_MISSING)),
    maskPartial: text => answers.get(text)?.partial ?? '',
    prepare,
  };
}

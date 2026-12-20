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
import { type BusPayload, type BusResult, REDACTION_MASK_LIMITS } from '@ferretry/kernel/contract/bus';
import type { Masker } from '../../daemon/lib/tail/conversation.ts';

/** One request's share of the bus frame (1 MiB): the texts are JSON-escaped on the wire, so they take under half of it. */
export const MASK_REQUEST_BYTES = 256 * 1024;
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
}

const isAnswer = (value: unknown, count: number): value is { masked: string[]; partial: string[] } => {
  if (typeof value !== 'object' || value === null) return false;
  const { masked, partial } = value as Record<string, unknown>;
  const strings = (list: unknown): boolean =>
    Array.isArray(list) && list.length === count && list.every(item => typeof item === 'string');
  return strings(masked) && strings(partial);
};

/** Splits texts into requests that each fit {@link REDACTION_MASK_LIMITS} and {@link MASK_REQUEST_BYTES}; `undefined` when one text cannot fit alone. */
function requestsFor(texts: readonly string[]): string[][] | undefined {
  const requests: string[][] = [];
  let current: string[] = [];
  let bytes = 0;
  for (const text of texts) {
    const size = Buffer.byteLength(text, 'utf8');
    if (size > MASK_REQUEST_BYTES || size > REDACTION_MASK_LIMITS.bytes) return undefined;
    if (current.length >= REDACTION_MASK_LIMITS.texts || bytes + size > MASK_REQUEST_BYTES) {
      requests.push(current);
      current = [];
      bytes = 0;
    }
    current.push(text);
    bytes += size;
  }
  if (current.length > 0) requests.push(current);
  return requests;
}

export function createMaskSupply(deps: { readonly transport: MaskTransport }): MaskSupply {
  let available = false;
  const listeners = new Set<() => void>();
  const ferrets = new Map<string, RemoteMasker>();

  const setAvailable = (value: boolean): void => {
    const became = value && !available;
    available = value;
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
    for (const request of requests) {
      const reply = await deps.transport.ask(deps.ferret, request);
      if (!reply.ok || !isAnswer(reply.value, request.length)) {
        setAvailable(false);
        return false;
      }
      const { masked, partial } = reply.value;
      for (const [index, text] of request.entries())
        gathered.set(text, { masked: masked[index] as string, partial: partial[index] as string });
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

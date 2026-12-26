import {
  ApiError,
  type CallContext,
  jsonResponse,
  decodeParameter,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { formatSpokenTurn } from '@ferretry/plugin-conversation/contract';
import { KEPT_WORDS_MAX_BYTES, type KeptFragment, type KeptWords, utf8Bytes } from '../../../contract/index.ts';
import type { StreamRegistry } from './registry.ts';
import { sendIdOf } from './send-id.ts';
import type { SendMessage } from './send-now.ts';

/**
 * KEPT WORDS (V-5, PLAN §3.5). A turn cancelled because the phone went silent at send time is KEPT for 10 minutes for that
 * device and ferret, offered back with Send / Drop, and NEVER auto-sent. One entry per (device, ferret): a newer turn
 * replaces the older. At most 4 KiB of UTF-8 BYTES (the review's L1): a longer turn is not kept at all, because half a
 * message offered for Send would be a worse thing than a lost one.
 *
 * The words live in daemon memory only. A restart loses them, and the phone says so (`turn-loss.ts`).
 */

/** How long a turn stays offered back. */
export const KEPT_TTL_MS = 10 * 60_000;

/** The most entries held at all (devices × ferrets): beyond it the oldest is let go, so the store cannot grow without bound. */
const KEPT_ENTRIES_MAX = 64;

/** One kept turn. `sent` stays (until it expires) so a second tap on Send answers "sent" instead of sending again. */
export interface KeptEntry {
  readonly streamId: string;
  readonly turn: number;
  readonly words: string;
  /** The voice-mode session the words were spoken in; the first turn's Send carries the ON marker for it. */
  readonly session?: string | undefined;
  readonly until: number;
  state: 'kept' | 'sending' | 'sent';
}

/** What a send of kept words answers. */
type KeptOutcome = 'sent' | 'dropped';

const keyOf = (device: string, ferretId: string): string => `${device}\u0000${ferretId}`;

/** The kept words of every (device, ferret). In memory only; every call is given the time, so a suite sets its own. */
export class KeptStore {
  private readonly entries = new Map<string, KeptEntry>();

  /** Keeps these words for (device, ferret), replacing any older entry. `false` when they are over the cap (nothing is kept). */
  keep(
    device: string,
    ferretId: string,
    kept: Pick<KeptWords, 'streamId' | 'turn' | 'words'> & { readonly session?: string | undefined },
    nowMs: number,
  ): boolean {
    this.sweep(nowMs);
    if (kept.words.trim() === '' || utf8Bytes(kept.words) > KEPT_WORDS_MAX_BYTES) return false;
    const key = keyOf(device, ferretId);
    this.entries.delete(key); // re-inserted last, so Map order is age order
    this.entries.set(key, { ...kept, until: nowMs + KEPT_TTL_MS, state: 'kept' });
    while (this.entries.size > KEPT_ENTRIES_MAX) this.entries.delete(this.entries.keys().next().value as string);
    return true;
  }

  /** The live entry for (device, ferret), or `undefined`. */
  peek(device: string, ferretId: string, nowMs: number): KeptEntry | undefined {
    this.sweep(nowMs);
    return this.entries.get(keyOf(device, ferretId));
  }

  /** Forgets the entry; `true` when there was one. */
  drop(device: string, ferretId: string, nowMs: number): boolean {
    this.sweep(nowMs);
    return this.entries.delete(keyOf(device, ferretId));
  }

  private sweep(nowMs: number): void {
    for (const [key, entry] of this.entries) if (entry.until <= nowMs) this.entries.delete(key);
  }
}

/**
 * What one stream offers of its device's kept words: the pieces of the entry, in order, each as long as the caller's `fits`
 * allows (the unit's snapshot slot). The entry is offered once per stream (a replacement entry is offered afresh), and only
 * while it is still `kept` (not mid-send, not sent).
 */
export class KeptOffer {
  private offered: KeptEntry | undefined;
  private offset = 0;

  /** The next piece of `entry`'s words for which `fits` holds, advancing; `undefined` when all was offered or nothing fits. */
  next(entry: KeptEntry | undefined, fits: (fragment: KeptFragment) => boolean): KeptFragment | undefined {
    if (entry === undefined || entry.state !== 'kept') return undefined;
    if (this.offered !== entry) {
      this.offered = entry;
      this.offset = 0;
    }
    const rest = entry.words.length - this.offset;
    if (rest <= 0) return undefined;
    const piece = (length: number): KeptFragment => ({
      streamId: entry.streamId,
      turn: entry.turn,
      offset: this.offset,
      total: entry.words.length,
      text: entry.words.slice(this.offset, this.offset + length),
    });
    let low = 0;
    let high = rest;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits(piece(middle))) low = middle;
      else high = middle - 1;
    }
    // Never cut a surrogate pair in half.
    const edge = entry.words.charCodeAt(this.offset + low - 1);
    if (low > 1 && edge >= 0xd800 && edge <= 0xdbff) low -= 1;
    if (low === 0) return undefined;
    const fragment = piece(low);
    this.offset += low;
    return fragment;
  }
}

/** What the two routes need from the daemon. */
export interface KeptDeps {
  readonly registry: StreamRegistry;
  readonly clock: { nowMs(): number };
  /** Read at each call, so Conversation loading or unloading later is seen. `undefined` = Conversation is off. */
  readonly send: () => SendMessage | undefined;
  readonly resolveFerret: (reference: string) => Promise<string | undefined>;
  /** Live `fleet.use` for THIS caller, asked again at every send (a grant narrowed after the turn was kept refuses it). */
  readonly mayChat: (call: CallContext) => boolean;
  /** The device this caller is, as the registry counts it. */
  readonly deviceOf: (call: CallContext) => string;
  /** Writes the audit record a typed send leaves (names and ids only). */
  readonly recordSent: (call: CallContext, ferretId: string) => void;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
}

/** A kept-words ask names the ferret (its callsign or id): nothing near this size is a real one. */
const BODY_MAX_BYTES = 1_024;

/** The ferret (resolved) and the stream a kept-words ask names: the words offered by THAT stream are the ones it acts on. */
async function askOf(call: CallContext, deps: KeptDeps): Promise<{ ferretId: string; streamId: string }> {
  let reference: unknown;
  let streamId: unknown;
  try {
    const body = JSON.parse(await call.request.text(BODY_MAX_BYTES)) as { ferretId?: unknown; streamId?: unknown };
    reference = body.ferretId;
    streamId = body.streamId;
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) throw error;
    reference = undefined;
  }
  if (typeof reference !== 'string' || reference === '' || reference.length > 128)
    throw new ApiError(400, 'Name the ferret the words were for.', 'bad_request');
  if (typeof streamId !== 'string' || streamId === '' || streamId.length > 64)
    throw new ApiError(400, 'Name the stream that offered the words.', 'bad_request');
  let id: string | undefined;
  try {
    id = await deps.resolveFerret(reference);
  } catch {
    id = undefined;
  }
  if (id === undefined) throw new ApiError(404, 'No ferret here answers to that name.', 'ferret_unknown');
  return { ferretId: id, streamId };
}

function turnOf(call: CallContext): number {
  const parsed = Number(decodeParameter(call.params.get('turn') ?? ''));
  if (!Number.isInteger(parsed) || parsed < 0) throw new ApiError(400, 'A turn is a whole number.', 'bad_request');
  return parsed;
}

const NOTHING_KEPT = (): ApiError => new ApiError(404, 'Nothing is kept for that turn any more.', 'nothing_kept');

/** Turn numbers restart at 1 on every stream, so words are named by (stream, turn): a different pair is not what was offered. */
const KEPT_CHANGED = (): ApiError =>
  new ApiError(409, 'Those words are not the ones that were offered; they were replaced.', 'kept_changed');

/**
 * `POST /v1/voice/kept/:turn/send`. Delivers the kept words under the turn's ORIGINAL send id (`<streamId>-<turn>`), so the
 * Mailbox's ledger makes a double tap, or a retry after a lost answer, ONE message. The caller's `fleet.use` is asked again
 * HERE: a grant narrowed since the turn was kept refuses it. A person's call only (the manifest says so).
 */
function sendKeptRoute(deps: KeptDeps): RouteHandler {
  return async call => {
    const turn = turnOf(call);
    if (!deps.mayChat(call))
      throw new ApiError(403, 'Voice chat needs permission to use the fleet on this machine.', 'fleet_not_granted');
    const { ferretId, streamId } = await askOf(call, deps);
    const device = deps.deviceOf(call);
    const entry = deps.registry.kept.peek(device, ferretId, deps.clock.nowMs());
    if (entry === undefined) throw NOTHING_KEPT();
    if (entry.streamId !== streamId || entry.turn !== turn) throw KEPT_CHANGED();
    if (entry.state === 'sent') return jsonResponse({ state: 'sent' satisfies KeptOutcome });
    const send = deps.send();
    if (send === undefined)
      throw new ApiError(409, 'Voice mode needs Conversation on this machine.', 'voice_unavailable');
    // A second tap while the first is still in flight: the same id would dedup, but it is one audit record, so wait it out.
    if (entry.state === 'sending') throw new ApiError(409, 'That message is being sent.', 'send_in_progress');
    entry.state = 'sending';
    // The first words of a voice-mode session carry the ON marker, here as on a live turn, unless the ferret was already told.
    const { session } = entry;
    const announce = session !== undefined && deps.registry.claimAnnounced(ferretId, session, deps.clock.nowMs());
    let accepted = false;
    try {
      const message = formatSpokenTurn(entry.words, undefined, announce);
      accepted = (await send(ferretId, message, sendIdOf(entry.streamId, entry.turn))).ok;
    } catch {
      accepted = false;
    }
    if (!accepted) {
      if (announce && session !== undefined) deps.registry.releaseAnnounced(ferretId, session);
      entry.state = 'kept';
      deps.log.info('voice.kept.send_refused', { turn });
      throw new ApiError(502, 'The machine could not hand that message to the ferret.', 'send_refused');
    }
    entry.state = 'sent';
    deps.recordSent(call, ferretId);
    deps.log.info('voice.kept.sent', { turn });
    return jsonResponse({ state: 'sent' satisfies KeptOutcome });
  };
}

/** `POST /v1/voice/kept/:turn/drop`: forgets the kept words. Idempotent: nothing kept is also "dropped". */
function dropKeptRoute(deps: KeptDeps): RouteHandler {
  return async call => {
    const turn = turnOf(call);
    const { ferretId, streamId } = await askOf(call, deps);
    const device = deps.deviceOf(call);
    const now = deps.clock.nowMs();
    const entry = deps.registry.kept.peek(device, ferretId, now);
    if (entry?.streamId === streamId && entry.turn === turn && entry.state !== 'sending')
      deps.registry.kept.drop(device, ferretId, now);
    return jsonResponse({ state: 'dropped' satisfies KeptOutcome });
  };
}

/** `POST /v1/voice/kept/:turn/send` and `…/drop`, declared by the manifest in V-0. */
export function keptRoutes(deps: KeptDeps) {
  return {
    'POST /v1/voice/kept/:turn/send': sendKeptRoute(deps),
    'POST /v1/voice/kept/:turn/drop': dropKeptRoute(deps),
  } as const satisfies Record<string, RouteHandler>;
}

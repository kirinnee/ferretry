/**
 * THE CHAT'S LIVE EVENT STREAM for the ferret on screen: `GET /v1/events` (Ferrets' journal socket) opened for ONE
 * ferret with the three optional feeds the chat asks for, `live=1` (the working turn's readout and any compaction),
 * `transcript=1` ("the transcript just changed") and `draft=1` (the reply being written right now, before the transcript holds it:
 * `docs/reply-streaming.md`), and it also answers a `reset` ("you were too far behind to be replayed").
 *
 *   - a `live` frame is parsed with Ferrets' own `FerretLiveActivitySchema` and published to the page's hub, which keeps
 *     only the latest sample (a readout is the present);
 *   - a `transcript` frame carries no content: it nudges the chat's refresh, which re-reads through the ordinary reads;
 *   - a `reset` frame for this ferret is the same nudge as a transcript one: the daemon skipped a gap instead of replaying it,
 *     so the chat re-reads through the ordinary reads. It replays and repeats no action;
 *   - a `draft` frame is parsed with `SessionReplyDraftSchema` and applied to the one draft the chat holds (`reply-draft.ts`):
 *     a piece that cannot apply is ignored until the next `from: 0`. The chat draws the draft until its transcript covers it;
 *   - every other frame (the journal's own events and idle proofs) is not the chat's and is ignored. A frame that does
 *     not parse is dropped: the reads are the truth, the stream is only a hurry-up.
 *
 * NO JOURNAL REPLAY, AND NO JOURNAL READ. A bare `GET /v1/events?sessionId=` replays the ferret's journal after the cursor
 * (a short gap, else one `reset` frame) before it goes live, and the chat reads none of those events: it wants only the
 * `live` and `transcript` frames, which the daemon sends after the replay and which do not depend on the cursor. So the
 * chat opens with `from=now`: the daemon starts at the end of the journal without reading it, sends no replayed `event` frame, and the
 * open costs the same however long the ferret's journal has grown. (An earlier `after=` the largest safe integer sent no
 * frames either, but the daemon still scanned every journal line to find that nothing came after it.) Events appended
 * after the open are still sent; the chat ignores them like any other `event` frame.
 *
 * A stream that ends is opened again after a pause unless the daemon refused it (`1008`, `4403`): a refusal is not a
 * drop, and dialling again would only be refused again. While there is no stream a compaction can no longer be
 * vouched for, so it is withdrawn from the sample rather than left saying "Compacting" forever.
 */
import { useEffect, useMemo, useRef } from 'react';
import { createLiveActivityHub, type LiveActivityFeed } from '@ferretry/app';
import {
  type FerretLiveActivity,
  FerretLiveActivitySchema,
  SESSION_DRAFT_STREAM_FLAG,
  type SessionReplyDraft,
  SessionReplyDraftSchema,
} from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type HeldDraft, reduceDraft } from './reply-draft.ts';

/** Ferrets' journal socket, by manifest key. */
const EVENTS_SOCKET = 'GET /v1/events';

/** The pause before a dropped stream is opened again. */
const LIVE_STREAM_RETRY_MS = 5_000;

/** Close codes that are the daemon (or the carrier) saying no, not a drop. */
const REFUSAL_CLOSE_CODES: ReadonlySet<number> = new Set([1008, 4403]);

/** What one text frame off the stream means to the chat: a readout, "the transcript moved", or nothing. */
type LiveFrame =
  | { readonly kind: 'live'; readonly live: FerretLiveActivity }
  | { readonly kind: 'transcript' }
  | { readonly kind: 'reset' }
  | { readonly kind: 'draft'; readonly draft: SessionReplyDraft }
  | { readonly kind: 'ignored' };

/** Reads one frame for `ferretId`. Total: a frame that is not valid JSON, not this ferret's or not a shape we know is ignored. */
export const readLiveFrame = (data: string | Uint8Array, ferretId: string): LiveFrame => {
  if (typeof data !== 'string') return { kind: 'ignored' };
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch {
    return { kind: 'ignored' };
  }
  if (typeof frame !== 'object' || frame === null) return { kind: 'ignored' };
  const { kind } = frame as { readonly kind?: unknown };
  if (kind === 'transcript') {
    const moved = (frame as { readonly transcript?: { readonly sessionId?: unknown } }).transcript;
    return moved?.sessionId === ferretId ? { kind: 'transcript' } : { kind: 'ignored' };
  }
  if (kind === 'reset') {
    const skipped = (frame as { readonly reset?: { readonly sessionId?: unknown } }).reset;
    return skipped?.sessionId === ferretId ? { kind: 'reset' } : { kind: 'ignored' };
  }
  if (kind === 'live') {
    const parsed = FerretLiveActivitySchema.safeParse((frame as { readonly live?: unknown }).live);
    return parsed.success && parsed.data.sessionId === ferretId
      ? { kind: 'live', live: parsed.data }
      : { kind: 'ignored' };
  }
  if (kind === 'draft') {
    const parsed = SessionReplyDraftSchema.safeParse((frame as { readonly draft?: unknown }).draft);
    return parsed.success && parsed.data.sessionId === ferretId
      ? { kind: 'draft', draft: parsed.data }
      : { kind: 'ignored' };
  }
  return { kind: 'ignored' };
};

/** Who hears the stream: the live samples' hub, a "the transcript moved" nudge and the reply draft. */
export interface LiveStreamListeners {
  readonly transcript: () => void;
  readonly draft: (draft: HeldDraft | null) => void;
}

/**
 * One ferret's live stream, without React: opened again after a drop, never after a refusal. Returns how to close it. The
 * chat's page uses it through {@link useLiveFerretStream}; the headless follower (`follow-ferret.ts`) uses it directly.
 */
export function openLiveFerretStream(
  client: PluginClient,
  ferretId: string,
  hub: ReturnType<typeof createLiveActivityHub<FerretLiveActivity>>,
  listeners: LiveStreamListeners,
): () => void {
  if (client.socket === undefined) return () => undefined;
  let stopped = false;
  /** The one draft this chat holds; a new stream starts every draft over at `from: 0`, so a drop clears it. */
  let draft: HeldDraft | null = null;
  const setDraft = (next: HeldDraft | null): void => {
    if (next === draft) return;
    draft = next;
    listeners.draft(next);
  };
  let closeStream: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const open = (): void => {
    if (stopped || client.socket === undefined) return;
    let ended = false;
    const socket = client.socket(
      EVENTS_SOCKET,
      {},
      {
        onFrame: data => {
          if (stopped) return;
          const frame = readLiveFrame(data, ferretId);
          if (frame.kind === 'live') hub.publish(frame.live);
          else if (frame.kind === 'transcript' || frame.kind === 'reset') listeners.transcript();
          else if (frame.kind === 'draft') setDraft(reduceDraft(draft, frame.draft, Date.now()));
        },
        onClose: (_reason, code) => {
          if (ended) return;
          ended = true;
          closeStream = undefined;
          if (stopped) return;
          setDraft(null);
          // No stream, no vouching for a compaction that was running when it ended.
          const last = hub.current();
          if (last?.compaction !== undefined) {
            const { compaction: _withdrawn, ...rest } = last;
            hub.publish(rest);
          }
          if (code !== undefined && REFUSAL_CLOSE_CODES.has(code)) return;
          timer = setTimeout(open, LIVE_STREAM_RETRY_MS);
        },
      },
      { sessionId: ferretId, from: 'now', live: '1', transcript: '1', draft: SESSION_DRAFT_STREAM_FLAG },
    );
    closeStream = () => {
      ended = true;
      socket.close();
    };
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    closeStream?.();
  };
}

/**
 * Opens the live stream for `ferretId` while the chat is on screen, and returns the feed the page reads. `onTranscript`
 * is called for each "the transcript moved" frame (the chat nudges its refresh); it is read fresh, so a caller may pass
 * a new function every render. `onDraft` hears the reply draft the chat holds each time a frame changes it (and `null` when
 * the ferret changes or the stream drops, since a new stream starts every draft over at `from: 0`); it is read fresh too. A client that opens no live stream (`socket` absent) gives a feed that never says anything.
 */
export function useLiveFerretStream(
  client: PluginClient,
  ferretId: string,
  onTranscript: () => void,
  onDraft?: (draft: HeldDraft | null) => void,
): LiveActivityFeed<FerretLiveActivity> {
  // One hub per client and ferret, so a sample can never be read as another ferret's.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the client and the ferret are what the hub is FOR.
  const hub = useMemo(() => createLiveActivityHub<FerretLiveActivity>(), [client, ferretId]);
  const latest = useRef(onTranscript);
  latest.current = onTranscript;
  const latestDraft = useRef(onDraft);
  latestDraft.current = onDraft;
  useEffect(() => {
    if (client.socket === undefined) return;
    latestDraft.current?.(null);
    return openLiveFerretStream(client, ferretId, hub, {
      transcript: () => latest.current(),
      draft: draft => latestDraft.current?.(draft),
    });
  }, [client, ferretId, hub]);
  return hub;
}

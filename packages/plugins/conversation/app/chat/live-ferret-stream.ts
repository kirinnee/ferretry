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
 * vouched for, so it is withdrawn from the sample rather than left saying "Compacting" forever. The live text stays: a drop
 * says nothing about the reply. The new stream names the draft again from its start, or stays silent about it for
 * {@link RESUMED_DRAFT_MS}, and then it ended while the stream was away. A refusal clears it at once.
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

/**
 * How long a reopened stream may say nothing about the draft the chat still shows before it counts as over. The daemon asks
 * for the draft about every 150 ms, so a reply still being written is named well inside it.
 */
const RESUMED_DRAFT_MS = 2_000;

/**
 * The most one silence between two frames counts as hearing the machine. A working ferret's stream speaks every second, a quiet
 * one every 30 s; a longer silence may as well be a dead spot, or a phone asleep, on a line that then goes on.
 */
const HEARD_GAP_MS = 5_000;

/** Close codes that are the daemon (or the carrier) saying no, not a drop. */
const REFUSAL_CLOSE_CODES: ReadonlySet<number> = new Set([1008, 4403]);

/** What one text frame off the stream means to the chat: a readout, "the transcript moved", or nothing. */
type LiveFrame =
  | { readonly kind: 'live'; readonly live: FerretLiveActivity }
  | { readonly kind: 'transcript' }
  | { readonly kind: 'reset' }
  | { readonly kind: 'event' }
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
  // A line of the ferret's own journal: its turn changed, it stands on a new question, or a letter moved. The words are read, never taken from here.
  if (kind === 'event') {
    const told = (frame as { readonly event?: { readonly sessionId?: unknown } }).event;
    return told?.sessionId === ferretId ? { kind: 'event' } : { kind: 'ignored' };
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
  /**
   * How long the machine has been heard, in ms, said with every frame before what it brings: the time BETWEEN the frames of
   * one stream, at most {@link HEARD_GAP_MS} a time. It stands still while the line is dead, also before anybody has noticed. A draft's `endedAt` is on this clock, so its
   * words never leave because their message could not come.
   */
  readonly heard?: (ms: number) => void;
  /** A line of the ferret's own journal came: its turn changed, it stands on a new question, or a letter moved. */
  readonly told?: () => void;
  /** The stream ended, whatever the reason: nothing is told until it is heard again. */
  readonly lost?: () => void;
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
  /** The one draft this chat holds, kept through a drop; the new stream starts it over at `from: 0`. */
  let draft: HeldDraft | null = null;
  const setDraft = (next: HeldDraft | null): void => {
    if (next === draft) return;
    draft = next;
    listeners.draft(next);
  };
  /** {@link LiveStreamListeners.heard}. */
  let heard = 0;
  let closeStream: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Runs from a reopened stream's first frame until it names a draft. */
  let resumed: ReturnType<typeof setTimeout> | undefined;
  const open = (reopened: boolean): void => {
    if (stopped || client.socket === undefined) return;
    let ended = false;
    let unconfirmed = reopened;
    let opened = false;
    let lastFrameAt: number | undefined;
    const socket = client.socket(
      EVENTS_SOCKET,
      {},
      {
        extra: 'wait',
        // Opened again on another way: the new stream starts the draft over, as after a drop, but nothing was missed.
        moves: true,
        onOpen: () => {
          if (opened) {
            unconfirmed = true;
            clearTimeout(resumed);
          }
          opened = true;
        },
        onFrame: data => {
          if (stopped) return;
          const at = Date.now();
          heard += Math.min(HEARD_GAP_MS, Math.max(0, at - (lastFrameAt ?? at)));
          lastFrameAt = at;
          listeners.heard?.(heard);
          const frame = readLiveFrame(data, ferretId);
          if (frame.kind === 'draft') clearTimeout(resumed);
          else if (unconfirmed && draft !== null && draft.ended !== true)
            resumed = setTimeout(() => {
              if (draft !== null) setDraft({ ...draft, ended: true, endedAt: heard });
            }, RESUMED_DRAFT_MS);
          unconfirmed = false;
          if (frame.kind === 'live') hub.publish(frame.live);
          else if (frame.kind === 'transcript' || frame.kind === 'reset') listeners.transcript();
          else if (frame.kind === 'event') listeners.told?.();
          else if (frame.kind === 'draft') setDraft(reduceDraft(draft, frame.draft, heard));
        },
        onClose: (_reason, code) => {
          if (ended) return;
          ended = true;
          closeStream = undefined;
          clearTimeout(resumed);
          if (stopped) return;
          listeners.lost?.();
          // No stream, no vouching for a compaction that was running when it ended.
          const last = hub.current();
          if (last?.compaction !== undefined) {
            const { compaction: _withdrawn, ...rest } = last;
            hub.publish(rest);
          }
          if (code !== undefined && REFUSAL_CLOSE_CODES.has(code)) {
            setDraft(null);
            return;
          }
          if (draft !== null && draft.ended !== true) setDraft({ ...draft, dropped: true });
          timer = setTimeout(() => open(true), LIVE_STREAM_RETRY_MS);
        },
      },
      { sessionId: ferretId, from: 'now', live: '1', transcript: '1', draft: SESSION_DRAFT_STREAM_FLAG },
    );
    closeStream = () => {
      ended = true;
      socket.close();
    };
  };
  open(false);
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(resumed);
    closeStream?.();
  };
}

/**
 * Opens the live stream for `ferretId` while the chat is on screen, and returns the feed the page reads. `onTranscript`
 * is called for each "the transcript moved" frame (the chat nudges its refresh); it is read fresh, so a caller may pass
 * a new function every render. `onDraft` hears the reply draft the chat holds each time a frame changes it (and `null` when
 * the ferret changes or the stream is refused); it is read fresh too. A client that opens no live stream (`socket` absent) gives a feed that never says anything.
 */
export function useLiveFerretStream(
  client: PluginClient,
  ferretId: string,
  onTranscript: () => void,
  onDraft?: (draft: HeldDraft | null) => void,
  onHeard?: (ms: number) => void,
  onLost?: () => void,
  onTold?: () => void,
): LiveActivityFeed<FerretLiveActivity> {
  // One hub per client and ferret, so a sample can never be read as another ferret's.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the client and the ferret are what the hub is FOR.
  const hub = useMemo(() => createLiveActivityHub<FerretLiveActivity>(), [client, ferretId]);
  const latest = useRef(onTranscript);
  latest.current = onTranscript;
  const latestDraft = useRef(onDraft);
  latestDraft.current = onDraft;
  const latestHeard = useRef(onHeard);
  latestHeard.current = onHeard;
  const latestLost = useRef(onLost);
  latestLost.current = onLost;
  const latestTold = useRef(onTold);
  latestTold.current = onTold;
  useEffect(() => {
    if (client.socket === undefined) return;
    latestDraft.current?.(null);
    return openLiveFerretStream(client, ferretId, hub, {
      transcript: () => latest.current(),
      draft: draft => latestDraft.current?.(draft),
      heard: ms => latestHeard.current?.(ms),
      lost: () => latestLost.current?.(),
      told: () => latestTold.current?.(),
    });
  }, [client, ferretId, hub]);
  return hub;
}

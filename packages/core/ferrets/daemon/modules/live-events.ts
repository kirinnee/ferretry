/**
 * THE LIVE READOUT AND THE TRANSCRIPT SIGNAL, MOUNTED (U5, G161): what `?live=1` and `?transcript=1` on
 * `GET /v1/events` carry. Both are today's, copied: `StorageLiveActivitySource` (a working turn's verb, token counts and
 * compaction, sampled at the stream's 500 ms) and `FileTranscriptChanges` (a frame with no content when the proved
 * transcript was written). What is new is only where their reads come from.
 *
 * `?draft=1` (`docs/reply-streaming.md`) is mounted here too: the reply a harness is writing. Ferrets reads it through the
 * harness's own `replyDraft` (`adapters/session/live/provided-reply-drafts.ts`) and hands it to the Live replies plugin, which
 * masks it (before cutting it) and decides what leaves. With that plugin off nothing provides it and no frame goes out.
 *
 * WHAT A LIVE FRAME MAY CARRY is the closed list in `FerretLiveActivitySchema`: ids and instants, token counts, the
 * compaction's counts and timings, and ONE free text, the harness's own status verb (80 characters, cut from the pane by
 * a pattern). That verb is read from a pane the runner already masked, stripped of control and format characters and
 * masked AGAIN here inside one `kernel.redaction` read before it leaves, so a verb that matches a vault value never goes
 * out as one. (Masking is by vault VALUE: a token the Vault does not hold, painted on the status line, is not caught
 * here: GAP(live).) No pane text and no
 * transcript text is ever a frame: the harness's tail records carry none (`HarnessTailRecord`), and a transcript signal
 * has no body at all.
 *
 * WHAT IT READS, EACH THROUGH ITS OWNER: the state document (Ferrets' own store), the pane through `Runner.look` (inside
 * `kernel.act(terminal, 'read')`, so a Vault hold refuses it and nothing is sent from a held pane), and the transcript
 * through the harness that wrote it (`transcriptStamp`, `transcriptTail`): Ferrets opens no transcript path. A ferret the
 * registry does not hold, or holds stopped, has no pane to look at.
 *
 * NO FASTER THAN TODAY: the stream samples at 500 ms; a quiet transcript costs one stamp per sample (the tail asks for its own only when the readout needs it) and is re-read only
 * when its stamp moved; an idle pane is looked at every 2 s; a followed transcript is asked every second (the 1 s poll
 * is the chosen design, not a stand-in for a file watch).
 */
import type { Redaction } from '@ferretry/kernel/contract';
import type {
  CompactionHistorySource,
  FerretId,
  FerretRecord,
  Harness,
  ReplyDraftSource,
  Runner,
  RunnerHandle,
  TailVersion,
} from '../../contract/index.ts';
import { FerretLiveActivitySchema, type SessionLiveActivity } from '../lib/protocol/session-live.ts';
import type { ClockPort } from '../lib/ports.ts';
import type { SessionId } from '../lib/session-id.ts';
import type { LiveActivitySource, TranscriptChangeSource } from '../lib/session/events/service.ts';
import type { CompactionHistory } from '../lib/session/live/compaction.ts';
import type { PaneState } from '../lib/session/peers/tmux.ts';
import { ProvidedReplyDrafts } from '../adapters/session/live/provided-reply-drafts.ts';
import { FileTranscriptChanges } from '../adapters/session/live/file-transcript-changes.ts';
import type { HarnessTranscript } from '../adapters/session/live/harness-transcript.ts';
import { PolledTranscriptEvents } from '../adapters/session/live/polled-transcript-events.ts';
import { StorageLiveActivitySource } from '../adapters/session/live/storage-live-activity.ts';

export interface LiveEventsDeps {
  /** The ferret's state document, unparsed (Ferrets' own store). */
  readonly readState: (id: SessionId) => Promise<unknown>;
  /** The registry's record of a ferret: which runner and handle its pane is, and whether it still runs. */
  readonly record: (ferret: FerretId) => FerretRecord | undefined;
  readonly runner: (ferret: FerretId) => Runner | undefined;
  readonly transcript: HarnessTranscript;
  readonly clock: ClockPort;
  /** Runs `tick` every `intervalMs` until the answer is called (`kernel.clock.every`). */
  readonly every: (intervalMs: number, tick: () => void) => () => void;
  readonly redaction: Pick<Redaction, 'read'>;
  /**
   * Compaction history is Usage's (RULING #27, Q6), asked through the `ferrets.compaction-history` hook each time it is
   * needed (never at build: Usage may be built after Ferrets). `undefined`: no provider, and live frames work without it.
   */
  readonly history: () => CompactionHistorySource | undefined;
  /**
   * The harness a ferret runs (`Harnesses` hook by the registry's key), for the `?draft=1` reply draft; `undefined`: none known.
   * One without `replyDraft` cannot stream, and its replies appear when the transcript has them, as before.
   */
  readonly harness: (ferret: FerretId) => Pick<Harness, 'replyDraft'> | undefined;
  /** The Live replies plugin's source while that plugin is on (`ferrets.reply-drafts`), asked each time; `undefined`: off, so no drafts. */
  readonly drafts: () => ReplyDraftSource | undefined;
  readonly tailHead?: (ferret: FerretId) => TailVersion | undefined;
}

/** The longest verb a frame carries (the schema's own bound). */
const VERB_MAX = 80;

/**
 * Control and format characters (C0/C1 controls, bidi overrides, zero-width joiners) that a status line could paint:
 * they are removed BEFORE the verb is masked, so a vault value broken up by one is still seen whole, and none reaches a
 * screen to reorder or hide the words around it.
 */
const UNPRINTABLE = /[\p{Cc}\p{Cf}]/gu;

/**
 * The live source with every frame passed through the schema and the verb through the redaction on its way out: a frame
 * the schema refuses is dropped, and the verb is cut to the schema's bound after it is masked.
 */
class MaskedLiveActivity implements LiveActivitySource {
  constructor(
    private readonly inner: LiveActivitySource,
    private readonly redaction: Pick<Redaction, 'read'>,
  ) {}

  async sample(sessionId: string, signal: AbortSignal): Promise<SessionLiveActivity | undefined> {
    const sample = await this.inner.sample(sessionId, signal);
    if (sample === undefined) return undefined;
    const masked =
      sample.verb === undefined
        ? sample
        : await this.redaction.read(scope => {
            const verb = scope
              .text((sample.verb as string).replace(UNPRINTABLE, ''))
              .trim()
              .slice(0, VERB_MAX);
            const { verb: _unmasked, ...rest } = sample;
            return verb === '' ? rest : { ...rest, verb };
          });
    const parsed = FerretLiveActivitySchema.safeParse(masked);
    return parsed.success ? parsed.data : undefined;
  }
}

/**
 * A ferret whose last turn a daemon restart cut off says so in its readout: the runner's own sentence is the frame's one text,
 * so the turn that was not finished is never silently lost. The proof is durable: a ferret stopped by it has the cause's
 * `explained`, and one that was resumed since (the resume clears the cause) has the runner's own record, read again
 * (`Runner.interrupted`) until its next prompt. A ferret with a turn working, or any other ferret, is the inner source's, unchanged.
 */
class InterruptedLive implements LiveActivitySource {
  constructor(
    private readonly inner: LiveActivitySource,
    private readonly record: LiveEventsDeps['record'],
    private readonly runner: LiveEventsDeps['runner'],
    private readonly clock: ClockPort,
  ) {}

  async sample(sessionId: string, signal: AbortSignal): Promise<SessionLiveActivity | undefined> {
    const sample = await this.inner.sample(sessionId, signal);
    if (sample?.turnStartedAt !== undefined) return sample;
    const id = sessionId as unknown as FerretId;
    const held = this.record(id);
    const cause = held?.state === 'stopped' ? held.cause : undefined;
    const said =
      cause?.kind === 'terminal_gone' && cause.explained !== undefined
        ? cause.explained
        : held === undefined
          ? undefined
          : await this.runner(id)
              ?.interrupted?.(id)
              .catch(() => undefined);
    if (said === undefined) return sample;
    return { ...(sample ?? { sessionId, at: this.clock.now() }), verb: said.slice(0, VERB_MAX), interrupted: true };
  }
}

/**
 * The history the readout reads, bound to whoever provides it AT THE TIME OF THE ASK: no provider is an empty history
 * (the readout then says `typical`) and a finished compaction is not kept.
 */
const hookHistory = (provider: LiveEventsDeps['history']): CompactionHistory => ({
  durations: async (harness, model) => (await provider()?.durations(harness, model)) ?? [],
  record: async entry => await provider()?.record(entry),
});

/** One look at a live ferret's pane as the live readout reads it: the status lines of the masked frame, or nothing. */
const paneOf = async (deps: LiveEventsDeps, id: SessionId): Promise<PaneState | undefined> => {
  const record = deps.record(id as unknown as FerretId);
  if (record === undefined || record.state === 'stopped' || record.handle === undefined) return undefined;
  const look = await deps
    .runner(record.id)
    ?.look?.(record.handle as RunnerHandle, record.id)
    .catch(() => undefined);
  if (look?.status === undefined) return undefined;
  return { dead: false, alive: true, promptReady: look.atPrompt === true, history: '', visible: look.status };
};

/**
 * The `?live=1` source, the `?transcript=1` source (both over the harness's transcript and the runner's look) and the
 * `?draft=1` source (the Live replies plugin's policy over the harness's own `replyDraft`, asked only while a turn works).
 */
export function buildLiveEvents(deps: LiveEventsDeps): {
  readonly live: LiveActivitySource;
  readonly transcript: TranscriptChangeSource;
  readonly draft: ProvidedReplyDrafts;
} {
  const live = new StorageLiveActivitySource(
    {
      readState: deps.readState,
      paneState: async id => await paneOf(deps, id),
      transcriptFile: deps.transcript.reads.transcriptFile,
      transcriptStat: deps.transcript.reads.transcriptStat,
    },
    deps.transcript.tail,
    deps.clock,
    hookHistory(deps.history),
  );
  return {
    live: new MaskedLiveActivity(new InterruptedLive(live, deps.record, deps.runner, deps.clock), deps.redaction),
    transcript: new FileTranscriptChanges({
      file: async sessionId => await deps.transcript.reads.transcriptFile(sessionId as SessionId),
      stat: deps.transcript.reads.transcriptStat,
      files: new PolledTranscriptEvents(deps.every),
      clock: deps.clock,
    }),
    draft: new ProvidedReplyDrafts(
      {
        readState: deps.readState,
        harness: deps.harness,
        provider: deps.drafts,
        running: ferret => {
          const record = deps.record(ferret);
          return record !== undefined && record.state !== 'stopped';
        },
        ...(deps.tailHead === undefined ? {} : { tailHead: deps.tailHead }),
      },
      deps.clock,
    ),
  };
}

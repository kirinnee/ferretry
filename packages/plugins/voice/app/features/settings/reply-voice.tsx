/**
 * Settings › Voice › Voice mode › Reply voice: Kokoro on the machine, the voice a ferret's spoken lines are read in. It is
 * installed on its own (about 164 MB; it needs the speech engine only to be HEARD in a chat), and without it a reply is
 * read by this device's own voice. "Hear it" speaks one sentence through the real path (stream, machine, sound) and says
 * how long the first sound took, so what the person hears and what it cost are the same test.
 */
import { AlertTriangle, Check, Download, RotateCcw, Volume2, X, Zap } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReplyVoiceView } from '../../../contract/index.ts';
import type { ReplyState } from '../../../contract/index.ts';
import { closedBeforeSpeaking } from '../../lib/stream/end-sentence.ts';
import { silentMic } from '../../lib/stream/mic-source.ts';
import { testClassOf } from '../../lib/voice-mode/link-switch.ts';
import { createReplyPlayer } from '../../lib/stream/reply-player.ts';
import { createReplySpeaker, type ReplyVoiceSource } from '../../lib/stream/reply-speaker.ts';
import type { SpeakerPort } from '../../lib/voice-chat/ports.ts';
import { browserSpeaker } from '../../lib/voice-chat/speech-synthesis.ts';
import {
  type MicSource,
  openVoiceStream,
  type ReplyPlayer,
  type VoiceStreamHandle,
} from '../../lib/stream/voice-stream.ts';
import { SettingRow, useOptionalVoiceClient, type VoicePluginClient } from '../../shell-voice.ts';
import {
  cancelReplyVoice,
  installReplyVoice,
  readReplyVoice,
  removeReplyVoice,
  type VoiceEngineClient,
} from './voice-engine-api.ts';
import { useAnywayChoice } from '../../hooks/use-anyway-voice.ts';
import { WAITS_FOR_MEMORY } from './install-words.ts';
import { AskBeforeRemove } from './ask-before-remove.tsx';
import { replyMemory } from './memory-line.ts';
import { switchLabel } from './switch-label.ts';
import { TechnicalDetail } from './small-print.tsx';
import { useInstallPoll } from './use-install-poll.ts';

const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000).toLocaleString('en-US')} MB`;
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const reason = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/**
 * How long each step of "Hear it" may take before it stops and says so. Measured on a real machine: the voice is ready in 1.7 to
 * 3 s when cold, the first sound comes 0.4 to 0.6 s after the line is sent, and the whole sentence is done in 2 s; the whole
 * test took 2.6 to 5.4 s. Each limit is several times that, so a slow machine still passes and a stuck one never hangs.
 */
export const HEAR_IT_LIMITS = {
  /** From the tap to the machine saying whether it has a reply voice. */
  answerMs: 15_000,
  /** From the line being sent to its first sound. */
  startMs: 8_000,
  /** From the first sound to the machine saying the sentence is whole. */
  finishMs: 15_000,
  /** On top of the sound still to play, for it to be heard to its end. */
  drainSlackMs: 3_000,
  /** The backstop for the whole test. */
  wholeMs: 30_000,
} as const;

/** The timers "Hear it" uses; a suite supplies its own clock. */
export interface HearItClock {
  after(fn: () => void, ms: number): () => void;
  repeat(fn: () => void, ms: number): () => void;
}

const browserClock: HearItClock = {
  after: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  repeat: (fn, ms) => {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
};

/** The reply voice row names the model and the machine it runs on: "Kokoro 82M, on <machine>". */
const REPLY_MODEL_NAME = 'Kokoro 82M';

/** The sentence "Hear it" speaks: short, plain, and the kind of line a ferret says first. */
const SAMPLE_LINE = 'Let me check the failing test.';

/** Said when this device cannot decode the machine's sound (its browser has no Opus decoder that works here). */
const cannotPlaySentence = (machine: string): string =>
  `This device cannot play ${machine}'s voice: its sound decoder did not start. This device's own voice read the line instead.`;

export interface ReplyVoiceState {
  readonly view: ReplyVoiceView | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly install: () => void;
  readonly remove: () => void;
  /** Stops the install that is running on the machine; the machine answers once it has stopped. */
  readonly cancel: () => void;
  /** The machine could not be reached while it was installing: the progress shown would be stale. */
  readonly lost: boolean;
  readonly recheck: () => void;
}

/** Reads the machine's reply voice, and again every second for as long as it is installing. */
export function useReplyVoice(client: VoiceEngineClient | null): ReplyVoiceState {
  const [view, setView] = useState<ReplyVoiceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (client === null) return undefined;
    let current = true;
    void readReplyVoice(client)
      .then(read => current && setView(read))
      .catch(cause => current && setError(`This browser could not read the reply voice: ${reason(cause)}`));
    return () => {
      current = false;
    };
  }, [client]);

  const { lost, recheck } = useInstallPoll({
    client,
    installing: view?.state === 'installing',
    read: readReplyVoice,
    apply: setView,
  });

  const act = useCallback(
    async (work: (active: VoiceEngineClient) => Promise<ReplyVoiceView>) => {
      if (client === null) return;
      setBusy(true);
      setError(null);
      try {
        setView(await work(client));
      } catch (cause) {
        setError(reason(cause));
      } finally {
        setBusy(false);
      }
    },
    [client],
  );

  return {
    view,
    busy,
    error,
    install: () => void act(installReplyVoice),
    remove: () => void act(removeReplyVoice),
    cancel: () => void act(cancelReplyVoice),
    lost,
    recheck,
  };
}

export interface HearItProps {
  readonly machine: string;
  /** Who makes the sound when it is not the machine itself (ElevenLabs); said in the result. */
  readonly maker?: string | undefined;
  /** A suite supplies a client with a fake socket; the page uses the shell's. */
  readonly client?: Pick<VoicePluginClient, 'socket'>;
  /** A suite's own sound; the page uses the browser's. `onFailed`: this device's sound decoder could not open, so nothing would be heard. */
  readonly createPlayer?: (onFailed: () => void) => ReplyPlayer;
  readonly createMic?: () => MicSource;
  /** This device's own voice, the fallback; the page uses the browser's. */
  readonly device?: SpeakerPort;
  /** A suite's own timers; the page uses the browser's. */
  readonly clock?: HearItClock;
}

type Hearing =
  | { readonly step: 'idle' }
  | { readonly step: 'waiting' }
  | { readonly step: 'speaking'; readonly firstSoundMs: number | null }
  | {
      readonly step: 'done';
      readonly voice: ReplyVoiceSource;
      readonly firstSoundMs: number | null;
      /** The machine's voice began and then stopped: said, so a half sentence is not taken for the whole test. */
      readonly cutShort?: boolean;
    }
  | { readonly step: 'problem'; readonly sentence: string };

/**
 * Speaks one sentence the way a reply is spoken: in the machine's reply voice through the same stream a chat uses, or in
 * this device's own voice when the machine has none ready (and says which it was). It is the reply speaker's first real user.
 */
export function HearIt({
  machine,
  maker,
  client: injected,
  createPlayer = onFailed => createReplyPlayer(undefined, undefined, onFailed),
  createMic = silentMic,
  device,
  clock = browserClock,
}: HearItProps) {
  const routed = useOptionalVoiceClient();
  const client: Pick<VoicePluginClient, 'socket'> | null = injected ?? routed;
  const [hearing, setHearing] = useState<Hearing>({ step: 'idle' });
  const handle = useRef<VoiceStreamHandle | null>(null);
  const player = useRef<ReplyPlayer | null>(null);
  /** Stops every running time limit and the drain check. */
  const timers = useRef<(() => void)[]>([]);
  /** Bumped by every stop: what an older test's stream says after that is ignored. */
  const run = useRef(0);

  const stop = useCallback(() => {
    run.current += 1;
    for (const cancel of timers.current.splice(0)) cancel();
    handle.current?.stop();
    handle.current = null;
    player.current?.close();
    player.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  const start = useCallback(() => {
    if (client?.socket === undefined) {
      setHearing({ step: 'problem', sentence: 'This browser cannot open a voice stream to the machine.' });
      return;
    }
    stop();
    const mine = run.current;
    const current = (): boolean => run.current === mine;
    setHearing({ step: 'waiting' });
    const own = device ?? browserSpeaker();
    // Created here, inside the tap: a browser lets sound start only from one. A device that cannot decode the machine's sound
    // would hear nothing while the page said "Spoken by": it says so plainly, and its own voice reads the line.
    /** The device cannot play the machine's sound (its decoder did not open, or opened and made none): say so, and read the line itself. */
    const cannotPlay = (): void => {
      if (!current()) return;
      stop();
      own.speak({ segments: [SAMPLE_LINE], rate: 1 }, () => undefined);
      setHearing({ step: 'problem', sentence: cannotPlaySentence(machine) });
    };
    player.current = createPlayer(cannotPlay);
    own.unlock();
    let firstSoundMs: number | null = null;
    let reply: ReplyState | undefined;
    let began = false;
    const speaker = createReplySpeaker({
      stream: () => handle.current ?? undefined,
      replyState: () => reply,
      device: own,
    });
    /** The test is over and went wrong: say why, and close the stream so nothing is left open on the machine. */
    const fail = (sentence: string): void => {
      stop();
      setHearing({ step: 'problem', sentence });
    };
    /** One time limit: it is cancelled by `stop`, and by the step it guards finishing (the returned function). */
    const limit = (ms: number, sentence: string): (() => void) => {
      const cancel = clock.after(() => {
        if (current()) fail(sentence);
      }, ms);
      timers.current.push(cancel);
      return cancel;
    };
    limit(HEAR_IT_LIMITS.wholeMs, 'The test took too long, so it was stopped.');
    const cancelAnswer = limit(HEAR_IT_LIMITS.answerMs, `${machine} did not answer in 15 seconds.`);
    let cancelStart: (() => void) | undefined;
    let cancelFinish: (() => void) | undefined;
    /** The device's voice took the line: the stream has nothing more to do. */
    const handOver = (): void => {
      stop();
      setHearing({ step: 'done', voice: 'device', firstSoundMs: null });
    };
    handle.current = openVoiceStream(
      client,
      { t: 'start', v: 2, codec: 'opus', class: testClassOf(), purpose: 'test', reply: 'machine_anyway' },
      createMic(),
      {
        onSnapshot: () => undefined,
        onWords: () => undefined,
        onMicFailed: () => {
          if (current()) fail('This browser could not start its sound codec.');
        },
        onReply: state => {
          if (!current()) return;
          reply = state;
          if (state === 'loading') return;
          cancelAnswer();
          if (speaker.say(SAMPLE_LINE) === 'device') handOver();
          else {
            cancelStart?.();
            cancelStart = limit(
              HEAR_IT_LIMITS.startMs,
              `${machine} did not start speaking. Its reply voice may have failed.`,
            );
          }
        },
        onSpeech: line => {
          if (!current()) return;
          if (line.event === 'started') {
            began = true;
            firstSoundMs = line.firstSoundMs ?? null;
            cancelStart?.();
            cancelFinish?.();
            cancelFinish = limit(HEAR_IT_LIMITS.finishMs, `${machine} stopped part way through the sentence.`);
            setHearing({ step: 'speaking', firstSoundMs });
          }
          // The speaker reads a line the machine could not begin; one it began and lost is not read twice.
          speaker.onSpeech(line);
          if (line.event === 'failed') {
            if (began) {
              stop();
              setHearing({ step: 'done', voice: 'machine', firstSoundMs, cutShort: true });
            } else handOver();
          }
          if (line.event === 'finished') {
            // All the sound is here; the stream ends when it has been heard, and never waits longer than the sound plus a little.
            cancelFinish?.();
            const left = player.current?.remainingMs() ?? 0;
            timers.current.push(
              clock.repeat(() => {
                if ((player.current?.remainingMs() ?? 0) > 0) return;
                // Nothing left to hear is only good news if something was scheduled: a decoder that opened but made no sound is not "Spoken by".
                if (player.current?.scheduled?.() === 0) return cannotPlay();
                stop();
                setHearing({ step: 'done', voice: 'machine', firstSoundMs });
              }, 200),
            );
            limit(left + HEAR_IT_LIMITS.drainSlackMs, 'No sound came out on this device.');
          }
        },
        onEnded: ended => {
          if (!current()) return;
          handle.current = null;
          fail(ended.sentence ?? closedBeforeSpeaking(ended, machine));
        },
      },
      { player: player.current },
    );
  }, [client, clock, createMic, createPlayer, device, machine, stop]);

  const running = hearing.step === 'waiting' || hearing.step === 'speaking';
  return (
    <div className="fy-vs-field">
      <button
        type="button"
        className="kt-btn"
        disabled={running || client === null}
        onClick={start}
        data-voice-hear-it=""
      >
        <Volume2 size={14} aria-hidden="true" /> {running ? 'Speaking…' : 'Hear it'}
      </button>
      {hearing.step === 'waiting' && (
        <p className="fy-vs-note" role="status">
          Asking {machine} to speak a sentence…
        </p>
      )}
      {(hearing.step === 'speaking' || (hearing.step === 'done' && hearing.voice === 'machine')) &&
        hearing.firstSoundMs !== null && (
          <p className="fy-vs-note" role="status" data-voice-first-sound={hearing.firstSoundMs}>
            {hearing.step === 'done'
              ? maker === undefined
                ? `Spoken by ${machine}. `
                : `Spoken by ${maker}, through ${machine}. `
              : ''}
            The first sound came {seconds(hearing.firstSoundMs)} after the line was sent.
          </p>
        )}
      {hearing.step === 'done' && hearing.voice === 'device' && (
        <p className="fy-vs-note" role="status" data-voice-by-device="">
          {machine} has no reply voice ready, so this device&apos;s own voice read it. That is what a reply sounds like
          now.
        </p>
      )}
      {hearing.step === 'done' && hearing.voice === 'machine' && hearing.cutShort === true && (
        <p className="fy-vs-note" role="status" data-voice-cut-short="">
          The machine&apos;s voice stopped part way.
        </p>
      )}
      {hearing.step === 'problem' && (
        <>
          <p role="alert" className="fy-vs-note" data-tone="warn" data-voice-hear-problem="">
            {hearing.sentence}
          </p>
          <button
            type="button"
            className="kt-btn max-[479px]:w-full"
            onClick={start}
            disabled={client === null}
            data-voice-try-again=""
          >
            <RotateCcw size={14} aria-hidden="true" /> Try again
          </button>
        </>
      )}
    </div>
  );
}

/** The computer was measured too slow to speak without gaps: who reads the calls then, and the person's own choice about it. */
function TooSlow({ machine }: { readonly machine: string }) {
  const choice = useAnywayChoice(useOptionalVoiceClient());
  return (
    <>
      <p className="fy-vs-note" data-tone="warn" data-voice-reply-too-slow={choice?.on === true ? 'anyway' : 'device'}>
        <AlertTriangle size={14} aria-hidden="true" className="mr-1 inline align-text-bottom" />
        {choice?.on === true
          ? `${machine} is too slow to read aloud without gaps. You chose its voice anyway.`
          : `${machine} is too slow to read aloud without gaps, so this device's own voice reads your calls. It is measured again from time to time.`}
      </p>
      {choice === undefined ? null : (
        <button type="button" className="kt-btn" data-voice-reply-anyway="" onClick={() => choice.set(!choice.on)}>
          {choice.on ? "Use this device's voice" : `Use ${machine}'s voice anyway`}
        </button>
      )}
    </>
  );
}

export interface ReplyVoiceRowProps {
  readonly state: ReplyVoiceState;
  /** The reply voice the machine speaks with: while it is ElevenLabs, Hear it belongs to that row and is not offered here. */
  readonly provider?: 'kokoro' | 'elevenlabs' | undefined;
  /** Whether speech to text is installed too: only then can a stream open to speak the sample. */
  readonly speechReady: boolean;
  readonly hear?: Omit<HearItProps, 'machine'> | undefined;
}

export function ReplyVoiceRow({ state, speechReady, hear, provider = 'kokoro' }: ReplyVoiceRowProps) {
  const { view, busy, error, lost } = state;
  if (view === null) return null;
  const percent = view.sizeBytes === 0 ? 0 : Math.min(100, Math.round((view.doneBytes / view.sizeBytes) * 100));
  return (
    <SettingRow
      name="Reply voice"
      hint={
        view.state === 'ready' ? (
          <span
            className="inline-flex items-center gap-1 rounded-control bg-accent-soft px-2 py-0.5 text-meta font-medium text-ok"
            data-voice-reply-state="ready"
          >
            <Check size={12} aria-hidden="true" /> Ready
          </span>
        ) : (
          <span
            // The same amber as the speech row's "Needs attention": a voice that stopped is not a quiet grey "not installed".
            className={
              view.state === 'failed' && view.failure?.code !== 'cancelled'
                ? 'rounded-control bg-warn-bg px-2 py-0.5 text-meta font-medium text-warn'
                : 'rounded-control bg-surface-2 px-2 py-0.5 text-meta font-medium text-faint'
            }
            data-voice-reply-state={view.state}
          >
            {view.state === 'installing'
              ? 'Installing'
              : view.state === 'failed'
                ? view.failure?.code === 'cancelled'
                  ? 'Cancelled'
                  : 'Needs attention'
                : 'Not installed'}
          </span>
        )
      }
      wide
      dataAttributes={{ 'data-voice-reply': view.state }}
      explanation={
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0">
            The voice a ferret&apos;s spoken lines are read in during voice mode. It runs on {view.machine}; the text it
            reads is sent there over the same encrypted stream as your voice, and nothing is stored.
          </p>
          <p className="m-0">
            Without it, this device&apos;s own voice reads the replies. Installing downloads {megabytes(view.sizeBytes)}{' '}
            once; it {replyMemory(view)} only while it is speaking.
          </p>
          {view.selfTest === undefined ? null : (
            <p className="m-0" data-voice-reply-selftest="">
              On its last test it spoke {seconds(view.selfTest.audioMs)} of speech in {seconds(view.selfTest.speakMs)} (
              {view.selfTest.realTimeFactor.toFixed(1)}× the time it lasts).
            </p>
          )}
          <TechnicalDetail detail={view.failure?.detail ?? view.runtime?.detail} />
        </div>
      }
    >
      <div className="fy-vs-body">
        <p className="fy-vs-note text-fg">{`${REPLY_MODEL_NAME}, on ${view.machine}`}</p>
        {view.state === 'installing' && lost && (
          <p role="alert" className="fy-vs-note" data-tone="warn" data-voice-reply-lost="">
            <AlertTriangle size={14} aria-hidden="true" className="mr-1 inline align-text-bottom" />
            Lost touch with {view.machine}. The download may still be going there.
          </p>
        )}
        {view.state === 'installing' && !lost && (
          <>
            <div
              role="progressbar"
              aria-label={`Downloading the reply voice to ${view.machine}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="h-2 w-full max-w-[36rem] overflow-hidden rounded-control border border-border bg-surface-2"
              data-voice-reply-progress=""
            >
              <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
            </div>
            <p className="fy-vs-note" role="status">
              {view.waiting === true
                ? WAITS_FOR_MEMORY
                : `Downloading to ${view.machine}: ${megabytes(view.doneBytes)} of ${megabytes(view.sizeBytes)}.`}
            </p>
          </>
        )}
        {view.state === 'ready' && (
          <p className="fy-vs-note" data-tone="ok" role="status" data-voice-reply-ready="">
            Installed on {view.machine}.
          </p>
        )}
        {view.state === 'ready' && view.tooSlow === true && provider === 'kokoro' && <TooSlow machine={view.machine} />}
        {/* "Fast voice." names the engine, and would contradict the line above on a machine too slow for it. */}
        {view.state === 'ready' && view.runtime !== undefined && !(view.tooSlow && view.runtime.kind === 'native') && (
          <p className="fy-vs-note" data-voice-runtime={view.runtime.kind}>
            {view.runtime.sentence}
          </p>
        )}
        {view.state === 'failed' && view.failure !== undefined && (
          <p role="alert" className="fy-vs-note" data-tone="warn" data-voice-reply-failure={view.failure.code}>
            <AlertTriangle size={14} aria-hidden="true" className="mr-1 inline align-text-bottom" />
            {view.failure.sentence}
          </p>
        )}
        <div className="fy-vs-field">
          {view.state === 'installing' && lost && (
            <button type="button" className="kt-btn" data-voice-reply-recheck="" onClick={state.recheck}>
              Check again
            </button>
          )}
          {view.state === 'installing' && (
            <button type="button" className="kt-btn" data-voice-reply-cancel="" disabled={busy} onClick={state.cancel}>
              <X size={14} aria-hidden="true" /> {busy ? 'Stopping…' : 'Cancel install'}
            </button>
          )}
          {(view.state === 'not_installed' || view.state === 'failed') && (
            <button type="button" className="kt-btn" data-variant="primary" disabled={busy} onClick={state.install}>
              <Download size={14} aria-hidden="true" />{' '}
              {view.state === 'failed' ? 'Try again' : `Install on ${view.machine} (${megabytes(view.sizeBytes)})`}
            </button>
          )}
          {/* On the slow voice the one row on top of Voice mode switches both; this single button stays for the other engines. */}
          {view.state === 'ready' && view.runtime?.upgradeBytes !== undefined && view.runtime.kind !== 'wasm' && (
            <button
              type="button"
              className="kt-btn"
              data-variant="primary"
              data-voice-upgrade=""
              disabled={busy}
              onClick={state.install}
            >
              <Zap size={14} aria-hidden="true" />{' '}
              {switchLabel(view.runtime.kind, megabytes(view.runtime.upgradeBytes))}
            </button>
          )}
          {(view.state === 'ready' || (view.state === 'failed' && view.doneBytes > 0)) && (
            <AskBeforeRemove
              part="reply"
              what="the reply voice"
              machine={view.machine}
              loss={
                provider === 'elevenlabs'
                  ? `You can install it again (${megabytes(view.sizeBytes)}).`
                  : `This device’s own voice reads the replies until you install it again (${megabytes(view.sizeBytes)}).`
              }
              busy={busy}
              onRemove={state.remove}
            />
          )}
        </div>
        {view.state === 'ready' &&
          (provider === 'elevenlabs' ? (
            <p className="fy-vs-note" data-voice-hear-elsewhere="">
              ElevenLabs reads the replies now, so Hear it is under Reply voice source.
            </p>
          ) : speechReady ? (
            <HearIt machine={view.machine} {...hear} />
          ) : (
            <p className="fy-vs-note">Install speech on {view.machine} above to hear it.</p>
          ))}
        {error !== null && (
          <p role="alert" className="fy-vs-note" data-tone="warn">
            {error}
          </p>
        )}
      </div>
    </SettingRow>
  );
}

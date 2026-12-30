/**
 * Settings › Voice › Voice mode: the machine's own speech engine (speech to text and voice detection), installed on the
 * machine rather than in this browser, so a hands-free chat is transcribed there. One row with four states:
 *
 *   not installed → "Install on <machine> (699 MB)"      installing → a progress bar the machine reports
 *   ready         → what it measured, and Remove         failed     → the machine's own sentence, and Try again
 *
 * It names what leaves the browser (nothing now: Install only asks the machine to download public files) and what it
 * costs the machine (disk while installed, memory only while in use), because the person decides that.
 */
import { AlertTriangle, Check, Download, X, Zap } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { VoiceEngineView, VoiceMachineEngine } from '../../../contract/index.ts';
import { type DaemonConnection, SettingGroup, SettingRow } from '../../shell-voice.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { useDaemonClient } from '../../lib/voice-store.tsx';
import { AskBeforeRemove } from './ask-before-remove.tsx';
import { PauseRow } from './pause-row.tsx';
import { ReplySpeedRow } from './reply-speed-row.tsx';
import { ShortWordsRow } from './short-words-row.tsx';
import { StopWordsNote } from './stop-words-note.tsx';
import { SlotOutlet, voiceModeSettingsRows } from '../../lib/voice-mode/slots.tsx';
import { HeldPick, MachineEngineChoice, saveMachineEngine } from './machine-engine-choice.tsx';
import { EngineSmallPrint } from './small-print.tsx';
import { FastVoiceRow } from './fast-voice.tsx';
import { speechMemory } from './memory-line.ts';
import { switchLabel } from './switch-label.ts';
import { ReplyVoiceSourceRow, type ReplyVoiceSourceState, useReplyVoiceSource } from './elevenlabs-voice.tsx';
import { type HearItProps, ReplyVoiceRow, type ReplyVoiceState, useReplyVoice } from './reply-voice.tsx';
import type { SpeedupClientFactory } from '../speedups/key-row.tsx';
import { TalkToTest, type TalkToTestProps } from './talk-to-test.tsx';
import {
  cancelVoiceEngine,
  fetchStopWords,
  installVoiceEngine,
  readVoiceEngine,
  removeVoiceEngine,
  type VoiceEngineClient,
} from './voice-engine-api.ts';
import { WAITS_FOR_MEMORY } from './install-words.ts';
import { useInstallPoll } from './use-install-poll.ts';
import { useEngineFileWatch } from './use-engine-file-watch.ts';
import { NO_ANSWER_WORDS, TalkPointer, VOICE_READ_WAIT_MS, VoiceModeUnread } from './voice-mode-unread.tsx';
import './voice-settings.css';

/** Megabytes as people count them (1,000,000 bytes), the way the download size is quoted. */
const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000).toLocaleString('en-US')} MB`;

/** The machine downloads something this panel shows: the speech files, or the stop words' model behind them. */
const downloads = (view: VoiceEngineView): boolean =>
  view.state === 'installing' || view.stopWords?.state === 'downloading';

function StateChip({ view }: { readonly view: VoiceEngineView }) {
  if (view.state === 'ready')
    return (
      <span
        className="inline-flex items-center gap-1 rounded-control bg-accent-soft px-2 py-0.5 text-meta font-medium text-ok"
        data-voice-engine-state="ready"
      >
        <Check size={12} aria-hidden="true" /> Ready
      </span>
    );
  if (view.state === 'failed')
    return (
      <span
        className="rounded-control bg-warn-bg px-2 py-0.5 text-meta font-medium text-warn"
        data-voice-engine-state="failed"
      >
        {view.failure?.code === 'cancelled' ? 'Cancelled' : 'Needs attention'}
      </span>
    );
  return (
    <span
      className="rounded-control bg-surface-2 px-2 py-0.5 text-meta font-medium text-faint"
      data-voice-engine-state={view.state}
    >
      {view.state === 'installing' ? 'Installing' : 'Not installed'}
    </span>
  );
}

interface VoiceModePanelProps {
  readonly view: VoiceEngineView;
  readonly talk?: Pick<TalkToTestProps, 'client' | 'createMic' | 'limitMs'> | undefined;
  readonly hear?: Omit<HearItProps, 'machine'> | undefined;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onInstall: () => void;
  readonly onRemove: () => void;
  readonly onCancel: () => void;
  /** The machine could not be reached while it was installing: the progress below would be stale. */
  readonly lost: boolean;
  readonly onRecheck: () => void;
  readonly onChoose: (pick: VoiceMachineEngine) => void;
  readonly onFetchStopWords: () => void;
  readonly reply: ReplyVoiceState;
  readonly source: ReplyVoiceSourceState;
  /** The machine's client, once it answered: what the rows kept in voice.yaml are read and saved through. */
  readonly client: VoiceEngineClient | null;
  readonly connection: DaemonConnection;
  readonly createClient: SpeedupClientFactory;
}

function VoiceModePanel({
  view,
  talk,
  hear,
  reply,
  source,
  client,
  connection,
  createClient,
  busy,
  error,
  onInstall,
  onRemove,
  onCancel,
  lost,
  onRecheck,
  onChoose,
  onFetchStopWords,
}: VoiceModePanelProps) {
  const device = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const percent = view.sizeBytes === 0 ? 0 : Math.min(100, Math.round((view.doneBytes / view.sizeBytes) * 100));
  const memory = speechMemory(view);
  return (
    <SettingGroup label="Voice mode">
      <TalkPointer />
      <FastVoiceRow
        busy={busy || reply.busy}
        engine={view}
        installEngine={onInstall}
        installReply={reply.install}
        reply={reply.view}
      />
      <SettingRow
        settingId="voice-mode-speech"
        name="Speech on this machine"
        hint={<StateChip view={view} />}
        wide
        dataAttributes={{ 'data-voice-engine': view.state }}
        explanation={
          <div className="flex min-w-0 flex-col gap-1">
            <p className="m-0">
              Voice mode listens and replies hands-free. Your voice goes only to {view.machine}, encrypted end to end,
              and is turned into words there.
            </p>
            <p className="m-0" data-voice-engine-memory={memory.of}>
              Installing downloads {megabytes(view.sizeBytes)} once, and {memory.words} only while you are talking: it
              lets go of it a minute after a call, and ten minutes after a dictation or a test.
            </p>
            {view.speaker !== undefined && (
              <p className="m-0" data-voice-engine-speaker-size="">
                That includes {megabytes(view.speaker.sizeBytes)} for the speaker recognition model, which keeps voice
                mode on your voice.
              </p>
            )}
            <EngineSmallPrint view={view} />
          </div>
        }
      >
        <div className="fy-vs-body">
          {view.choice !== undefined && view.state !== 'installing' && (
            <MachineEngineChoice choice={view.choice} busy={busy} onChoose={onChoose} />
          )}
          {view.state === 'installing' && lost && (
            <p role="alert" className="fy-vs-note" data-tone="warn" data-voice-engine-lost="">
              <AlertTriangle size={14} aria-hidden="true" className="mr-1 inline align-text-bottom" />
              Lost touch with {view.machine}. The download may still be going there.
            </p>
          )}
          {view.state === 'installing' && !lost && (
            <>
              <div
                role="progressbar"
                aria-label={`Downloading speech to ${view.machine}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="h-2 w-full max-w-[36rem] overflow-hidden rounded-control border border-border bg-surface-2"
                data-voice-engine-progress=""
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
            <p className="fy-vs-note" data-tone="ok" role="status" data-voice-engine-ready="">
              Installed on {view.machine}.
            </p>
          )}
          {view.state === 'ready' && view.runtime !== undefined && (
            // ONE quiet line (never green: nothing is wrong, whichever engine runs); the reason it is this engine is behind the (i).
            <p className="fy-vs-note" data-voice-runtime={view.runtime.kind}>
              {view.runtime.sentence}
            </p>
          )}
          {view.stopWords !== undefined && (
            <StopWordsNote
              machine={view.machine}
              stopWords={view.stopWords}
              busy={busy}
              lost={lost}
              onFetch={onFetchStopWords}
              onRecheck={onRecheck}
            />
          )}
          {view.state === 'failed' && view.failure !== undefined && (
            <p role="alert" className="fy-vs-note" data-tone="warn" data-voice-engine-failure={view.failure.code}>
              <AlertTriangle size={14} aria-hidden="true" className="mr-1 inline align-text-bottom" />
              {view.failure.sentence}
            </p>
          )}
          <div className="fy-vs-field">
            {view.state === 'installing' && lost && (
              <button type="button" className="kt-btn" data-voice-engine-recheck="" onClick={onRecheck}>
                Check again
              </button>
            )}
            {view.state === 'installing' && (
              <button type="button" className="kt-btn" data-voice-engine-cancel="" disabled={busy} onClick={onCancel}>
                <X size={14} aria-hidden="true" /> {busy ? 'Stopping…' : 'Cancel install'}
              </button>
            )}
            {(view.state === 'not_installed' || view.state === 'failed') && (
              <button type="button" className="kt-btn" data-variant="primary" disabled={busy} onClick={onInstall}>
                <Download size={14} aria-hidden="true" />{' '}
                {view.state === 'failed' ? 'Try again' : `Install on ${view.machine} (${megabytes(view.sizeBytes)})`}
              </button>
            )}
            {/* On the slow voice the one row on top switches both; this single button stays for the other engines (the one picked). */}
            {view.state === 'ready' && view.runtime?.upgradeBytes !== undefined && view.runtime.kind !== 'wasm' && (
              <button
                type="button"
                className="kt-btn"
                data-variant="primary"
                data-voice-upgrade=""
                disabled={busy}
                onClick={onInstall}
              >
                <Zap size={14} aria-hidden="true" />{' '}
                {switchLabel(view.runtime.kind, megabytes(view.runtime.upgradeBytes))}
              </button>
            )}
            {(view.state === 'ready' || (view.state === 'failed' && view.doneBytes > 0)) && (
              <AskBeforeRemove
                part="speech"
                what="speech"
                machine={view.machine}
                loss={`It cannot turn what you say into words until you install it again (${megabytes(view.sizeBytes)}).`}
                busy={busy}
                onRemove={onRemove}
              />
            )}
          </div>
          {error !== null && (
            <p role="alert" className="fy-vs-note" data-tone="warn">
              {error}
            </p>
          )}
        </div>
      </SettingRow>
      {view.state === 'ready' && <TalkToTest machine={view.machine} {...talk} />}
      <ReplyVoiceRow
        state={reply}
        speechReady={view.state === 'ready'}
        hear={hear}
        provider={source.lastInEffect ?? 'kokoro'}
      />
      <ReplyVoiceSourceRow
        state={source}
        machine={view.machine}
        connection={connection}
        createClient={createClient}
        speechReady={view.state === 'ready'}
        hear={hear}
      />
      <ReplySpeedRow
        client={client}
        elevenlabs={source.lastInEffect === 'elevenlabs'}
        slowEngine={reply.view?.runtime?.kind === 'wasm'}
        keepsUpTo={reply.view?.keepsUpTo}
        onDevice={device.settings.replyOnPhone}
      />
      <PauseRow />
      <ShortWordsRow client={client} />
      <SlotOutlet props={{}} registry={voiceModeSettingsRows} />
    </SettingGroup>
  );
}

const reason = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

export type VoiceEngineClientFactory = (connection: DaemonConnection) => Promise<VoiceEngineClient>;

/** The connected panel: reads the machine's state, and again every second for as long as it is installing. */
export function VoiceModeSettings({
  connection,
  createClient: injected,
  talk,
  hear,
  readWaitMs = VOICE_READ_WAIT_MS,
  away = false,
  backSignal = 0,
}: {
  readonly connection: DaemonConnection;
  /** How long the first read may take before the page says the machine did not answer (a suite shortens it). */
  readonly readWaitMs?: number | undefined;
  /** The machine is away (the page's own line says so): no loader turns, no wait runs out, and no Try again stands beside that line's way out. */
  readonly away?: boolean | undefined;
  /** Goes up on each step from away to back: what was read stays and is read again behind it; nothing read yet starts over. */
  readonly backSignal?: number | undefined;
  readonly createClient?: VoiceEngineClientFactory | undefined;
  /** A suite's own socket and microphone for Talk to test; the page uses the shell's client and the real microphone. */
  readonly talk?: Pick<TalkToTestProps, 'client' | 'createMic' | 'limitMs'> | undefined;
  /** A suite's own sound and socket for the reply voice's "Hear it". */
  readonly hear?: Omit<HearItProps, 'machine'> | undefined;
}) {
  const routed = useDaemonClient();
  const createClient = injected ?? routed;
  const [client, setClient] = useState<VoiceEngineClient | null>(null);
  const [view, setView] = useState<VoiceEngineView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reply = useReplyVoice(client);
  const source = useReplyVoiceSource(client);
  const awayNow = useRef(away);
  awayNow.current = away;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is only the key of Try again: a new number reads the machine once more.
  useEffect(() => {
    let current = true;
    setClient(null);
    setView(null);
    setError(null);
    // A machine that is away never answers: the wait ends in a sentence and a way to ask again, never in a wheel that turns for ever.
    const giveUp = setTimeout(() => {
      if (current && !awayNow.current) setError(NO_ANSWER_WORDS);
    }, readWaitMs);
    void createClient(connection)
      .then(async next => {
        const read = await readVoiceEngine(next);
        if (!current) return;
        clearTimeout(giveUp);
        setClient(next);
        setView(read);
        setError(now => (now === NO_ANSWER_WORDS ? null : now));
      })
      .catch(cause => {
        if (!current) return;
        clearTimeout(giveUp);
        setError(`This browser could not read the speech engine: ${reason(cause)}`);
      });
    return () => {
      current = false;
      clearTimeout(giveUp);
    };
  }, [connection, createClient, attempt, readWaitMs]);

  // The machine is back after being away: what was read stays on screen and is read again BEHIND it (a failed re-read leaves it);
  // nothing read yet starts over under the loader.
  const seenBack = useRef(backSignal);
  useEffect(() => {
    if (backSignal === seenBack.current) return;
    seenBack.current = backSignal;
    if (client === null || view === null) setAttempt(n => n + 1);
    else void readVoiceEngine(client).then(setView, () => undefined);
  }, [backSignal, client, view]);

  // Talk's "Open voice settings" lands here with the row's id in the address: the row is drawn once the machine answered, then focused.
  const drawn = view !== null || error !== null;
  useEffect(() => {
    if (!drawn) return;
    const wanted = globalThis.location?.hash.slice(1) ?? '';
    if (wanted === '') return;
    document.getElementById(wanted)?.focus();
  }, [drawn]);

  // The held line of this panel's own pick: dropped ONLY when voice.yaml was read and no longer waits (any other error stays).
  const heldLine = useRef<string | null>(null);
  const dropHeld = useCallback(() => {
    const held = heldLine.current;
    heldLine.current = null;
    if (held !== null) setError(now => (now === held ? null : now));
  }, []);
  useEngineFileWatch(client, setView, dropHeld);

  const { lost, recheck } = useInstallPoll({
    client,
    installing: view !== null && downloads(view),
    waits: downloads,
    read: readVoiceEngine,
    apply: setView,
  });

  const act = useCallback(
    async (work: (active: VoiceEngineClient) => Promise<VoiceEngineView>) => {
      if (client === null) return;
      setBusy(true);
      setError(null);
      heldLine.current = null;
      try {
        setView(await work(client));
      } catch (cause) {
        heldLine.current = cause instanceof HeldPick ? reason(cause) : null;
        setError(reason(cause));
      } finally {
        setBusy(false);
      }
    },
    [client],
  );

  if (view === null) return <VoiceModeUnread error={error} away={away} onRetry={() => setAttempt(n => n + 1)} />;
  return (
    <VoiceModePanel
      view={view}
      talk={talk}
      hear={hear}
      reply={reply}
      source={source}
      client={client}
      connection={connection}
      createClient={createClient as SpeedupClientFactory}
      busy={busy}
      error={error}
      onInstall={() => void act(installVoiceEngine)}
      onRemove={() => void act(removeVoiceEngine)}
      onCancel={() => void act(cancelVoiceEngine)}
      lost={lost}
      onRecheck={recheck}
      onFetchStopWords={() => void act(fetchStopWords)}
      onChoose={pick =>
        void act(async active => {
          await saveMachineEngine(active, pick);
          return await readVoiceEngine(active);
        })
      }
    />
  );
}

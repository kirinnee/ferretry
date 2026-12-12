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
import { AlertTriangle, Check, Download, Trash2, X, Zap } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { VoiceEngineView, VoiceGoogleChoice } from '../../../contract/index.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { type DaemonConnection, SettingGroup, SettingRow, SettingSwitch } from '../../shell-voice.ts';
import { useDaemonClient } from '../../lib/voice-store.tsx';
import { KEEP_ON_PHONE_BROWSER, KEEP_ON_PHONE_NONE, KEEP_ON_PHONE_PRIVATE } from './voice-engine-choice.tsx';
import { usePhoneListens } from './phone-listens.ts';
import { SlotOutlet, voiceModeSettingsRows } from '../../lib/voice-mode/slots.tsx';
import { MachineEngineChoice, saveMachineEngine } from './machine-engine-choice.tsx';
import { ReplyVoiceSourceRow, type ReplyVoiceSourceState, useReplyVoiceSource } from './elevenlabs-voice.tsx';
import { type HearItProps, ReplyVoiceRow, type ReplyVoiceState, useReplyVoice } from './reply-voice.tsx';
import type { SpeedupClientFactory } from '../speedups/key-row.tsx';
import { TalkToTest, type TalkToTestProps } from './talk-to-test.tsx';
import {
  cancelVoiceEngine,
  installVoiceEngine,
  readVoiceEngine,
  removeVoiceEngine,
  type VoiceEngineClient,
} from './voice-engine-api.ts';
import { useInstallPoll } from './use-install-poll.ts';
import './voice-settings.css';

/** Megabytes as people count them (1,000,000 bytes), the way the download size is quoted. */
const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000).toLocaleString('en-US')} MB`;

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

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
  readonly onChoose: (pick: VoiceGoogleChoice) => void;
  readonly reply: ReplyVoiceState;
  readonly source: ReplyVoiceSourceState;
  readonly connection: DaemonConnection;
  readonly createClient: SpeedupClientFactory;
}

/**
 * "Keep voice mode's audio on this phone": this device's choice, so it lives in this browser and nowhere else. On, voice
 * mode runs on this device's own speech engine and voice and never asks the machine (the machine is the default, and the
 * phone is otherwise only the fallback when it cannot be reached).
 */
function KeepOnPhoneRow() {
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const listens = usePhoneListens();
  return (
    <SettingRow
      settingId="voice-mode-on-phone"
      name="Keep audio on this phone"
      hint="Voice mode uses this phone's own speech"
      dataAttributes={{ 'data-voice-phone-listens': listens }}
      explanation={
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0">
            Off, voice mode listens and speaks on your machine, which is faster and uses bigger models.
          </p>
          <p className="m-0" data-voice-keep-on-phone-promise={listens}>
            {listens === 'own'
              ? KEEP_ON_PHONE_PRIVATE
              : listens === 'browser'
                ? KEEP_ON_PHONE_BROWSER
                : KEEP_ON_PHONE_NONE}
          </p>
        </div>
      }
      control={labelId => (
        <SettingSwitch
          checked={settings.voiceModeOnPhone}
          labelledBy={labelId}
          onChange={voiceModeOnPhone => update({ voiceModeOnPhone })}
        />
      )}
    />
  );
}

/** The one pointer to where voice mode starts: the Talk button under any chat's message box. */
function TalkPointer() {
  return (
    <li className="fy-vs-body">
      <p className="fy-vs-note text-fg" data-voice-talk-pointer="">
        Start voice mode with the Talk button under any chat's message box.
      </p>
    </li>
  );
}

function VoiceModePanel({
  view,
  talk,
  hear,
  reply,
  source,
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
}: VoiceModePanelProps) {
  const percent = view.sizeBytes === 0 ? 0 : Math.min(100, Math.round((view.doneBytes / view.sizeBytes) * 100));
  return (
    <SettingGroup label="Voice mode">
      <TalkPointer />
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
            <p
              className="m-0"
              data-voice-engine-memory={view.choice?.selected === 'google-small' ? 'small' : 'default'}
            >
              Installing downloads {megabytes(view.sizeBytes)} once, and{' '}
              {view.choice?.selected === 'google-small'
                ? 'its transcriber measured about 440 MiB of memory (voice detection runs beside it and is not in that figure)'
                : 'uses up to about 1.8 GB of memory'}{' '}
              only while you are talking: it lets go of it after 10 idle minutes.
            </p>
          </div>
        }
      >
        <div className="fy-vs-body">
          <p className="fy-vs-note text-fg">{view.label}</p>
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
                Downloading to {view.machine}: {megabytes(view.doneBytes)} of {megabytes(view.sizeBytes)}.
              </p>
            </>
          )}
          {view.state === 'ready' && (
            <p className="fy-vs-note" data-tone="ok" role="status" data-voice-engine-ready="">
              {view.selfTest === undefined
                ? `Installed on ${view.machine}.`
                : `Installed on ${view.machine}. It loaded in ${seconds(view.selfTest.loadMs)} on its last start.`}
            </p>
          )}
          {view.state === 'ready' && view.runtime !== undefined && (
            <p
              className="fy-vs-note"
              data-tone={view.runtime.kind !== 'wasm' ? 'ok' : undefined}
              data-voice-runtime={view.runtime.kind}
            >
              {view.runtime.kind !== 'wasm' && (
                <Zap size={14} aria-hidden="true" className="mr-1 inline align-text-bottom" />
              )}
              {view.runtime.sentence}
            </p>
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
            {view.state === 'ready' && view.runtime?.upgradeBytes !== undefined && (
              <button
                type="button"
                className="kt-btn"
                data-variant="primary"
                data-voice-upgrade=""
                disabled={busy}
                onClick={onInstall}
              >
                <Zap size={14} aria-hidden="true" /> Switch to the fast engine ({megabytes(view.runtime.upgradeBytes)})
              </button>
            )}
            {(view.state === 'ready' || (view.state === 'failed' && view.doneBytes > 0)) && (
              <button type="button" className="kt-btn" disabled={busy} onClick={onRemove}>
                <Trash2 size={14} aria-hidden="true" /> Remove from {view.machine}
              </button>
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
        provider={source.pending === null ? source.choice.provider : 'kokoro'}
      />
      <ReplyVoiceSourceRow
        state={source}
        machine={view.machine}
        connection={connection}
        createClient={createClient}
        speechReady={view.state === 'ready'}
        hear={hear}
      />
      <KeepOnPhoneRow />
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
}: {
  readonly connection: DaemonConnection;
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
  const reply = useReplyVoice(client);
  const source = useReplyVoiceSource(client);

  useEffect(() => {
    let current = true;
    setClient(null);
    setView(null);
    void createClient(connection)
      .then(async next => {
        const read = await readVoiceEngine(next);
        if (!current) return;
        setClient(next);
        setView(read);
      })
      .catch(cause => {
        if (current) setError(`This browser could not read the speech engine: ${reason(cause)}`);
      });
    return () => {
      current = false;
    };
  }, [connection, createClient]);

  // Talk's "Open voice settings" lands here with the row's id in the address: the row is drawn once the machine answered, then focused.
  const drawn = view !== null || error !== null;
  useEffect(() => {
    if (!drawn) return;
    const wanted = globalThis.location?.hash.slice(1) ?? '';
    if (wanted === '') return;
    document.getElementById(wanted)?.focus();
  }, [drawn]);

  const { lost, recheck } = useInstallPoll({
    client,
    installing: view?.state === 'installing',
    read: readVoiceEngine,
    apply: setView,
  });

  const act = useCallback(
    async (work: (active: VoiceEngineClient) => Promise<VoiceEngineView>) => {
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

  if (view === null)
    return error === null ? null : (
      <SettingGroup label="Voice mode">
        <TalkPointer />
        <li className="fy-vs-body">
          <p role="alert" className="fy-vs-note" data-tone="warn">
            {error}
          </p>
        </li>
        <KeepOnPhoneRow />
        <SlotOutlet props={{}} registry={voiceModeSettingsRows} />
      </SettingGroup>
    );
  return (
    <VoiceModePanel
      view={view}
      talk={talk}
      hear={hear}
      reply={reply}
      source={source}
      connection={connection}
      createClient={createClient as SpeedupClientFactory}
      busy={busy}
      error={error}
      onInstall={() => void act(installVoiceEngine)}
      onRemove={() => void act(removeVoiceEngine)}
      onCancel={() => void act(cancelVoiceEngine)}
      lost={lost}
      onRecheck={recheck}
      onChoose={pick =>
        void act(async active => {
          await saveMachineEngine(active, pick);
          return await readVoiceEngine(active);
        })
      }
    />
  );
}

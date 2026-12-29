/**
 * The sentence above the composer when the machine has no speech yet, with the way out: one button that installs it, the
 * same install Settings › Voice › Voice mode uses (`voice-engine-api.ts`), and the progress the machine reports. When it is
 * ready, `onReady` starts voice mode by itself (Talk started the install, r11 D2). A person who got here from a lost stream presses
 * the install button; Talk's own press starts the install without one.
 */
import { Download } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { VoiceEngineView } from '../../contract/index.ts';
import { WAITS_FOR_MEMORY } from '../features/settings/install-words.ts';
import { installVoiceEngine, readVoiceEngine } from '../features/settings/voice-engine-api.ts';
import type { SpeechOffer } from '../lib/voice-mode/voice-mode-store.ts';
import { apiClientOver, type VoicePluginClient } from '../shell-voice.ts';

const POLL_MS = 1_000;
const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000).toLocaleString('en-US')} MB`;
const reason = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** `lost`: the machine stopped answering while it installed, so whether speech is there is not known. */
type Phase = 'offer' | 'installing' | 'ready' | 'failed' | 'lost';

export interface SpeechInstallNoticeProps {
  readonly client: VoicePluginClient;
  readonly offer: SpeechOffer;
  /** Why voice mode did not start: the sentence the person reads first. */
  readonly sentence: string;
  readonly onDismiss: () => void;
  /** Speech is ready on the machine: start listening (called once). */
  readonly onReady?: () => void;
  /** Whether ready speech will start voice mode here (not when the person has moved on); absent, it will. */
  readonly startsItself?: () => boolean;
  /** A control beside Install and Dismiss (the jump to Settings, when nothing can run voice mode as it is). */
  readonly extra?: ReactNode;
}

export function SpeechInstallNotice({
  client,
  offer,
  sentence,
  onDismiss,
  onReady,
  startsItself,
  extra,
}: SpeechInstallNoticeProps) {
  const api = useMemo(() => apiClientOver(client), [client]);
  const [phase, setPhase] = useState<Phase>(offer.installing ? 'installing' : 'offer');
  const [bytes, setBytes] = useState({ done: 0, size: offer.sizeBytes, waiting: false });
  const [error, setError] = useState<string | null>(null);
  const settle = useCallback(
    (view: VoiceEngineView): void => {
      setBytes({ done: view.doneBytes, size: view.sizeBytes, waiting: view.waiting === true });
      if (view.state === 'ready') setPhase('ready');
      else if (view.state === 'installing') setPhase('installing');
      else {
        setPhase('failed');
        setError(view.failure?.sentence ?? `The install did not finish on ${offer.machine}.`);
      }
    },
    [offer.machine],
  );
  // Ready: voice mode starts by itself, once.
  const started = useRef(false);
  useEffect(() => {
    if (phase !== 'ready' || started.current) return;
    started.current = true;
    onReady?.();
  }, [phase, onReady]);
  const install = async (): Promise<void> => {
    setError(null);
    setPhase('installing');
    try {
      settle(await installVoiceEngine(api));
    } catch (cause) {
      setPhase('failed');
      setError(reason(cause));
    }
  };
  useEffect(() => {
    if (phase !== 'installing') return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One read a second until the machine stops saying "installing" (the effect ends then, with the phase it set).
    const poll = (): void => {
      timer = setTimeout(() => {
        void readVoiceEngine(api).then(
          view => {
            if (!live) return;
            settle(view);
            if (view.state === 'installing') poll();
          },
          cause => {
            if (!live) return;
            setPhase('lost');
            setError(reason(cause));
          },
        );
      }, POLL_MS);
    };
    poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [phase, api, settle]);
  const percent = bytes.size === 0 ? 0 : Math.min(100, Math.round((bytes.done / bytes.size) * 100));
  return (
    <div className="fy-voice-mode-notice fy-voice-mode-notice--offer" data-voice-mode-notice="" role="alert">
      <span>
        {phase === 'ready'
          ? `Speech is ready on ${offer.machine}. ${startsItself?.() === false ? 'Press Talk to start.' : 'Starting voice mode…'}`
          : phase === 'installing'
            ? bytes.waiting
              ? WAITS_FOR_MEMORY
              : `Installing speech on ${offer.machine}: ${megabytes(bytes.done)} of ${megabytes(bytes.size)}.`
            : phase === 'failed'
              ? `Speech is not installed on ${offer.machine}.`
              : phase === 'lost'
                ? `${offer.machine} stopped answering while speech was installing.`
                : sentence}
      </span>
      {phase === 'installing' && (
        <div
          aria-label={`Installing speech on ${offer.machine}`}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={percent}
          className="fy-voice-mode-notice__bar"
          data-voice-install-progress=""
          role="progressbar"
        >
          <div style={{ width: `${percent}%` }} />
        </div>
      )}
      {error !== null && <span data-voice-install-error="">{error}</span>}
      <div className="fy-voice-mode-notice__actions">
        {(phase === 'offer' || phase === 'failed' || phase === 'lost') && (
          <button
            className="kt-btn kt-btn--sm"
            data-variant="primary"
            data-voice-install=""
            onClick={() => void install()}
            type="button"
          >
            <Download aria-hidden="true" size={14} />{' '}
            {phase === 'offer' ? `Install speech (${megabytes(offer.sizeBytes)}) on ${offer.machine}` : 'Try again'}
          </button>
        )}
        {extra}
        <button className="kt-btn kt-btn--sm" onClick={onDismiss} type="button">
          Dismiss
        </button>
      </div>
    </div>
  );
}

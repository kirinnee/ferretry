/**
 * The microphone control: a self-contained bundle that hands a composer a mic
 * BUTTON and a non-modal dictation PANEL, without the composer learning anything
 * about speech.
 *
 * TAP, NOT HOLD. A single tap opens `DictationSheet` and starts recording, but
 * the panel deliberately does not trap focus or block the composer: the reader
 * can keep typing, hide the panel without cancelling, and bring it back with the
 * same mic button. Push-to-talk is still available through the reader's chord
 * (`hooks/use-dictation-shortcut.ts`), which this bundle wires to the same state
 * machine so a held key opens the panel as well as the microphone.
 *
 * WHY A HOOK THAT RETURNS NODES. The button belongs in the composer's action
 * column while the panel is fixed outside its layout; they are one state
 * machine. So `useDictationBundle` owns the state once and hands back both
 * nodes, and the host drops them wherever it likes. `DictationControl` is the
 * simple wrapper for mounting them together.
 *
 * THE ONE OUTPUT IS THE DRAFT, AND ONLY ON INSERT. By default, on Stop `useDictation` transcribes once,
 * cleans up once, and parks the result as a review: the panel turns into a mini box and the draft is
 * untouched. Insert calls `onDraft` exactly once with the complete next draft placed at the caret
 * as it is THEN; Discard drops the take. This bundle forwards `draft`/`selectionRef`, adapts the
 * result to the host's `onDraftChange`, closes the panel once the insertion lands, and reopens a
 * hidden panel when a take arrives so a finished transcript is never stranded.
 *
 * "INSERT STRAIGHT AWAY" (`settings.afterDictation`, a per-device choice) skips the wait: a clean take
 * goes through that same Insert path as soon as it is ready, the panel closes, and an "Inserted · Undo"
 * note (`dictation-inserted-toast.tsx`) offers one-step Undo. A failed clean-up or an empty result is
 * still parked in the panel with its reason. Push-to-talk follows the same setting.
 *
 * UNAVAILABLE IS VISIBLE. A browser without recognition still gets the mic
 * control; tapping it opens the same panel with an actionable "unavailable
 * here" reason. Hiding the control would make feature detection look like a
 * broken click path, especially on Firefox and an installed iOS PWA.
 *
 * WHAT CHANGED FROM kteam (`ui/src/components/DictationControl.tsx`): every
 * daemon-derived input is a parameter rather than a module singleton (see
 * `hooks/use-dictation.ts`). The engine — Parakeet on this device or the
 * browser's own recognition — is the person's choice in Settings › Voice; this
 * bundle only says which one is listening.
 */

import type { IFyApiClient } from '../shell-voice.ts';
import { Mic } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMachineVoiceEngine } from '../features/fleet/setup/voice-default.ts';
import {
  type DictationShortcutBinding,
  dictationShortcutAria,
  dictationShortcutLabel,
} from '../features/settings/dictation-shortcut.ts';
import { useMachineVoiceCleanup } from '../features/settings/use-machine-voice-cleanup.ts';
import {
  type DictationAutoInsertion,
  type DictationDraftResult,
  type DictationHandle,
  type DictationPhase,
  useDictation,
  useMachineVoice,
} from '../hooks/use-dictation.ts';
import { useDefaultContext } from '../hooks/use-default-context.ts';
import { browserShortcutHost, type ShortcutHost, useDictationShortcut } from '../hooks/use-dictation-shortcut.ts';
import { MovingHost } from './moving-host.tsx';
import { cn, usePageCovered, usePageStripPlace } from '../shell-voice.ts';
import type { DaemonConnection } from '../shell-voice.ts';
import { useDictationDebugSnapshot, useOnDeviceVoices, useSttSettingsStore } from '../lib/voice-store.tsx';
import type { BrowserRecognitionProvider } from '../lib/stt/browser-recognition.ts';
import type { SelectionLike } from '../lib/stt/draft.ts';
import type { MicMeterPort } from '../lib/stt/level-monitor.ts';
import { effectiveEngine } from '../lib/stt/engine-defaults.ts';
import { holdTake, stopOtherTake } from '../lib/stt/one-take.ts';
import type { RemoteEnhancementFetch } from '../lib/stt/remote-enhancement.ts';
import { isRemoteEnhancementProvider, type SttSettings } from '../lib/stt/stt-settings.ts';
import { Button } from '../shell-voice.ts';
import { LighterLine, lighterVoiceOf } from './lighter-offer.tsx';
import { DictationDebugSheet } from './dictation-debug-sheet.tsx';
import { DictationInsertedToast } from './dictation-inserted-toast.tsx';
import { DictationSheet, type DictationStage, dictationStage, soundOf } from './dictation-sheet.tsx';
import type { InputWaveformRuntime } from './input-waveform.tsx';

/** The on-device engine "Use Parakeet and record again" switches to (Parakeet 110M, `engine-defaults.ts`). */
const DEFAULT_ENGINE = 'parakeet-tdt-110m';

export interface DictationControlProps {
  /** The paired daemon this dictation belongs to. */
  readonly daemon: DaemonConnection;
  /** Only used to mine enhancement vocabulary. Dictation works without it. */
  readonly sessionId?: string;
  /** This daemon's own client, for that vocabulary read. */
  readonly api?: Pick<IFyApiClient, 'history'>;
  /** The conversation this page already shows, oldest first; read instead of fetching history when given. */
  readonly readConversation?: () => readonly string[];
  /** The host's own way to keep words for the box that began a take when that box goes away mid-take (`ComposerDraftBinding.keepWords`). */
  readonly keepWords?: (words: string) => void;
  /**
   * The live draft. Passed straight to the hook, which reads it at INSERT time
   * so text typed during the flow is preserved and the transcript lands at the
   * current caret.
   */
  readonly draft: string;
  /**
   * The composer's textarea, for the caret. Without it the transcript is
   * appended at the end — the right fallback, not an error.
   */
  readonly selectionRef?: { readonly current: SelectionLike | null };
  /**
   * Receives the COMPLETE next draft plus where the caret should sit. Called
   * exactly once, when the person presses Insert on the reviewed transcript.
   */
  onDraftChange(result: DictationDraftResult): void;
  readonly settings: SttSettings;
  /** Browser feature/runtime seam; production feature-detects the ambient page. */
  readonly recognition?: BrowserRecognitionProvider;
  /** The meter-only microphone browser voice listens through; the page's own when omitted, `null` for none. */
  readonly meter?: MicMeterPort | null;
  readonly enhancementFetch?: RemoteEnhancementFetch;
  /**
   * The keyboard and visibility surfaces push-to-talk listens to. `null` (the
   * default) leaves the chord unbound, which is what a static render wants.
   */
  readonly shortcutHost?: ShortcutHost | null;
  /**
   * The composer element the chord is allowed to fire from. Retained panes are
   * marked `aria-hidden`, so only the visible one can start a microphone.
   */
  readonly composerRef?: { current: HTMLElement | null };
  readonly disabled?: boolean;
  /**
   * `compact` keeps the 44px square icon-only, for the mobile action column.
   * `full` shows the word too, for the desktop action row.
   */
  readonly layout?: 'compact' | 'full';
  readonly className?: string;
  /** Injected by tests and the visual harness. */
  readonly waveformRuntime?: (canvas: HTMLCanvasElement) => InputWaveformRuntime | null;
  /** The elapsed clock's source and cadence. Injected by tests. */
  readonly now?: () => number;
  readonly clockIntervalMs?: number;
}

/**
 * A mic-button press starts a NEW utterance only when there is no flow to
 * resume. This is the safety edge that makes hiding the panel non-destructive:
 * recording, transcription, empty and error states all reopen in place.
 *
 * kteam also consulted a live-caption buffer here. That buffer came from the
 * rolling on-device preview, which is not ported, so the remaining three facts
 * decide it.
 */
export function dictationTriggerStartsFresh(input: {
  phase: DictationPhase;
  hasError: boolean;
  wasCapturing: boolean;
}): boolean {
  return input.phase === 'idle' && !input.hasError && !input.wasCapturing;
}

export interface DictationBundle {
  /** False when this browser cannot record, or dictation is switched off. */
  readonly supported: boolean;
  /** The 44px mic button; unsupported browsers use it to show the reason. */
  readonly control: ReactNode;
  /**
   * The dictation panel. Always returned (it renders nothing while closed) so
   * the host can drop it in one place regardless of layout.
   */
  readonly sheet: ReactNode;
  /**
   * The capture handle, wrapped so `start()` opens the panel too — a push-to-talk
   * chord begins dictation AND makes the panel visible.
   */
  readonly handle: DictationHandle;
  /** The same persisted binding printed in the mic tooltip. */
  readonly shortcut: DictationShortcutBinding;
  /** The visible panel stage, exposed for the host and for tests. */
  readonly stage: DictationStage;
}

function useDictationBundle(props: DictationControlProps): DictationBundle {
  const {
    draft,
    onDraftChange,
    settings: deviceSettings,
    disabled,
    layout = 'compact',
    className,
    composerRef,
    now = () => performance.now(),
    clockIntervalMs = 250,
  } = props;
  // A device that has not picked an engine dictates with its machine's default (voice.yaml), if it names
  // one, and otherwise with the default for a phone or a computer (`lib/stt/engine-defaults.ts`).
  const machineEngine = useMachineVoiceEngine(deviceSettings.engine === null ? props.daemon : undefined);
  const voices = useOnDeviceVoices();
  const defaults = useDefaultContext(voices, deviceSettings);
  const voiceCleanup = useMachineVoiceCleanup(
    isRemoteEnhancementProvider(deviceSettings.enhancementProvider) ? props.daemon : undefined,
  ).cleanup;
  const settings = useMemo(
    () =>
      deviceSettings.engine === null
        ? { ...deviceSettings, engine: effectiveEngine(null, machineEngine, defaults) }
        : deviceSettings,
    [deviceSettings, machineEngine, defaults],
  );
  // The line that offers the lighter model, drawn under a finished take (`lighter-offer.tsx`).
  const lighterVoice = lighterVoiceOf(voices, deviceSettings, machineEngine, defaults);

  const [open, setOpen] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [wasCapturing, setWasCapturing] = useState(false);
  /** This computer would listen and the person has not said yes to it here: the panel says so and the microphone stays closed. */
  const [asking, setAsking] = useState(false);
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  const [retryOnDefault, setRetryOnParakeet] = useState(false);
  const [autoInserted, setAutoInserted] = useState<DictationAutoInsertion | null>(null);
  const dismissInserted = useCallback(() => setAutoInserted(null), []);
  const sttStore = useSttSettingsStore();
  const debug = useDictationDebugSnapshot();
  const startedAt = useRef(0);
  const nowRef = useRef(now);
  nowRef.current = now;
  const effectiveDisabled = Boolean(disabled || !settings.enabled);
  const ambientShortcutHost = useMemo(
    () =>
      typeof window === 'undefined' || typeof document === 'undefined' ? null : browserShortcutHost(window, document),
    [],
  );
  // Explicit null keeps static renders unbound; omission mounts the real host.
  const shortcutHost = props.shortcutHost === undefined ? ambientShortcutHost : props.shortcutHost;

  /**
   * Panel-only UI reset. The hook already returns itself to idle after a
   * successful insertion, so this just tears down the visible flow without
   * touching a capture that is no longer running.
   */
  const closePanel = useCallback(() => {
    setOpen(false);
    setElapsedMs(0);
    setWasCapturing(false);
    setAsking(false);
  }, []);

  useEffect(() => {
    if (effectiveDisabled) closePanel();
  }, [closePanel, effectiveDisabled]);

  // The mic is the one caller that opts in to the machine's transcriber (for a device with no fitting engine).
  const machine = useMachineVoice(props.daemon.daemonName);
  const dictation = useDictation({
    daemon: props.daemon,
    machine,
    ...(props.sessionId === undefined ? {} : { sessionId: props.sessionId }),
    ...(props.api === undefined ? {} : { api: props.api }),
    ...(props.readConversation === undefined ? {} : { readConversation: props.readConversation }),
    ...(props.keepWords === undefined ? {} : { keepWords: props.keepWords }),
    draft,
    ...(props.selectionRef === undefined ? {} : { selectionRef: props.selectionRef }),
    settings,
    voiceCleanup,
    ...(props.recognition === undefined ? {} : { recognition: props.recognition }),
    ...(props.meter === undefined ? {} : { meter: props.meter }),
    ...(props.enhancementFetch === undefined ? {} : { enhancementFetch: props.enhancementFetch }),
    disabled: effectiveDisabled,
    onDraft: result => {
      // The single, final output: Insert on the review box, or the automatic insert it stands in for.
      onDraftChange(result);
      closePanel();
    },
    onAutoInserted: setAutoInserted,
  });

  const phase = dictation.phase;
  const visibleError = dictation.error;
  const hasError = visibleError !== null;

  // Once a capturing phase has been passed through, a return to idle with no
  // insertion is a too-short clip — a dead end worth naming ("didn't catch
  // that"), not the fresh-open state.
  useEffect(() => {
    if (phase === 'requesting' || phase === 'recording' || phase === 'transcribing') setWasCapturing(true);
  }, [phase]);

  // A take that lands while the panel is hidden brings it back: the transcript is waiting on a decision.
  useEffect(() => {
    if (phase === 'review') setOpen(true);
  }, [phase]);

  // The elapsed clock runs only while the microphone is open, and is cleared the
  // moment recording ends. 250 ms is smooth enough for an m:ss readout and cheap.
  useEffect(() => {
    if (phase !== 'recording') return;
    const tick = (): void => setElapsedMs(Math.max(0, nowRef.current() - startedAt.current));
    tick();
    const timer = setInterval(tick, Math.max(1, clockIntervalMs));
    return () => clearInterval(timer);
  }, [clockIntervalMs, phase]);

  const reset = useCallback(() => {
    dictation.cancel();
    closePanel();
  }, [closePanel, dictation]);

  const startTake = useCallback(() => {
    setAsking(false);
    setElapsedMs(0);
    setWasCapturing(false);
    setAutoInserted(null);
    startedAt.current = nowRef.current();
    dictation.dismissError();
    dictation.start();
  }, [dictation]);

  // Every road to a take begins here (the button, push-to-talk, try again, another engine), so none can open the microphone unasked.
  // A yes is for ONE computer, by its id: another one asks again, and one whose id the page does not know asks every time.
  const computer = machine?.daemon;
  const mustAsk =
    dictation.dictatingOn !== null && (computer === undefined || !settings.dictateOnComputers.includes(computer));
  /** False when it only asked: no take was begun. */
  const beginRecording = useCallback((): boolean => {
    if (mustAsk) setAsking(true);
    else startTake();
    return !mustAsk;
  }, [mustAsk, startTake]);

  const agree = useCallback(() => {
    if (computer !== undefined) sttStore?.agreeToComputer(computer);
    startTake();
  }, [computer, startTake, sttStore]);

  // The question is about the computer: when it would no longer listen (an engine that fits was chosen meanwhile), it goes.
  useEffect(() => {
    if (asking && !mustAsk) closePanel();
  }, [asking, closePanel, mustAsk]);

  // The inline engine switch: the store write re-renders with the new engine, and only then does the take restart.
  useEffect(() => {
    if (!retryOnDefault || settings.engine !== DEFAULT_ENGINE) return;
    setRetryOnParakeet(false);
    beginRecording();
  }, [beginRecording, retryOnDefault, settings.engine]);

  const switchToDefaultEngine = useCallback(() => {
    if (sttStore === null) return;
    setRetryOnParakeet(true);
    sttStore.update({ engine: DEFAULT_ENGINE });
  }, [sttStore]);

  // While its microphone is open, or its words are being written, this control says so, so another box on the page stops this take instead of beginning a second.
  const owner = useRef({}).current;
  const stopTake = useRef(dictation.stop);
  stopTake.current = dictation.stop;
  const listening = phase === 'requesting' || phase === 'recording' || phase === 'transcribing';
  useLayoutEffect(
    () => (listening ? holdTake({ owner, stop: () => stopTake.current() }) : undefined),
    [listening, owner],
  );
  /**
   * False when nothing was begun here: the press only ended the take of another box, or only put the question. A push-to-talk key must
   * know it, or it would take the yes that follows for its own take and end it.
   */
  const openAndRecord = useCallback((): boolean => {
    if (effectiveDisabled) return true;
    if (stopOtherTake(owner)) return false;
    setOpen(true);
    return dictationTriggerStartsFresh({ phase, hasError, wasCapturing }) ? beginRecording() : true;
  }, [beginRecording, effectiveDisabled, hasError, owner, phase, wasCapturing]);

  const dismissPanel = useCallback(() => {
    // Hiding is intentionally not cancellation. The recorder and the elapsed
    // clock continue; the mic button reopens this exact flow.
    setOpen(false);
  }, []);

  const stage = dictationStage({ phase, hasError, wasCapturing, asking });
  // The question is about the take to come; everything else in the panel is about the one in hand.
  const listener = asking ? { engine: dictation.engine, computer: dictation.dictatingOn } : dictation.heardBy;
  const flowActive = !dictationTriggerStartsFresh({ phase, hasError, wasCapturing });
  const enabled = settings.enabled;
  // The page of this box lies under an overlay: the box is out of sight and out of reach, so a flow that goes on is drawn over the overlay,
  // also when its panel was hidden before. The microphone never runs unseen.
  const covered = usePageCovered();
  const stripPlace = usePageStripPlace();
  const away = covered && stripPlace !== null;

  // Wrap `start()` so a push-to-talk chord opens the panel before delegating to
  // the real capture start; the rest of the handle contract is preserved.
  const handle: DictationHandle = { ...dictation, start: openAndRecord };

  const shortcutComposerRef = useRef<HTMLElement | null>(null);
  useDictationShortcut({
    binding: settings.shortcut,
    handle: { phase, start: openAndRecord, stop: dictation.stop },
    composerRef: composerRef ?? shortcutComposerRef,
    host: shortcutHost,
    disabled: effectiveDisabled || !dictation.supported,
  });

  const control = enabled ? (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn('min-h-[44px] min-w-[44px] select-none px-2', dictation.recording && 'text-err', className)}
      disabled={effectiveDisabled}
      aria-expanded={open}
      aria-pressed={dictation.recording}
      aria-keyshortcuts={dictationShortcutAria(settings.shortcut)}
      aria-label={
        flowActive
          ? 'Show dictation recorder'
          : dictation.supported
            ? 'Dictate a message'
            : 'Dictation unavailable in this browser'
      }
      title={
        flowActive
          ? 'Show the active dictation recorder'
          : dictation.supported
            ? `Dictate — ${dictationShortcutLabel(settings.shortcut)}. ${soundOf(dictation.engine, dictation.dictatingOn).tip}; ${
                settings.afterDictation === 'insert'
                  ? 'the text goes into your draft when it is ready, with Undo'
                  : 'you review the text before it reaches your draft'
              }.`
            : 'Dictation is unavailable here. Open this control for the browser-specific reason.'
      }
      onClick={openAndRecord}
    >
      <Mic size={18} aria-hidden="true" />
      {layout === 'full' ? <span className="ml-1 text-ui">Dictate</span> : null}
    </Button>
  ) : null;

  const debugRecord =
    debug.enabled && dictation.review?.debugId !== undefined
      ? debug.records.find(record => record.id === dictation.review?.debugId)
      : undefined;

  const sheet = enabled ? (
    <>
      <DictationSheet
        open={open || (away && flowActive)}
        {...(away ? { elsewhere: true } : {})}
        stage={stage}
        elapsedMs={elapsedMs}
        liveText={dictation.liveText}
        liveInterim={dictation.liveInterim}
        livePaused={dictation.livePaused}
        inputMonitor={dictation.inputMonitor}
        engine={listener.engine}
        computer={listener.computer}
        onAgree={agree}
        lighter={
          lighterVoice === null || sttStore === null ? null : (
            <LighterLine voice={lighterVoice} onNotNow={() => sttStore.update({ lighterNotNow: true })} />
          )
        }
        {...(props.waveformRuntime ? { waveformRuntime: props.waveformRuntime } : {})}
        {...(visibleError?.code ? { errorCode: visibleError.code } : {})}
        {...(visibleError?.message ? { errorMessage: visibleError.message } : {})}
        review={dictation.review}
        insertsDirectly={settings.afterDictation === 'insert'}
        {...(debugRecord === undefined ? {} : { onDetails: () => setDetailsFor(debugRecord.id) })}
        onDismiss={dismissPanel}
        onStop={dictation.stop}
        onInsert={dictation.insert}
        onDiscard={reset}
        onCancel={reset}
        onRetry={beginRecording}
        {...(sttStore === null ? {} : { onSwitchEngine: switchToDefaultEngine })}
      />
      <DictationInsertedToast
        insertion={autoInserted}
        draft={draft}
        onUndo={insertion => {
          onDraftChange(insertion.before);
          setAutoInserted(null);
        }}
        onDismiss={dismissInserted}
      />
      {debugRecord !== undefined && detailsFor === debugRecord.id ? (
        <DictationDebugSheet record={debugRecord} onClose={() => setDetailsFor(null)} />
      ) : null}
    </>
  ) : null;

  const shownSheet = sheet === null ? null : <MovingHost to={away ? stripPlace : null}>{sheet}</MovingHost>;
  return {
    supported: enabled && dictation.supported,
    control,
    sheet: shownSheet,
    handle,
    shortcut: settings.shortcut,
    stage,
  };
}

/** The simple mounting form: mic button and its non-modal panel together. */
export function DictationControl(props: DictationControlProps) {
  const { control, sheet } = useDictationBundle(props);
  if (!props.settings.enabled) return null;
  return (
    <>
      {control}
      {sheet}
    </>
  );
}

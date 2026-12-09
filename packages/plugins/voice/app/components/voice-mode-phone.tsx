/**
 * VOICE MODE ON THE PHONE'S OWN ENGINE: the fallback for when the machine cannot serve it.
 *
 * It is the same panel as the machine's (same words, same two buttons, same composer hiding) but the loop is this device's:
 * the dictation engine the person already chose listens, a pause ends the take, the words are sent to the ferret through
 * the ordinary send route as `(voice) <words>`, and the replies are read by the device's voice (Voice mode turns Auto-read
 * on). It never starts by itself: the machine is always tried first, and a banner in the panel says why this one is running
 * for as long as it is (the machine could not be reached, was lost mid-chat, or the person asked for audio to stay here).
 *
 * WHAT IS REUSED. `useDictation` is the dictation engine's own state machine, so every engine the person can choose (Parakeet
 * on this device, the browser's voice, the others) works here with its own installs and limits, and it is driven exactly as
 * a person would: start, stop on a pause, take the words (`afterDictation: 'insert'`, into an empty draft that is never
 * shown). Nothing is logged to the transcription log: voice mode is not a dictation the person asked to keep.
 *
 * THE MICROPHONE IS OFF WHILE A REPLY IS READ ALOUD (until barge-in, a later unit), by stopping the take, so the engine
 * cannot hear the reply and send it back as the person's own words.
 *
 * HANDS-FREE (V-7), for both engines: `HandsFree` holds the screen awake while voice mode is on, shows "Data used" (machine
 * engine: the stream's own byte counters), and after ten seconds with no touch on a touch screen draws the POCKET VIEW (black,
 * the state in one big word, one big End). `KeepOpenBanner` says "Keep Ferretry open while talking" once the page has been
 * hidden (iOS stops the microphone in the background). The machine's panel draws both through V-0's slots (registered at the
 * foot of this file); the phone's panel has no slots and draws them itself.
 */
import { Mic, MicOff, Square } from 'lucide-react';
import './voice-mode.css';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ConversationComposerProps } from '@ferretry/plugin-conversation/contract';
import { type UseDictationOptions, useDictation } from '../hooks/use-dictation.ts';
import { useReadAloudController } from '../hooks/use-read-aloud.ts';
import type { SttSettings } from '../lib/stt/stt-settings.ts';
import { PauseWatcher } from '../lib/voice-mode/phone-loop.ts';
import { ENTRY_RENEW_MS, type StreamState } from '../../contract/index.ts';
import type { VoiceStreamHandle } from '../lib/stream/voice-stream.ts';
import {
  type EnqueueSend,
  enterVoice,
  newSessionKey,
  sendIdOf,
  sendSpoken,
  useEnqueueSend,
} from '../lib/voice-mode/phone-send.ts';
import { voiceModeSlots } from '../lib/voice-mode/slots.tsx';
import { type VoiceModeStore, useVoiceMode } from '../lib/voice-mode/voice-mode-store.ts';
import {
  formatDataUsed,
  stateWord,
  useDataUsed,
  usePageWasHidden,
  usePocket,
  useScreenAwake,
} from '../lib/voice-mode/wake.ts';
import { Button, type DaemonConnection, type VoicePluginClient } from '../shell-voice.ts';
import { inputRms, waveformAnalyser } from './input-waveform.tsx';

type Turn = ConversationComposerProps['turn'];

/** How often the microphone's level is read to find the pause. */
const LEVEL_POLL_MS = 100;
/** The least gap between two takes, so an engine that ends at once cannot spin. */
const RESTART_MS = 250;
const NOTE_OF_SENT = 'Sent.';

export interface PhoneSessionProps {
  readonly ferretId: string;
  readonly machine: string;
  /** Why the loop is on the phone, said in the panel for as long as it is. */
  readonly banner: string;
  readonly store: VoiceModeStore;
  readonly client: Pick<VoicePluginClient, 'call'>;
  readonly turn: Turn | undefined;
  /** This device's dictation settings: which engine listens. */
  readonly settings: SttSettings;
  readonly daemon: DaemonConnection;
  /** A suite supplies the recognition engine, the meter and the clocks; the page uses the browser's. */
  readonly dictation?: Partial<UseDictationOptions>;
  readonly now?: () => number;
  /** Conversation's outbox for this machine; a suite supplies its own, the page reads the app hook. */
  readonly enqueueSend?: EnqueueSend;
}

export function PhoneSession({
  ferretId,
  machine,
  banner,
  store,
  client,
  turn,
  settings,
  daemon,
  dictation: overrides,
  now = () => globalThis.performance.now(),
  enqueueSend,
}: PhoneSessionProps) {
  const provided = useEnqueueSend();
  const enqueue = enqueueSend ?? provided;
  // The person's Mute is the shared session's, so a handoff from the machine's panel keeps it: this engine never opens a
  // microphone the person had muted.
  const userMuted = useVoiceMode(store, ferretId).muted;
  const [note, setNote] = useState<string | null>(null);
  const sessionKey = useRef<string | null>(null);
  sessionKey.current ??= newSessionKey();
  const turnNumber = useRef(0);
  /** Sends go out one at a time, in the order they were spoken. */
  const sending = useRef<Promise<void>>(Promise.resolve());
  const alive = useRef(true);

  const reader = useReadAloudController();
  const isReading = (): boolean => reader.getState().status === 'reading';
  const reading = useSyncExternalStore(reader.subscribe, isReading, isReading);
  const muted = userMuted || reading;

  const deliver = useCallback(
    (spoken: string): void => {
      const text = spoken.trim();
      if (text === '') return;
      turnNumber.current += 1;
      const sendId = sendIdOf(sessionKey.current as string, turnNumber.current);
      sending.current = sending.current.then(async () => {
        const result = await sendSpoken(enqueue, ferretId, text, sendId);
        if (!alive.current) return;
        setNote(result.ok ? NOTE_OF_SENT : `Not sent: ${result.sentence}`);
      });
    },
    [enqueue, ferretId],
  );

  const handle = useDictation({
    daemon,
    draft: '',
    // The words go straight on: a review box would wait for a hand the person does not have free.
    settings: { ...settings, afterDictation: 'insert' },
    onDraft: result => deliver(result.text),
    transcriptionLog: null,
    dictationDebug: null,
    ...overrides,
  });
  const live = useRef(handle);
  live.current = handle;

  // A take that could not go in unseen (a clean-up that failed) is parked for review; here it is sent as it stands.
  useEffect(() => {
    if (handle.review === null) return;
    deliver(handle.review.cleaned === '' ? handle.review.raw : handle.review.cleaned);
    handle.discard();
  }, [deliver, handle.discard, handle.review]);

  // Voice mode is on here (entered, or handed over from the machine inside the same session): the machine tells the ferret once
  // for the whole chat, and the claim is renewed while this phone stays in it.
  useEffect(() => {
    const session = store.get(ferretId).session;
    if (session === '') return undefined;
    void enterVoice(client, ferretId, session);
    const renew = setInterval(() => void enterVoice(client, ferretId, session), ENTRY_RENEW_MS);
    return () => clearInterval(renew);
  }, [client, ferretId, store]);

  // An engine that cannot listen ends voice mode and says why: nothing else would ever send.
  useEffect(() => {
    if (handle.error === null) return;
    store.end(ferretId, handle.error.message);
  }, [ferretId, handle.error, store]);

  useEffect(
    () => () => {
      alive.current = false;
      live.current.cancel();
    },
    [],
  );

  // The loop: listen whenever nothing stops it, and a moment after each take ends listen again.
  const phase = handle.phase;
  useEffect(() => {
    if (muted) {
      if (phase === 'recording' || phase === 'requesting') live.current.cancel();
      return undefined;
    }
    if (phase !== 'idle') return undefined;
    const timer = setTimeout(() => live.current.start(), RESTART_MS);
    return () => clearTimeout(timer);
  }, [muted, phase]);

  // The pause: speech was heard, then PAUSE_MS of quiet. Read from the microphone's own level when the engine lends one, and
  // from the words standing still when it does not (the browser's voice owns its microphone).
  const monitor = handle.inputMonitor;
  const heardText = useRef('');
  heardText.current = handle.liveText;
  useEffect(() => {
    if (phase !== 'recording') return undefined;
    const watcher = new PauseWatcher();
    const tap = monitor?.createAnalyser() ?? null;
    const analyser = tap === null ? null : waveformAnalyser(tap.analyser);
    const buffer = new Float32Array(analyser?.fftSize ?? 0);
    let previous = heardText.current;
    const timer = setInterval(() => {
      let level: number;
      if (analyser !== null) {
        analyser.getFloatTimeDomainData(buffer);
        level = inputRms(buffer);
      } else {
        level = heardText.current !== previous ? 1 : 0;
        previous = heardText.current;
      }
      if (watcher.feed(level, now())) live.current.stop();
    }, LEVEL_POLL_MS);
    return () => {
      clearInterval(timer);
      tap?.disconnect();
    };
  }, [monitor, now, phase]);

  const end = useCallback(() => store.end(ferretId), [store, ferretId]);
  const working = turn?.live === true && turn.state === 'working' && !muted;
  const state = muted
    ? 'muted'
    : working
      ? 'working'
      : phase === 'recording'
        ? handle.liveText === ''
          ? 'listening'
          : 'hearing'
        : 'loading';
  const status = reading
    ? 'Reading the reply. Your microphone is off until it is done.'
    : muted
      ? 'Muted. Nothing you say is heard.'
      : working
        ? 'Working… you can keep talking.'
        : phase === 'transcribing'
          ? 'Turning that into words on this phone…'
          : phase === 'recording'
            ? handle.liveText === ''
              ? 'Listening on this phone. Just talk.'
              : 'Hearing you…'
            : 'Opening the microphone on this phone…';

  return (
    <section
      aria-label="Voice mode"
      className="fy-voice-mode"
      data-engine="phone"
      data-machine={machine}
      data-state={state}
      data-voice-mode="on"
    >
      <p className="fy-voice-mode__banner" data-voice-mode-banner="" role="status">
        {banner}
      </p>
      <KeepOpenBanner />
      <p aria-live="polite" className="fy-voice-mode__status" data-voice-mode-status="" role="status">
        <span aria-hidden="true" className="fy-voice-mode__dot" />
        {status}
      </p>
      <p
        aria-live="polite"
        className="fy-voice-mode__words"
        data-final={handle.liveInterim === '' ? 'true' : 'false'}
        data-voice-mode-words=""
      >
        {handle.liveText}
      </p>
      {note === null ? null : (
        <p className="fy-voice-mode__note" data-voice-mode-outcome="">
          {note}
        </p>
      )}
      <HandsFree end={end} state={state} stream={null} />
      <div className="fy-voice-mode__actions">
        <Button
          aria-pressed={userMuted}
          data-voice-mode-mute=""
          onClick={() => store.setMuted(ferretId, !userMuted)}
          type="button"
        >
          {userMuted ? <MicOff aria-hidden="true" size={16} /> : <Mic aria-hidden="true" size={16} />}
          {userMuted ? 'Unmute' : 'Mute'}
        </Button>
        <Button data-voice-mode-end="" onClick={end} type="button" variant="primary">
          <Square aria-hidden="true" size={16} /> End voice mode
        </Button>
      </div>
    </section>
  );
}

/** The pocket view's colours are fixed, not the theme's: it is a black screen in light and dark alike (a lit screen in a pocket is the thing it avoids). */
const POCKET_STYLE = {
  alignItems: 'stretch',
  background: '#000',
  bottom: 0,
  boxSizing: 'border-box',
  color: '#fff',
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  left: 0,
  padding: 16,
  position: 'fixed',
  right: 0,
  top: 0,
  touchAction: 'manipulation',
  zIndex: 2_147_483_000,
} as const;

/**
 * THE POCKET VIEW: nothing but the state in one big word and one big End (at least 44 px and 30 % of the screen's height). A
 * tap anywhere else wakes the normal panel from the view's own click (so the tap never lands on what lies beneath it); a tap on
 * End ends voice mode.
 */
function PocketView({
  state,
  end,
  wake,
}: {
  readonly state: StreamState;
  readonly end: () => void;
  readonly wake: () => void;
}) {
  // A tap or a key anywhere but End wakes the panel; End keeps its own click (and Enter or Space on it).
  const wakeUnlessEnd = (event: { readonly target: EventTarget }): void => {
    if (!(event.target instanceof Element) || event.target.closest('[data-pocket-end]') === null) wake();
  };
  return createPortal(
    <div
      aria-label="Voice mode, screen dimmed"
      data-voice-mode-pocket=""
      onClick={wakeUnlessEnd}
      onKeyDown={wakeUnlessEnd}
      role="dialog"
      style={POCKET_STYLE}
    >
      <p style={{ color: '#a8a8a8', fontSize: '0.875rem', margin: 0, textAlign: 'center' }}>Tap anywhere to wake</p>
      <p
        aria-live="polite"
        data-pocket-state=""
        style={{
          alignItems: 'center',
          display: 'flex',
          flex: 1,
          fontSize: 'clamp(2.5rem, 16vw, 4.5rem)',
          fontWeight: 600,
          justifyContent: 'center',
          margin: 0,
        }}
      >
        {stateWord(state)}
      </p>
      <button
        data-pocket-end=""
        onClick={end}
        style={{
          background: '#b3261e',
          border: 0,
          borderRadius: 16,
          color: '#fff',
          cursor: 'pointer',
          fontSize: '1.75rem',
          fontWeight: 700,
          minHeight: 'max(44px, 31vh)',
        }}
        type="button"
      >
        End
      </button>
    </div>,
    document.body,
  );
}

export interface HandsFreeProps {
  readonly state: StreamState;
  /** The open stream, whose byte counters are "Data used" (`null`: the phone's own engine, which moves a few bytes of text). */
  readonly stream: VoiceStreamHandle | null;
  /** Ends voice mode. */
  readonly end: () => void;
  /** How long with no touch before the pocket view (ten seconds; a suite shortens it). */
  readonly pocketAfterMs?: number;
}

/** What makes voice mode work with the phone put down: the screen kept awake, "Data used", and the pocket view. */
export function HandsFree({ state, stream, end, pocketAfterMs }: HandsFreeProps) {
  useScreenAwake();
  const { pocket, wake } = usePocket(pocketAfterMs);
  const used = useDataUsed(stream);
  return (
    <>
      {stream === null ? null : (
        <p className="fy-voice-mode__note" data-voice-mode-data-used="">
          Data used: {formatDataUsed(used)}
        </p>
      )}
      {pocket ? <PocketView end={end} state={state} wake={wake} /> : null}
    </>
  );
}

/** Said once the page has been hidden: the microphone may have stopped, and why. Stays until dismissed. */
export function KeepOpenBanner() {
  const [shown, dismiss] = usePageWasHidden();
  if (!shown) return null;
  return (
    <p
      className="fy-voice-mode__banner"
      data-voice-mode-keep-open=""
      role="status"
      style={{ alignItems: 'center', display: 'flex', gap: 8, justifyContent: 'space-between' }}
    >
      Keep Ferretry open while talking
      <Button onClick={dismiss} type="button">
        OK
      </Button>
    </p>
  );
}

// The machine's panel has slots: fill them (this file is loaded with the app, so the registration is live).
voiceModeSlots.belowStatus.register(
  'voice.hands-free',
  props => <HandsFree end={props.end} state={props.state} stream={props.stream} />,
  100,
);
voiceModeSlots.banner.register('voice.keep-open', () => <KeepOpenBanner />, 100);

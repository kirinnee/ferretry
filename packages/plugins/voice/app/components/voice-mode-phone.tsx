/**
 * VOICE MODE ON THE PHONE'S OWN ENGINE: the fallback for when the machine cannot serve it.
 *
 * It is the same runner as the machine's (it draws no panel: the Talk button shows what it is doing, and the chat shows the
 * words): the loop is this device's. The dictation engine the person already chose listens, a pause ends the take, the words
 * are sent to the ferret through the ordinary send route as `(voice) <words>` (so they arrive in the chat as the person's
 * message), and the replies are read by the device's voice (Voice mode turns Auto-read on). It never starts by itself: the
 * machine is always tried first, and the one line it draws above the composer says why this one is running for as long as it
 * is (the machine could not be reached, was lost mid-chat, or the person asked for audio to stay here), and, when the
 * browser's own speech listens, that what is said goes to the browser's vendor.
 *
 * WHAT IS REUSED. `useDictation` is the dictation engine's own state machine, so every engine the person can choose (Parakeet
 * on this device, the browser's voice, the others) works here with its own installs and limits, and it is driven exactly as
 * a person would: start, stop on a pause, take the words (`afterDictation: 'insert'`, into an empty draft that is never
 * shown). Nothing is logged to the transcription log: voice mode is not a dictation the person asked to keep.
 *
 * THE MICROPHONE IS OFF WHILE A REPLY IS READ ALOUD (until barge-in, a later unit), by stopping the take, so the engine
 * cannot hear the reply and send it back as the person's own words.
 *
 * The screen is kept awake while voice mode is on. A hidden page is not announced here: this engine listens again by itself
 * when the page is back.
 */
import './voice-mode.css';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ConversationComposerProps } from '@ferretry/plugin-conversation/contract';
import { type UseDictationOptions, useDictation } from '../hooks/use-dictation.ts';
import { useReadAloudController } from '../hooks/use-read-aloud.ts';
import type { SttSettings } from '../lib/stt/stt-settings.ts';
import { PauseWatcher } from '../lib/voice-mode/phone-loop.ts';
import { ENTRY_RENEW_MS, type StreamState } from '../../contract/index.ts';
import {
  type EnqueueSend,
  enterVoice,
  type HeardNote,
  joinNote,
  newSessionKey,
  sendIdOf,
  sendSpoken,
  useEnqueueSend,
  wordsOfCut,
} from '../lib/voice-mode/phone-send.ts';
import { type VoiceModeStore, useVoiceMode } from '../lib/voice-mode/voice-mode-store.ts';
import { useScreenAwake } from '../lib/voice-mode/wake.ts';
import { BROWSER_ACTIVE_NOTE } from '../features/settings/voice-engine-choice.tsx';
import type { DaemonConnection, VoicePluginClient } from '../shell-voice.ts';
import { displayLevel, inputRms, waveformAnalyser } from './input-waveform.tsx';

type Turn = ConversationComposerProps['turn'];

/** How often the microphone's level is read to find the pause. */
const LEVEL_POLL_MS = 100;
/** The least gap between two takes, so an engine that ends at once cannot spin. */
const RESTART_MS = 250;

export interface PhoneSessionProps {
  readonly ferretId: string;
  readonly machine: string;
  /** Why the loop is on the phone, said above the composer for as long as it is. */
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
  const { muted: userMuted, replyMuted } = useVoiceMode(store, ferretId);
  /** Why the last words were not sent (a send that went through needs no sentence: the chat shows the message). */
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
  // "Mute reply voice": nothing is spoken by anyone (the reply text still arrives in the chat), and a reading under way stops.
  useEffect(() => {
    if (!replyMuted) return undefined;
    reader.setSilent(true);
    return () => reader.setSilent(false);
  }, [reader, replyMuted]);
  // The screen stays awake while voice mode is on (a phone on a desk).
  useScreenAwake();

  // The person cut a reply off in the device's own voice: the ferret is told in front of their next words (the machine does the
  // same on its engine). A second cut before that adds to the first; a send the outbox refuses gives the note back.
  const cutNote = useRef<HeardNote | undefined>(undefined);
  useEffect(
    () =>
      reader.onCut(cut => {
        const words = wordsOfCut(cut);
        cutNote.current = joinNote(cutNote.current, words.heard, words.notHeard);
      }),
    [reader],
  );

  const deliver = useCallback(
    (spoken: string): void => {
      const text = spoken.trim();
      if (text === '') return;
      turnNumber.current += 1;
      const sendId = sendIdOf(sessionKey.current as string, turnNumber.current);
      // Taken now, in the order the person spoke: a cut after this send belongs to the next one.
      const carried = cutNote.current;
      cutNote.current = undefined;
      sending.current = sending.current.then(async () => {
        const result = await sendSpoken(enqueue, ferretId, text, sendId, carried?.text);
        if (!result.ok && carried !== undefined)
          cutNote.current = joinNote(carried, cutNote.current?.heard ?? [], cutNote.current?.notHeard ?? []);
        if (!alive.current) return;
        setNote(result.ok ? null : `Not sent: ${result.sentence}`);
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
      // The waveform in the composer: measured from the microphone when the engine lends it; the browser's own speech owns its
      // microphone, so there the waveform only moves while words are arriving.
      store.setLevel(ferretId, analyser === null ? (level > 0 ? 0.6 : 0) : displayLevel(level));
      if (watcher.feed(level, now())) live.current.stop();
    }, LEVEL_POLL_MS);
    return () => {
      clearInterval(timer);
      store.setLevel(ferretId, 0);
      tap?.disconnect();
    };
  }, [ferretId, monitor, now, phase, store]);

  const working = turn?.live === true && turn.state === 'working' && !muted;
  const state: StreamState = muted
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
  const vendor = settings.engine === 'browser' ? BROWSER_ACTIVE_NOTE : null;
  const sentence = [banner, vendor, status, note].filter(part => part !== null && part !== '').join(' ');

  // The Talk button shows this; it is the whole of what voice mode draws besides the line below.
  useEffect(() => {
    store.setStatus(ferretId, { state, voice: reading ? 'device' : 'none', sentence });
  }, [store, ferretId, state, reading, sentence]);

  // Whichever way voice mode came to the phone (kept on it, a slow link, a lost machine, no speech on the machine), the person
  // is told so, and the browser's own speech sends what is said to its vendor: said every time it listens.
  return (
    <>
      <p
        className="fy-voice-mode__banner"
        data-engine="phone"
        data-machine={machine}
        data-voice-mode-banner=""
        role="status"
      >
        {banner}
      </p>
      {vendor === null ? null : (
        <p className="fy-voice-mode__banner" data-voice-mode-browser-note="" role="status">
          {vendor}
        </p>
      )}
    </>
  );
}

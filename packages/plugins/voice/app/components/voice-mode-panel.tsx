/**
 * VOICE MODE: hands-free chat with a ferret, on the person's own machine.
 *
 * THERE IS NO PANEL. Voice works INLINE in the ordinary chat: what is heard arrives as the person's own message (the
 * machine sends it after the pause), the reply is read aloud from the transcript, and the one thing drawn for the mode is the
 * Talk button's own state (`voice-mode-button.tsx`: listening, speaking, stop). This file is the runner behind it, beside the
 * composer (Conversation's `conversation.composer` slot):
 *
 *   - {@link VoiceModeSlot} is mounted for the whole chat and draws the composer exactly as it was, always. Beside it, only
 *     what needs the person's eyes: a notice when voice mode could not start or stopped by itself, and the words the machine
 *     kept (`kept-words.tsx`).
 *   - {@link VoiceModeSession} exists only while voice mode is on. It opens the voice stream (`purpose: 'chat'`) to the
 *     machine and tells the store what it is doing (`setStatus`), which the Talk button shows. It draws nothing of its own but a Resume notice
 *     while the microphone is paused and only a tap brings it back. It never
 *     sends a message: the MACHINE does, once, right after the pause (the stream's own rules: a fresh nonce echo from this
 *     device first, `docs/voice/stream.md` › The voice stream). A device that stops answering sends nothing.
 *
 * WHAT THE PERSON IS TOLD, IN WORDS (the status sentence: the Talk button's tooltip and announcement). Loading, Listening,
 * Hearing you, Working (the ferret's turn, read from the chat's own live reading of the ferret, never guessed), Muted. A
 * refused permission, a refused microphone or a browser that cannot open a stream ends voice mode and leaves one sentence above
 * the composer; a machine that is LOST hands the loop to the phone's own engine (`voice-mode-phone.tsx`, run by the page
 * through `renderPhone`) with a line above the composer that says why.
 *
 * THE REPLY IS SPOKEN BY THE MACHINE, ELSE BY THIS DEVICE. While the panel is on, the page's read-aloud controller speaks
 * through the machine's reply voice (Kokoro, over this same stream; {@link createMachineSpeaker}), and falls back to the
 * device's own voice when the machine has none or could not begin. Which replies are read, and when, is Auto-read's own rule
 * (`forced` while voice mode is on): the reading it starts is the one heard here.
 *
 * IT SPEAKS WHILE THE FERRET WORKS. A `<voice>` line the ferret finishes mid-turn is handed to the machine's voice at once through
 * the store's live sink ({@link createLiveLines}; the page's reader of finished lines is `useLiveVoiceLines`): it plays behind
 * the piece that is playing, and a progress line that a newer one outdates while it still waits is dropped. The reading at the
 * end of the turn then says only what was not already said. When the reply voice is this phone's own (or the machine has none),
 * the same lines are said by the device's `speechSynthesis` instead ({@link createDeviceLiveLines}), one at a time, with the same
 * queue rule; the microphone is local only for as long as one is being said (below).
 *
 * BARGE-IN. The microphone stays open while the MACHINE's voice speaks (echo cancellation is on in the browser's own
 * capture). Talking over it, for `BARGE_IN_MS` (300 ms), stops the sound at once and tells the machine to drop the rest; the
 * machine hears the same words and sends them after the pause as usual, so the person just carries on talking.
 *
 * THE MICROPHONE IS LOCAL ONLY WHILE THE DEVICE'S OWN VOICE READS (V3). A speech-synthesis voice is not part of the page's audio
 * graph, so nothing proves the browser can take it out of the microphone, and an open microphone under it would send the
 * reply back as the person's own words. So the page listens and the machine is sent ZERO samples (the stream's contract, not a
 * flag the machine is trusted to honour) until the page's own detector hears 300 ms of speech and fires: the voice is
 * cancelled in that unit, the last 600 ms kept on the device goes up in order, then live audio. A per-stream ECHO CHECK
 * (`createPhoneBargeIn`) listens to the first 2 s of the phone's voice first; if that would already have fired, talking over it
 * stays off for the stream and "Mute reply voice" stops the reading at once instead (and counts as a cut). The waveform keeps
 * moving; the person's Mute still means zero samples and no barge-in.
 */
import { refusalSentence } from '../lib/stream/end-sentence.ts';
import { Mic } from 'lucide-react';
import './voice-mode.css';
import { SpeechInstallNotice } from './speech-install-offer.tsx';
import { VoiceSettingsJump } from './voice-settings-jump.tsx';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import type { ConversationComposerProps } from '@ferretry/plugin-conversation/contract';
import type { ReplyState, StreamSnapshot, StreamState, TurnOutcome } from '../../contract/index.ts';
import type { LinkClass } from '../../contract/index.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../hooks/use-live-voice-settings.ts';
import { useLinkMode } from '../hooks/use-link-mode.ts';
import { useReadAloudController } from '../hooks/use-read-aloud.ts';
import { browserMic } from '../lib/stream/mic-source.ts';
import { createVoiceModePlayer } from '../lib/stream/reply-player.ts';
import {
  type MicSource,
  type MicState,
  openVoiceStream,
  type ReplyPlayer,
  type VoiceStreamHandle,
} from '../lib/stream/voice-stream.ts';
import { createBargeInDetector, createPhoneBargeIn } from '../lib/voice-mode/barge-in.ts';
import { useBackgroundVoice } from '../lib/voice-mode/background.ts';
import { usePageVisible, useScreenAwake } from '../lib/voice-mode/wake.ts';
import {
  backlogWatch,
  CLASS_SWITCH_MS,
  createLinkSwitch,
  currentPlace,
  type StreamPlace,
  testClassOf,
} from '../lib/voice-mode/link-switch.ts';
import { createDeviceLiveLines, deviceLineOptions } from '../lib/voice-mode/device-live-lines.ts';
import { type DraftState, draftOnSnapshot, draftOnWords, type LiveDraft, NO_DRAFTS } from '../lib/voice-mode/draft.ts';
import { createLiveLines } from '../lib/voice-mode/live-lines.ts';
import { browserSpeaker } from '../lib/voice-chat/speech-synthesis.ts';
import { readingMark } from '../lib/voice-chat/reading-mark.ts';
import type { SpeakerPort } from '../lib/voice-chat/ports.ts';
import { createMachineSpeaker } from '../lib/voice-mode/machine-speaker.ts';
import './kept-words.tsx'; // fills the `notices` slot (V-5)
import { SlotOutlet, voiceModeSlots } from '../lib/voice-mode/slots.tsx';
import { sendFilesAtOnce } from '../lib/voice-mode/send-files-at-once.ts';
import { shareStream } from '../lib/voice-mode/shared-stream.ts';
import {
  HANDOFF_WAIT_MS,
  RESTART_SENTENCE,
  lostATurn,
  lostBanner,
  shouldFallBack,
  slowLinkBanner,
  slowLinkNotSentBanner,
  slowLinkUnconfirmedBanner,
  slowLinkWaitingNote,
  turnInFlight,
  withRestartNote,
} from '../lib/voice-mode/phone-loop.ts';
import { useInterruptTurn } from '../lib/voice-mode/interrupt-turn.ts';
import { displayLevel, unitRms } from '../lib/voice-mode/mic-level.ts';
import { createSpeechWins, type SpeechWinsState } from '../lib/voice-mode/speech-wins.ts';
import { useVoiceMode, type VoiceModeStore } from '../lib/voice-mode/voice-mode-store.ts';
import { Button, type VoicePluginClient } from '../shell-voice.ts';

type Turn = ConversationComposerProps['turn'];

/** How long "Mic back" stays. */
const MIC_NOTE_MS = 3_000;

/** What each machine state says. `working` here is the MACHINE turning the pause into words, not the ferret. */
const STATE_SENTENCE: Record<StreamState, (machine: string) => string> = {
  loading: machine => `Loading speech on ${machine}…`,
  listening: () => 'Listening. Just talk.',
  hearing: () => 'Hearing you…',
  working: machine => `${machine} is turning that into words…`,
  muted: () => 'Muted. Nothing you say leaves this device.',
};

/** What the machine says about a turn that ended badly. A good turn needs no sentence: the chat shows the message. */
const OUTCOME_SENTENCE: Record<string, string> = {
  dropped: 'No words that time.',
  failed: 'The machine could not turn that into words. Try again.',
  cancelled: 'The machine did not hear back from this device, so nothing was sent.',
};

export interface VoiceModeSlotProps {
  readonly ferretId: string;
  readonly store: VoiceModeStore;
  /** The stream's socket; with `call` as well, a notice can offer to install the machine's speech. */
  readonly client: Pick<VoicePluginClient, 'socket'> & Partial<Pick<VoicePluginClient, 'call'>>;
  readonly turn: Turn | undefined;
  /** The composer, already drawn by the chat. */
  readonly fallback: ReactNode;
  /** A suite supplies a microphone; the page uses the browser's. */
  readonly createMic?: () => MicSource;
  /** A suite supplies a sound output for the machine's voice; the page uses the one its button made inside the tap. */
  readonly createPlayer?: () => ReplyPlayer;
  /** A suite supplies this device's own voice for the live lines (V1); the page uses the browser's `speechSynthesis`. */
  readonly deviceSpeaker?: () => SpeakerPort;
  /**
   * The panel's phone-engine half (the fallback): the page's own draws it inside the voice stores it needs. Without one, a
   * machine that is lost ends voice mode as it always did.
   */
  readonly renderPhone?: (props: PhoneSlotProps) => ReactNode;
  /** The most a slow-link handoff waits for a turn in flight to settle (a suite shortens it). */
  readonly handoffWaitMs?: number;
  /** A suite shortens the class-switch timer and says where the link reads. */
  readonly classSwitch?: ClassSwitchSource;
}

/** When a machine stream may change class, where the link says it should be, and the class it opens in: the page's own, which a suite replaces. */
interface ClassSwitchSource {
  readonly everyMs: number;
  readonly place: () => StreamPlace;
  readonly start: () => LinkClass;
}
const PAGE_CLASS_SWITCH: ClassSwitchSource = {
  everyMs: CLASS_SWITCH_MS,
  place: currentPlace,
  start: () => testClassOf(),
};

/** What the page's phone-engine panel is handed. */
export interface PhoneSlotProps {
  readonly ferretId: string;
  readonly machine: string;
  readonly banner: string;
  readonly store: VoiceModeStore;
  readonly turn: Turn | undefined;
}

export function VoiceModeSlot({
  ferretId,
  store,
  client,
  turn,
  fallback,
  createMic = browserMic,
  createPlayer = createVoiceModePlayer,
  deviceSpeaker = browserSpeaker,
  renderPhone,
  handoffWaitMs = HANDOFF_WAIT_MS,
  classSwitch = PAGE_CLASS_SWITCH,
}: VoiceModeSlotProps) {
  const state = useVoiceMode(store, ferretId);
  // The lock screen and the audio session while voice mode is on, whichever engine runs it.
  useBackgroundVoice(store, ferretId, displayCallsign(ferretId));
  // Leaving the chat (or a question taking the composer's place) ends voice mode: it never resumes by itself on return.
  useEffect(() => () => store.end(ferretId), [store, ferretId]);
  // No Send is drawn while voice mode is on, so a file attached to the composer is sent at once (`send-files-at-once.ts`).
  useEffect(() => (state.active ? sendFilesAtOnce() : undefined), [state.active]);
  // A loop that went to the phone because the LINK was bad comes back when the link has been better for 60 s, on the same 10 s
  // timer the class switches on (never when a turn ends, so open and close times say nothing of when anyone stopped talking).
  const awayForLink = state.active && state.engine === 'phone' && state.viaLink === true;
  useEffect(() => {
    if (!awayForLink) return undefined;
    const switcher = createLinkSwitch('phone');
    const timer = setInterval(() => {
      const decision = switcher.boundary(Date.now(), {
        reading: classSwitch.place(),
        turnInFlight: false,
        backlogged: false,
      });
      if (decision.kind === 'reopen') store.reopen(ferretId);
    }, classSwitch.everyMs);
    return () => clearInterval(timer);
  }, [awayForLink, classSwitch, store, ferretId]);
  return (
    <>
      {state.notice !== null && state.offer !== undefined && client.call !== undefined ? (
        <SpeechInstallNotice
          client={{ call: client.call, socket: client.socket }}
          offer={state.offer}
          onDismiss={() => store.dismiss(ferretId)}
          sentence={state.notice}
          {...(state.toSettings === undefined ? {} : { extra: <VoiceSettingsJump target={state.toSettings} /> })}
        />
      ) : state.notice === null ? null : (
        <p className="fy-voice-mode-notice" data-voice-mode-notice="" role="alert">
          <span>{state.notice}</span>
          {state.toSettings === undefined ? null : <VoiceSettingsJump target={state.toSettings} />}
          <button className="kt-btn kt-btn--sm" onClick={() => store.dismiss(ferretId)} type="button">
            Dismiss
          </button>
        </p>
      )}
      {state.active && state.engine === 'phone' && renderPhone !== undefined ? (
        renderPhone({ ferretId, machine: state.machine, banner: state.banner ?? '', store, turn })
      ) : state.active ? (
        <VoiceModeSession
          canFallBack={renderPhone !== undefined}
          classSwitch={classSwitch}
          client={client}
          createMic={createMic}
          createPlayer={createPlayer}
          deviceSpeaker={deviceSpeaker}
          ferretId={ferretId}
          handoffWaitMs={handoffWaitMs}
          machine={state.machine}
          player={state.player}
          session={state.session}
          store={store}
          turn={turn}
        />
      ) : null}
      {fallback}
    </>
  );
}

interface SessionProps {
  readonly ferretId: string;
  readonly machine: string;
  readonly store: VoiceModeStore;
  readonly client: Pick<VoicePluginClient, 'socket'>;
  readonly createMic: () => MicSource;
  readonly createPlayer: () => ReplyPlayer;
  readonly deviceSpeaker: () => SpeakerPort;
  /** The sound output the button made inside the tap, when it could. */
  readonly player: ReplyPlayer | undefined;
  /** This voice-mode session's name, the same across every stream it opens. */
  readonly session: string;
  readonly turn: Turn | undefined;
  /** Whether a lost machine hands the loop to the phone's own engine (the page supplies one). */
  readonly canFallBack: boolean;
  readonly handoffWaitMs: number;
  readonly classSwitch: ClassSwitchSource;
}

function VoiceModeSession({
  ferretId,
  machine,
  store,
  client,
  createMic,
  createPlayer,
  deviceSpeaker,
  player: given,
  session,
  turn,
  canFallBack,
  handoffWaitMs,
  classSwitch,
}: SessionProps) {
  const [state, setState] = useState<StreamState>('loading');
  const [outcome, setOutcome] = useState<string | null>(null);
  // The person's Mute is the shared session's, so the phone's engine keeps it if this panel hands over to it.
  const { muted: userMuted, replyMuted } = useVoiceMode(store, ferretId);
  /** Whether the machine has a turn in flight (the person talking, or their words being finished), from its last snapshot. */
  const [inFlight, setInFlight] = useState(false);
  /** The words the machine hears while the person talks, drawn as grey bubbles above the composer (`draft.ts`). */
  const [drafts, setDrafts] = useState<readonly LiveDraft[]>([]);
  /** How many of this stream's uplink units the machine says it has looked at (`scanned`), until it says. */
  const [scanned, setScanned] = useState<number | undefined>(undefined);
  /** How the machine says the newest turn ended, kept until the next turn: a handoff that follows a failed turn must say so. */
  const [lastTurn, setLastTurn] = useState<TurnOutcome | undefined>(undefined);
  /** The newest turn that had already ended when the handoff was first wanted: only a turn after it is the one the handoff waited on. */
  const endedBefore = useRef(-1);
  const [waitedOut, setWaitedOut] = useState(false);
  /** How many units had gone to the machine when the handoff was first wanted: all of them must be seen before the stream is left. */
  const owed = useRef<number | null>(null);
  const handle = useRef<VoiceStreamHandle | null>(null);
  /** Whether the microphone is paused (the system took it, or the page was hidden and it went quiet) while the stream stays open. */
  const [micState, setMicState] = useState<MicState>({ paused: false });
  const micPaused = micState.paused;
  /** A pause on a showing page has no "back when this page is" to wait for: it needs the person's Resume. */
  const pageVisible = usePageVisible();
  /** A pause on a showing page, or one whose reopen failed, needs the person's Resume: the one thing drawn above the composer while it lasts. */
  const needsResume = micState.paused && (micState.failure !== undefined || pageVisible);
  /** The microphone of the open stream, for Resume. */
  const micRef = useRef<MicSource | null>(null);
  /** "Mic back", for a moment after a paused microphone was reopened. */
  const [micNote, setMicNote] = useState<string | null>(null);
  /** The class this machine stream is in: from the link when it opens, and changed only on the 10 s boundary (`link-switch.ts`). */
  const [streamClass, setStreamClass] = useState<LinkClass>(classSwitch.start);
  /** A class change the boundary decided on, waiting for the units already sent to be looked at (the same drain as the hand-off). */
  const [pendingClass, setPendingClass] = useState<{ readonly to: LinkClass; readonly owed: number } | null>(null);
  /** Counts the switches that gave up waiting, so the switcher forgets them and asks again at the next boundary. */
  const [switchEpoch, setSwitchEpoch] = useState(0);
  const classNow = useRef({ inFlight: false, backlogged: false });
  /** The open stream, for the panel's slots (a ref cannot say it changed). */
  const [stream, setStream] = useState<VoiceStreamHandle | null>(null);
  const applied = useRef(false);

  const reader = useReadAloudController();
  // "Mute reply voice": nothing is spoken by anyone (the reply text still arrives in the chat), and a reading under way stops.
  const replyMutedNow = useRef(replyMuted);
  replyMutedNow.current = replyMuted;
  /** Stops this device's own voice at once for the person (set by the open stream's effect). `talked`: they talked over it. */
  const cutPhone = useRef<((talked: boolean) => void) | null>(null);
  useEffect(() => {
    if (!replyMuted) return undefined;
    // Mute reply voice while the phone is speaking is a cut like talking over it, but nothing the microphone heard is sent.
    if (live.current.deviceVoice) cutPhone.current?.(false);
    reader.setSilent(true);
    store.live(ferretId)?.quiet();
    store.cutLive(ferretId);
    return () => reader.setSilent(false);
  }, [reader, replyMuted, store, ferretId]);
  const isReading = (): boolean => reader.getState().status === 'reading';
  const reading = useSyncExternalStore(reader.subscribe, isReading, isReading);
  /** The machine's voice is the one reading (not the device's): only then is the microphone left open under it. */
  const [machineVoice, setMachineVoice] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  // A paused microphone is muted the way the person's Mute is: zero samples on the wire, the stream open, the machine told.
  /** This device's own voice is saying a line the ferret finished while it works (V1). */
  const [deviceLines, setDeviceLines] = useState(false);
  /** The phone's own voice is speaking: the microphone is heard by this page only (zeros go upstream) until talking over it fires (V3). */
  const deviceVoice = (reading && !machineVoice) || deviceLines;
  const muted = userMuted || micPaused;
  // Muted: nothing is heard, so no bubble. The store's list is what the page draws above the composer.
  useEffect(() => {
    store.setDrafts(ferretId, muted ? [] : drafts);
  }, [store, ferretId, muted, drafts]);
  useEffect(() => () => store.setDrafts(ferretId, []), [store, ferretId]);
  /** The echo check of this stream: barge-in over the phone's voice is on only once it has passed. */
  const [echo, setEcho] = useState<'checking' | 'passed' | 'failed'>('checking');
  const live = useRef({ reading, machineVoice, deviceVoice });
  live.current = { reading, machineVoice, deviceVoice };
  // Speech always wins: talking while the ferret WORKS stops its turn (`speech-wins.ts`). `working` is known further down.
  const interruptTurn = useInterruptTurn();
  const interruptNow = useRef(interruptTurn);
  interruptNow.current = interruptTurn;
  const workNow = useRef<SpeechWinsState>({ working: false, deviceVoice: false, echo: 'checking' });
  /** Who is making the machine's voice heard: the reading of a whole reply, and the lines said while the ferret works. */
  const voices = useRef({ reading: false, lines: false });

  // The screen stays awake while voice mode is on (a phone on a desk).
  useScreenAwake();
  // The sound output: the one made inside the tap, else one now (a browser without audio has none, and the device reads).
  const [player] = useState<ReplyPlayer | undefined>(() => {
    if (given !== undefined) return given;
    try {
      return createPlayer();
    } catch {
      return undefined;
    }
  });
  useEffect(() => () => player?.close(), [player]);
  const replyState = useRef<ReplyState | undefined>(undefined);
  // This device's own voice reads the replies when the person chose it (Settings › Voice mode › Reply voice source): the machine's
  // voice is then never asked, exactly as for a device that cannot play it, and nothing is said about a failure.
  const voiceSettings = useLiveVoiceSettings(useDeviceVoiceSettingsStore()).settings;
  const replyOnPhone = voiceSettings.replyOnPhone;
  const phoneVoice = useRef(replyOnPhone);
  phoneVoice.current = replyOnPhone;
  const voicePicks = useRef(voiceSettings);
  voicePicks.current = voiceSettings;
  /** This device's own voice, which says the live lines when the reply voice is the phone's (V1). */
  const [device] = useState(deviceSpeaker);

  // A slow link (high performance mode) mid-call: the machine's stream is not worth its rate, so the loop moves to this phone
  // the way a lost machine does, and nothing is routed round a person who has no phone engine to go to (`canFallBack`). But
  // not in the middle of the person's words: a handoff waits until the machine's turn in flight has settled (delivered or
  // empty) AND the machine has looked at every unit already sent (`scanned`), because ending the stream cancels a turn and
  // drops audio the machine has not reached, and the phone would start fresh, losing the utterance. The wait is bounded by
  // `handoffWaitMs`: past it the stream is left anyway and the banner says delivery could not be confirmed. Leaving stops the
  // stream with the normal close (1000).
  // The backlog trigger and a link that reads as B take the loop to the phone the same way, and with the same wait.
  const [linkSaysPhone, setLinkSaysPhone] = useState(false);
  const wantsPhone = (useLinkMode() === 'saver' || linkSaysPhone) && canFallBack;
  if (!wantsPhone) owed.current = null;
  else if (owed.current === null) {
    owed.current = handle.current?.unitsSent() ?? 0;
    endedBefore.current = lastTurn?.turn ?? -1;
  }
  const drained = owed.current === 0 || (scanned !== undefined && scanned >= (owed.current ?? 0));
  const settled = wantsPhone && !inFlight && drained;
  const leaveForPhone = settled || (wantsPhone && waitedOut);
  // A definite failure of the turn the handoff waited on (failed, cancelled) is not "settled": the words were not sent.
  const notSent =
    lastTurn !== undefined &&
    lastTurn.turn > endedBefore.current &&
    (lastTurn.outcome === 'failed' || lastTurn.outcome === 'cancelled')
      ? slowLinkNotSentBanner(lastTurn.code)
      : undefined;
  const waitingForTurn = wantsPhone && !leaveForPhone;
  useEffect(() => {
    if (!wantsPhone) setWaitedOut(false);
    if (!wantsPhone) return undefined;
    const timer = setTimeout(() => setWaitedOut(true), handoffWaitMs);
    return () => clearTimeout(timer);
  }, [wantsPhone, handoffWaitMs]);
  useEffect(() => {
    if (leaveForPhone)
      store.fallBack(ferretId, notSent ?? (settled ? slowLinkBanner : slowLinkUnconfirmedBanner), true);
  }, [leaveForPhone, settled, notSent, store, ferretId]);

  // The class changes only on a fixed timer boundary, and a turn in flight at it is settled first (the next boundary asks again).
  // The boundary only DECIDES: the stream is closed and reopened once the machine has looked at every unit sent by then and no
  // line of its voice is playing, because ending a stream drops audio the machine has not reached and cuts a line mid-word. That
  // wait is bounded by `handoffWaitMs`; past it the switch is given up (never the audio) and the next boundary asks again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `switchEpoch` only restarts the switcher, so it forgets a switch that was given up.
  useEffect(() => {
    const switcher = createLinkSwitch(streamClass);
    const timer = setInterval(() => {
      const decision = switcher.boundary(Date.now(), {
        reading: classSwitch.place(),
        turnInFlight: classNow.current.inFlight,
        backlogged: classNow.current.backlogged,
      });
      if (decision.kind === 'switch') setPendingClass({ to: decision.to, owed: handle.current?.unitsSent() ?? 0 });
      else if (decision.kind === 'phone') setLinkSaysPhone(true);
    }, classSwitch.everyMs);
    return () => clearInterval(timer);
  }, [streamClass, switchEpoch, classSwitch]);
  const switchDrained =
    pendingClass !== null &&
    !wantsPhone &&
    (pendingClass.owed === 0 || (scanned !== undefined && scanned >= pendingClass.owed)) &&
    !machineVoice &&
    !inFlight;
  useEffect(() => {
    if (pendingClass === null || !switchDrained) return;
    setStreamClass(pendingClass.to);
    setPendingClass(null);
  }, [pendingClass, switchDrained]);
  // The hand-off to the phone wins: a switch still pending is dropped, so the stream is never reopened in the new class only to leave.
  useEffect(() => {
    if (wantsPhone) setPendingClass(null);
  }, [wantsPhone]);
  const waitingToSwitch = pendingClass !== null;
  useEffect(() => {
    if (!waitingToSwitch) return undefined;
    const timer = setTimeout(() => {
      setPendingClass(null);
      setSwitchEpoch(epoch => epoch + 1);
    }, handoffWaitMs);
    return () => clearTimeout(timer);
  }, [waitingToSwitch, handoffWaitMs]);

  useEffect(() => {
    if (client.socket === undefined) {
      store.end(ferretId, 'This browser cannot open a voice stream to the machine.');
      return undefined;
    }
    // Already leaving for the phone (the mode turned on before this stream began): never open it.
    if (leaveForPhone) return undefined;
    let disposed = false;
    let turnNumber = 0;
    let draftState: DraftState = NO_DRAFTS;
    const showDrafts = (next: DraftState): void => {
      if (next === draftState) return;
      draftState = next;
      if (!disposed) setDrafts(next.drafts);
    };
    /** Whether the machine had a turn open and unanswered at its last snapshot: what a restart takes with it. */
    let turnOpen = false;
    const detector = createBargeInDetector();
    const speechWins = createSpeechWins(() => {
      void interruptNow.current?.(ferretId);
      // The turn is being stopped: whatever it still had to say is dropped with it.
      reader.stop('person');
      lines?.hush();
      deviceLive.hush();
      store.cutLive(ferretId);
      setInterrupted(true);
    });
    // Talking over the phone's own voice (V3): its own detector and its own echo check, per stream. Counts only are logged.
    setEcho('checking');
    const phoneBarge = createPhoneBargeIn(result => {
      setEcho(result.verdict);
      console.info('[voice-mode] echo check', result.verdict, { units: result.units, loudUnits: result.loudUnits });
    });
    // The reading and the live lines say through one stream view, so a stop both make together is one hush.
    const stream = shareStream(() => handle.current ?? undefined);
    // A device that cannot decode the machine's sound hears none of it: every line goes to its own voice instead (B5-7).
    const machineReply = (): ReplyState | undefined =>
      phoneVoice.current || player?.failed?.() === true ? 'absent' : replyState.current;
    const speaker =
      player === undefined
        ? undefined
        : createMachineSpeaker({
            stream,
            replyState: machineReply,
            player,
            onActive: active => {
              voices.current.reading = active;
              if (!disposed) setMachineVoice(voices.current.reading || voices.current.lines);
            },
          });
    const lines =
      player === undefined
        ? undefined
        : createLiveLines({
            stream,
            replyState: machineReply,
            player,
            onMark: readingMark.set,
            onActive: active => {
              voices.current.lines = active;
              if (!disposed) setMachineVoice(voices.current.reading || voices.current.lines);
            },
          });
    // The phone's own voice says the lines the machine's does not (V1): chosen per line, so a change of voice mid-session is heard at once.
    const deviceLive = createDeviceLiveLines({
      speaker: device,
      onMark: readingMark.set,
      options: () =>
        deviceLineOptions(device, voicePicks.current, typeof navigator === 'undefined' ? 'en-US' : navigator.language),
      onActive: active => {
        if (!disposed) setDeviceLines(active);
      },
    });
    const voiceFor = () => (lines === undefined || machineReply() === 'absent' ? deviceLive : lines);
    // A muted reply voice refuses the line at the door: nothing is queued, and the end-of-turn reading (silent too) says it was read.
    store.attachLive(ferretId, {
      say: (line, ended) => !replyMutedNow.current && voiceFor().say(line, ended),
      outdate: ids => {
        lines?.outdate(ids);
        deviceLive.outdate(ids);
      },
      quiet: () => {
        lines?.quiet();
        deviceLive.quiet();
      },
    });
    if (speaker !== undefined) reader.attach(speaker);
    const backlog = backlogWatch();
    classNow.current = { inFlight: false, backlogged: false };
    // A new stream has been told nothing yet: the old one's counts must not stand in for it.
    setMicState({ paused: false });
    setScanned(undefined);
    setInFlight(false);
    setDrafts([]);
    const mic = createMic();
    micRef.current = mic;
    const opened = openVoiceStream(
      client,
      {
        t: 'start',
        v: 2,
        codec: 'opus',
        class: streamClass,
        purpose: 'chat',
        ferretId,
        session,
        style: voicePicks.current.pauseStyle,
        ...(player === undefined ? {} : { reply: 'machine' as const }),
      },
      mic,
      {
        onReply: state => {
          replyState.current = state;
        },
        onSpeech: line => {
          speaker?.onSpeech(line);
          lines?.onSpeech(line);
        },
        // The words' timings (S4) reach whoever marks the words said: the reading and the live lines each keep their own.
        onLineWords: words => {
          speaker?.onWords(words);
          lines?.onWords(words);
        },
        onSnapshot: (snapshot: StreamSnapshot) => {
          if (disposed) return;
          showDrafts(draftOnSnapshot(draftState, snapshot));
          setState(snapshot.state);
          turnOpen = turnInFlight(snapshot);
          setInFlight(turnOpen);
          classNow.current = {
            inFlight: turnOpen,
            backlogged: backlog.observe({
              nowMs: Date.now(),
              sent: handle.current?.unitsSent() ?? 0,
              scanned: snapshot.scanned,
              idle: snapshot.state === 'listening' || snapshot.state === 'muted',
            }),
          };
          setScanned(snapshot.scanned);
          setLastTurn(snapshot.last);
          if (snapshot.turn !== turnNumber) {
            turnNumber = snapshot.turn;
            setOutcome(null);
          }
          if (snapshot.last !== undefined) setOutcome(OUTCOME_SENTENCE[snapshot.last.outcome] ?? null);
        },
        // The live words fill the grey draft bubble (above the composer) until the chat has the real message.
        onWords: words => showDrafts(draftOnWords(draftState, words)),
        onEnded: ended => {
          if (disposed) return;
          handle.current = null;
          // A machine that could not keep going hands the loop to this phone's own engine, and says so; a person's End or a
          // refused permission is not a failure to route round.
          // A turn that was open when the stream dropped is gone (the machine's memory held it): the phone says so.
          const lost = lostATurn(ended, turnOpen);
          if (canFallBack && shouldFallBack(ended))
            store.fallBack(ferretId, withRestartNote(lostBanner(machine, ended.code, ended.sentence), lost));
          else if (ended.sentence !== undefined) store.end(ferretId, ended.sentence);
          else if (ended.code !== 1000 && ended.code !== undefined)
            store.end(ferretId, withRestartNote(refusalSentence(ended.code, machine, 'voice mode'), lost));
          else store.end(ferretId, lost ? RESTART_SENTENCE : undefined);
        },
        onMicState: next => {
          if (disposed) return;
          setMicState(previous => {
            if (previous.paused && !next.paused) setMicNote('Mic back');
            return next;
          });
        },
        onMicFailed: () => {
          if (!disposed)
            store.end(ferretId, 'The microphone could not be opened. Allow it for this site and try again.');
        },
      },
      {
        ...(player === undefined ? {} : { player }),
        // Talking over the machine's voice stops it. Under the phone's own voice the page hears the real sound (`local`) while
        // zeros go upstream; the same 300 ms of speech stops it once the echo check has passed.
        onMicUnit: (samples, local) => {
          const heard = local ?? samples;
          // The waveform in the composer keeps moving under the phone's voice (a muted unit is zeros, so it draws flat).
          store.setLevel(ferretId, displayLevel(unitRms(heard)));
          // The machine's voice is being heard, whether it reads a whole reply or says a line the ferret just finished.
          if (detector.push(samples, live.current.machineVoice)) {
            reader.stop('person');
            lines?.hush();
            // Everything the turn still had to say is dropped, on the phone's own voice as well: nothing is finished or resumed.
            deviceLive.hush();
            store.cutLive(ferretId);
            setInterrupted(true);
          }
          speechWins.push(heard, workNow.current);
          if (phoneBarge.push(heard, live.current.deviceVoice && !live.current.machineVoice)) cutPhone.current?.(true);
        },
      },
    );
    handle.current = opened;
    setStream(opened);
    // Cancel the phone's voice in the unit that fired; if the person talked, their kept 600 ms then goes upstream, in order.
    // `reader.stop('person')` is the cut V4 tells the ferret about (`onCut` below), for a tap on Mute reply voice as much as for talking over it.
    cutPhone.current = talked => {
      // The lines first: the speaker's own "stopped" must not reach them as "something else took the voice" (that is read again).
      if (talked) deviceLive.hush();
      reader.stop('person');
      store.cutLive(ferretId);
      // A tap on Mute reply voice quiets the lines itself (told as hushed, never read again): only talking over them hushes here.
      if (!talked) return;
      opened.release();
      setInterrupted(true);
    };
    // The device's own voice made the sound, so only the device knows where the person cut it off: it says, in words, and the
    // machine tells the ferret as it does for its own voice.
    const unlistenCut = reader.onCut(cut => opened.interrupt(cut));
    return () => {
      unlistenCut();
      cutPhone.current = null;
      disposed = true;
      handle.current = null;
      micRef.current = null;
      setStream(null);
      store.attachLive(ferretId, null);
      // The panel leaves with a line still waiting or playing: nothing is polled any more, and the reader is told it was not played.
      lines?.dispose();
      deviceLive.dispose();
      voices.current = { reading: false, lines: false };
      if (speaker !== undefined) reader.attach(null);
      setMachineVoice(false);
      setDeviceLines(false);
      opened.stop();
    };
  }, [
    canFallBack,
    client,
    createMic,
    device,
    ferretId,
    leaveForPhone,
    machine,
    player,
    reader,
    session,
    store,
    streamClass,
  ]);

  useEffect(() => {
    if (micNote === null) return undefined;
    const timer = setTimeout(() => setMicNote(null), MIC_NOTE_MS);
    return () => clearTimeout(timer);
  }, [micNote]);

  // A new reading starts a clean slate for the "stopped" note.
  useEffect(() => {
    if (reading) setInterrupted(false);
  }, [reading]);

  // The machine is told once per change; the first unit of a stream starts unmuted.
  useEffect(() => {
    if (applied.current === muted) return;
    applied.current = muted;
    handle.current?.setMuted(muted);
  }, [muted]);

  // Under the phone's own voice the microphone is heard here only; zeros go upstream until talking over it fires.
  useEffect(() => stream?.setLocalOnly(deviceVoice), [stream, deviceVoice]);

  const working = turn?.live === true && turn.state === 'working' && !muted;
  workNow.current = { working, deviceVoice, echo };
  const shown: StreamState = muted ? 'muted' : state;
  const speaking = reading || machineVoice || deviceLines;
  const status = waitingForTurn
    ? slowLinkWaitingNote
    : micState.paused
      ? (micState.failure ??
        (pageVisible
          ? 'Mic paused. The reply voice keeps going. Tap Resume to listen again.'
          : 'Mic paused. The reply voice keeps going; the microphone is back when this page is.'))
      : speaking
        ? machineVoice || echo === 'passed'
          ? 'Speaking. Talk any time to interrupt.'
          : 'Reading the reply. Tap Mute reply voice to stop it.'
        : interrupted
          ? 'Stopped. Go ahead, I am listening.'
          : working && (state === 'listening' || state === 'hearing')
            ? 'Working… you can keep talking.'
            : STATE_SENTENCE[shown](machine);
  const playerNote =
    player?.failed?.() === true && !replyOnPhone
      ? ` This device cannot play ${machine}'s voice, so its own voice reads the replies.`
      : '';
  const sentence = `${status}${outcome === null ? '' : ` ${outcome}`}${micNote === null ? '' : ` ${micNote}.`}${playerNote}`;
  const voice = speaking ? (machineVoice ? 'machine' : 'device') : 'none';
  const shownState: StreamState = working ? 'working' : shown;

  // The Talk button shows this; it is the whole of what voice mode draws.
  useEffect(() => {
    store.setStatus(ferretId, { state: shownState, voice, sentence });
  }, [store, ferretId, shownState, voice, sentence]);

  // The slots are handed the state the Talk button shows, and the call that ends voice mode.
  const end = () => store.end(ferretId);
  const slotProps = { ferretId, machine, state: working ? ('working' as const) : shown, stream, end };

  return (
    <>
      {needsResume ? (
        <p className="fy-voice-mode-notice" data-voice-mode-resume-notice="" role="status">
          <span>{status}</span>
          <Button data-voice-mode-resume="" onClick={() => void micRef.current?.resume?.()} type="button">
            <Mic aria-hidden="true" size={16} /> Resume
          </Button>
        </p>
      ) : null}
      <SlotOutlet props={slotProps} registry={voiceModeSlots.banner} />
      <SlotOutlet props={slotProps} registry={voiceModeSlots.notices} />
    </>
  );
}

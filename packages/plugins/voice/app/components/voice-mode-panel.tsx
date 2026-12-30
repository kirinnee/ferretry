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
 *     while the microphone is paused and only a tap brings it back, and a line while a lost call waits for its next try. It never
 *     sends a message: the MACHINE does, once, right after the pause (the stream's own rules: a fresh nonce echo from this
 *     device first, `docs/voice/stream.md` › The voice stream). A device that stops answering sends nothing.
 *
 * WHAT THE PERSON IS TOLD, IN WORDS (the status sentence: the Talk button's tooltip and announcement). Loading, Listening,
 * Hearing you, Working (the ferret's turn, read from the chat's own live reading of the ferret, never guessed), Muted. A
 * refused permission, a refused microphone or a browser that cannot open a stream ends voice mode and leaves one sentence above
 * the composer. VOICE MODE LISTENS ON THE MACHINE ONLY (r11 S3): a stream that is LOST is reopened under the same session while the
 * Talk button says "Reconnecting…" (`turn-loss.ts`), and after the last try it ends with a notice and Retry. Nothing is ever
 * handed to this phone's own speech recognition; only the REPLY voice (below) can be the phone's.
 *
 * A STOPPED FERRET IS SAID, NEVER "LISTENING.": Talk checks it first (`begin-talk.ts`), and so does a refused send (`ferret-stopped.ts`).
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
 * capture). Sound over it, for `BARGE_IN_MS` (300 ms), only PAUSES it in place; the machine is told nothing. Its own words for
 * the open turn then decide (`barge-confirm.ts`): two real words or a stop word stop the reply and tell it to drop the rest (it
 * sends those words after the pause as usual); no words within 1.5 s give the reply back. A cough or a fan costs a moment only.
 *
 * THE MICROPHONE IS LOCAL ONLY WHILE THE DEVICE'S OWN VOICE READS (V3). A speech-synthesis voice is not part of the page's audio
 * graph, so nothing proves the browser can take it out of the microphone, and an open microphone under it would send the
 * reply back as the person's own words. So the page listens and the machine is sent ZERO samples (the stream's contract, not a
 * flag the machine is trusted to honour) until the page's own detector hears 500 ms of speech and fires: the voice is
 * cancelled in that unit, the last 600 ms kept on the device goes up in order, then live audio. A per-stream ECHO CHECK
 * (`createPhoneBargeIn`) listens to the first 2 s of the phone's voice first; if that would already have fired, talking over it
 * stays off for the stream and "Mute reply voice" stops the reading at once instead (and counts as a cut). The waveform keeps
 * moving; the person's Mute still means zero samples and no barge-in.
 */
import { closeSentence, gaveUpSentence, refusalSentence, tooManyConnections } from '../lib/stream/end-sentence.ts';
import { Mic } from 'lucide-react';
import './voice-mode.css';
import { DeviceVoiceNote } from './device-voice-note.tsx';
import { RetryNote, type RetryWait } from './retry-note.tsx';
import { TalkNotices } from './talk-notices.tsx';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ConversationComposerProps } from '@ferretry/plugin-conversation/contract';
import type { LineOutcome, ReplyState, StreamSnapshot, StreamState } from '../../contract/index.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../hooks/use-live-voice-settings.ts';
import { useClassSwitch } from '../hooks/use-class-switch.ts';
import { useReadAloudController } from '../hooks/use-read-aloud.ts';
import { FastVoiceNotice } from '../features/settings/fast-voice.tsx';
import { useSessionSpeaker } from '../hooks/use-session-speaker.ts';
import { useSessionVoice } from '../hooks/use-session-voice.ts';
import { useAnywayVoice } from '../hooks/use-anyway-voice.ts';
import { deviceCallSentence } from '../lib/voice-mode/session-voice.ts';
import { echoSession } from '../lib/stream/echo-reference.ts';
import { type PausableReplyPlayer, replyHeard } from '../lib/stream/pausable-player.ts';
import {
  type MicSource,
  type MicHearing,
  type MicState,
  openVoiceStream,
  type ReplyPlayer,
  type VoiceStreamHandle,
} from '../lib/stream/voice-stream.ts';
import { createRefusalWatch } from '../lib/voice-mode/ferret-stopped.ts';
import type { CallBoard } from '../features/call/call-board.ts';
import { useCall, useCallName } from '../features/call/use-call.ts';
import { CallViewAnchor } from '../features/call/call-view.tsx';
import { SESSION_DEFAULTS } from '../features/call/session-defaults.ts';
import { noteRejected, RejectedChips } from '../features/speaker-lock/rejected-chips.tsx';
import { speakerStart } from '../features/speaker-lock/lock-level.ts';
import { createPhoneBargeIn } from '../lib/voice-mode/barge-in.ts';
import { type BargeWiring, createBargeWiring } from '../lib/voice-mode/barge-wiring.ts';
import { lateMs } from '../lib/voice-mode/playback-late.ts';
import { NOT_CAUGHT_SENTENCE, outcomeSentence } from '../lib/voice-mode/outcome-sentence.ts';
import { useBackgroundVoice } from '../lib/voice-mode/background.ts';
import { usePageVisible, useScreenAwake } from '../lib/voice-mode/wake.ts';
import { backlogWatch, type ClassSwitchSource, SLOW_LINK_NOTE } from '../lib/voice-mode/link-switch.ts';
import { createDeviceLiveLines, deviceLineOptions } from '../lib/voice-mode/device-live-lines.ts';
import { type DraftState, draftOnSnapshot, draftOnWords, type LiveDraft, NO_DRAFTS } from '../lib/voice-mode/draft.ts';
import { createLiveLines } from '../lib/voice-mode/live-lines.ts';
import { readingMark } from '../lib/voice-chat/reading-mark.ts';
import { silentVoice } from '../lib/voice-chat/silent-voice.ts';
import type { SpeakerPort } from '../lib/voice-chat/ports.ts';
import { statusSentence } from '../lib/voice-mode/status-sentence.ts';
import './kept-words.tsx'; // fills the `notices` slot (V-5)
import { SlotOutlet, voiceModeSlots } from '../lib/voice-mode/slots.tsx';
import { sendFilesAtOnce } from '../lib/voice-mode/send-files-at-once.ts';
import {
  RECONNECT_ATTEMPTS,
  RESTART_SENTENCE,
  lostATurn,
  lostSentence,
  shouldReconnect,
  turnInFlight,
  withRestartNote,
} from '../lib/voice-mode/turn-loss.ts';
import { readVoiceEngine } from '../features/settings/voice-engine-api.ts';
import { afterStopped, createWorkStop, useInterruptTurn } from '../lib/voice-mode/interrupt-turn.ts';
import { displayLevel, unitRms } from '../lib/voice-mode/mic-level.ts';
import { useVoiceMode, type VoiceModeStore } from '../lib/voice-mode/voice-mode-store.ts';
import { useWarmVoice } from '../lib/voice-mode/warm-voice.ts';
import { apiClientOver, Button, type VoicePluginClient } from '../shell-voice.ts';

type Turn = ConversationComposerProps['turn'];

/** How long "Mic back" stays. */
const MIC_NOTE_MS = 3_000;

export interface VoiceModeSlotProps {
  readonly ferretId: string;
  readonly store: VoiceModeStore;
  /** The stream's socket; with `call` as well, a notice can offer to install the machine's speech or to try again. */
  readonly client: Pick<VoicePluginClient, 'socket'> & Partial<VoicePluginClient>;
  readonly turn: Turn | undefined;
  /** The composer, already drawn by the chat. */
  readonly fallback: ReactNode;
  /** The page's call board and the machine this composer is on; absent (a suite), this composer runs the call itself. */
  readonly call?: { readonly board: CallBoard; readonly daemon: string };
  /** A suite supplies a microphone; the page uses the browser's. */
  readonly createMic?: () => MicSource;
  /** A suite supplies a sound output for the machine's voice; the page uses the one its button made inside the tap. */
  readonly createPlayer?: () => ReplyPlayer;
  /** A suite supplies this device's own voice for the live lines (V1); the page uses the browser's `speechSynthesis`. */
  readonly deviceSpeaker?: () => SpeakerPort;
  /** The most a class switch waits for the machine to look at the audio already sent (a suite shortens it). */
  readonly switchWaitMs?: number;
  /** A suite shortens the class-switch timer and says where the link reads. */
  readonly classSwitch?: ClassSwitchSource;
  /** How long a lost stream waits before reopen number `attempt` (a suite shortens it). */
  readonly reconnectMs?: (attempt: number) => number;
}

export function VoiceModeSlot({
  ferretId,
  store,
  client,
  turn,
  fallback,
  call,
  createMic = SESSION_DEFAULTS.createMic,
  createPlayer = SESSION_DEFAULTS.createPlayer,
  deviceSpeaker = SESSION_DEFAULTS.deviceSpeaker,
  switchWaitMs = SESSION_DEFAULTS.switchWaitMs,
  classSwitch = SESSION_DEFAULTS.classSwitch,
  reconnectMs = SESSION_DEFAULTS.reconnectMs,
}: VoiceModeSlotProps) {
  const state = useVoiceMode(store, ferretId);
  // With a call host on this machine the call is the host's, and goes on when this chat leaves the screen.
  const hosted = useCall(call?.board, board => board?.held(call?.daemon ?? '') ?? false);
  // VOICE MODE BELONGS TO ONE FERRET (owner 2026-12-25): this slot is mounted ONLY by a ferret's own chat page (Conversation draws it in
  // `conversation.composer`, never under an agenda item's reply box, a preview or a side pane), so its mounting IS "this ferret's chat was
  // opened". A call with another ferret ends here, before this chat seats itself, and what the device was still saying goes quiet.
  // Once per opening: a re-seat (a new client) or a re-render never asks again.
  const reader = useReadAloudController();
  // One object for as long as the client is the same: the notice reads the machine once per call, not once per render.
  const callClient = useMemo(
    () => (client.call === undefined ? undefined : { call: client.call, socket: client.socket }),
    [client.call, client.socket],
  );
  const board = call?.board;
  useLayoutEffect(() => {
    if (board?.opened(ferretId) === true) reader.stop('person');
  }, [board, ferretId, reader]);
  useLayoutEffect(() => call?.board.seat(ferretId, { daemon: call.daemon, client }), [call, ferretId, client]);
  // No Send is drawn while voice mode is on, so a file attached to the composer is sent at once (`send-files-at-once.ts`).
  useEffect(() => (state.active ? sendFilesAtOnce() : undefined), [state.active]);
  /** Ready speech starts voice mode only for the press still wanted, and never over another call. */
  const startsItself = (): boolean => state.offer?.stale?.() !== true && call?.board.live() === undefined;
  return (
    <>
      <TalkNotices
        board={board}
        client={client}
        createPlayer={createPlayer}
        ferretId={ferretId}
        startsItself={startsItself}
        store={store}
      />
      {state.active && callClient !== undefined ? (
        // The first Talk with the slow voice: ONE notice with ONE press for both parts (nothing is downloaded without it).
        <FastVoiceNotice client={callClient} />
      ) : null}
      {hosted && call !== undefined ? (
        // Also while a notice shows: the call host then knows this chat is saying it, and draws no bar beside it.
        state.active || state.notice !== null ? (
          <CallViewAnchor board={call.board} ferretId={ferretId} turn={turn} />
        ) : null
      ) : (
        <OwnCall
          call={call}
          classSwitch={classSwitch}
          client={client}
          createMic={createMic}
          createPlayer={createPlayer}
          deviceSpeaker={deviceSpeaker}
          ferretId={ferretId}
          machine={state.machine}
          player={state.player}
          reconnectMs={reconnectMs}
          session={state.session}
          store={store}
          switchWaitMs={switchWaitMs}
          turn={turn}
        />
      )}
      {state.active ? <RejectedChips drafts={state.drafts ?? []} ferretId={ferretId} /> : null}
      {fallback}
    </>
  );
}

/** The call with no host on the page (a surface drawn on its own): this composer runs it, and leaving the chat ends it. */
function OwnCall({ call, ...session }: SessionProps & { readonly call: VoiceModeSlotProps['call'] }) {
  const { store, ferretId } = session;
  const { active } = useVoiceMode(store, ferretId);
  const name = useCallName(call?.board, ferretId);
  useBackgroundVoice(store, ferretId, name);
  // With no host to follow it, this composer keeps the name current for as long as its call is on.
  const board = call?.board;
  const { client } = session;
  useEffect(
    () => (active && board !== undefined ? board.followName(ferretId, client) : undefined),
    [active, board, ferretId, client],
  );
  useEffect(
    () => () => {
      // A host that has since arrived has taken the call over: leaving this composer is not leaving the call.
      if (call === undefined || !call.board.held(call.daemon)) store.end(ferretId);
    },
    [call, store, ferretId],
  );
  return active ? <VoiceModeSession {...session} /> : null;
}

interface SessionProps {
  readonly ferretId: string;
  readonly machine: string;
  readonly store: VoiceModeStore;
  readonly client: Pick<VoicePluginClient, 'socket'> & Partial<VoicePluginClient>;
  readonly createMic: () => MicSource;
  readonly createPlayer: () => ReplyPlayer;
  readonly deviceSpeaker: () => SpeakerPort;
  /** The sound output the button made inside the tap, when it could. */
  readonly player: ReplyPlayer | undefined;
  /** This voice-mode session's name, the same across every stream it opens. */
  readonly session: string;
  readonly turn: Turn | undefined;
  readonly switchWaitMs: number;
  readonly classSwitch: ClassSwitchSource;
  readonly reconnectMs: (attempt: number) => number;
}

/** Whether this client can also ask the machine something, not only open the stream. */
const canCall = (client: SessionProps['client']): client is VoicePluginClient => client.call !== undefined;

export function VoiceModeSession({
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
  switchWaitMs,
  classSwitch,
  reconnectMs,
}: SessionProps) {
  const [state, setState] = useState<StreamState>('loading');
  const [outcome, setOutcome] = useState<string | null>(null);
  /** The turn the outcome sentence is about: the call bar hides it when a chip for that turn says more. */
  const [outcomeTurn, setOutcomeTurn] = useState(0);
  useWarmVoice(client, session);
  // The page's echo canceller is this session's: its counts logged per reply, and all it learned forgotten when the session ends.
  useEffect(() => echoSession(counts => console.info('[voice-mode] echo', counts)), []);
  // The person's Mute is the shared session's, so a stream reopened under the same session keeps it.
  const { muted: userMuted, replyMuted } = useVoiceMode(store, ferretId);
  const userMutedNow = useRef(userMuted);
  userMutedNow.current = userMuted;
  /** Whether the machine has a turn in flight (the person talking, or their words being finished), from its last snapshot. */
  const [inFlight, setInFlight] = useState(false);
  const [behind, setBehind] = useState(false);
  /** The words the machine hears while the person talks, drawn as grey bubbles above the composer (`draft.ts`). */
  const [drafts, setDrafts] = useState<readonly LiveDraft[]>([]);
  /** How many of this stream's uplink units the machine says it has looked at (`scanned`), until it says. */
  const [scanned, setScanned] = useState<number | undefined>(undefined);
  /** A lost stream is being reopened under the same session (the Talk button says "Reconnecting…"). */
  const [reconnecting, setReconnecting] = useState(false);
  /** Why, and how long until the next try. */
  const [retryWait, setRetryWait] = useState<RetryWait | null>(null);
  /** Counts the reopens, so the stream's effect runs again for each. */
  const [reopens, setReopens] = useState(0);
  /** How many reopens in a row have failed: a stream that reaches its first snapshot starts the count over. */
  const attempts = useRef(0);
  const handle = useRef<VoiceStreamHandle | null>(null);
  /** Whether the microphone is paused (the system took it, or the page was hidden and it went quiet) while the stream stays open. */
  const [micState, setMicState] = useState<MicState>({ paused: false });
  const micPaused = micState.paused;
  /** Whether real sound of the open stream's microphone leaves the page: before it does, nothing says "Listening". */
  const [hearing, setHearing] = useState<MicHearing>('starting');
  /** A pause on a showing page has no "back when this page is" to wait for: it needs the person's Resume. */
  const pageVisible = usePageVisible();
  /** A pause on a showing page, or one whose reopen failed, needs the person's Resume: the one thing drawn above the composer while it lasts. */
  const needsResume = micState.paused && (micState.failure !== undefined || pageVisible);
  /** The microphone of the open stream, for Resume. */
  const micRef = useRef<MicSource | null>(null);
  /** "Mic back", for a moment after a paused microphone was reopened. */
  const [micNote, setMicNote] = useState<string | null>(null);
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
  /** The same, from the moment the browser says it began: words it only holds, or that wait for a tap, are not heard by anybody. */
  const deviceSounds = !useSyncExternalStore(silentVoice.subscribe, silentVoice.waits, () => false) && deviceVoice;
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
  const workNow = useRef({ working: false });
  const bargeRef = useRef<BargeWiring | null>(null);
  /** Who is making the machine's voice heard: the reading of a whole reply, and the lines said while the ferret works. */
  const voices = useRef({ reading: false, lines: false });

  // The screen stays awake while voice mode is on (a phone on a desk).
  useScreenAwake();
  // The sound output: the one made inside the tap, else one now (a browser without audio has none, and the device reads).
  const [player] = useState<PausableReplyPlayer | undefined>(() => {
    if (given !== undefined) return given;
    try {
      return createPlayer();
    } catch {
      return undefined;
    }
  });
  useEffect(() => () => player?.close(), [player]);
  const replyState = useRef<ReplyState | undefined>(undefined);
  // One voice for the whole session, kept across every stream it opens (see `use-session-voice.ts`).
  /** This device's own voice, which says the live lines when it has the call (V1). */
  const [device] = useState(deviceSpeaker);
  const {
    voice: sessionVoice,
    deviceCall,
    waiting,
    catchingUp,
    carry,
    goneSentence,
  } = useSessionVoice(machine, device);
  // ONE VOICE FOR THE WHOLE CALL, decided once, before the first sound, by what the stream says of the machine's voice (`session-voice.ts`).
  /** The person takes this machine's voice also where it is too slow to speak without gaps (remembered on this device, per machine). */
  const anyway = useAnywayVoice(client, session);
  // This device's own voice reads the replies when the person chose it (Settings › Voice mode › Reply voice source): the machine's
  // voice is then never asked, exactly as for a device that cannot play it, and nothing is said about a failure.
  const voiceSettings = useLiveVoiceSettings(useDeviceVoiceSettingsStore()).settings;
  const replyOnPhone = voiceSettings.replyOnPhone;
  const phoneVoice = useRef(replyOnPhone);
  phoneVoice.current = replyOnPhone;
  const voicePicks = useRef(voiceSettings);
  voicePicks.current = voiceSettings;
  // ONE reading voice for the whole session, not one per stream: a reading waits through a reconnect and goes on in the next stream.
  const {
    stream: sharedStream,
    wholeVoice,
    machineReply,
    speaker,
  } = useSessionSpeaker({
    handle,
    player,
    sessionVoice,
    phoneVoice,
    replyState,
    waiting,
    reader,
    voices,
    setMachineVoice,
    barge: bargeRef,
  });

  // The stream opens in its class and stays; only a sustained failure of a ready, idle stream steps it down, once (`use-class-switch.ts`).
  const { streamClass, steppedDown, classNow } = useClassSwitch({
    classSwitch,
    switchWaitMs,
    unitsSent: () => handle.current?.unitsSent() ?? 0,
    scanned,
    machineVoice,
    inFlight,
    ready: !reconnecting && scanned !== undefined && state !== 'loading',
    ferretWorking: turn?.live === true && turn.state === 'working',
  });
  /** What the stream effect last ran for: its cleanup tells a class switch (same session, new class) from the person leaving. */
  const place = useRef({ session, streamClass, anyway: false });
  place.current = { ...place.current, session, streamClass };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reopens` only re-runs the effect, to open the next stream after a lost one.
  useEffect(() => {
    if (client.socket === undefined) {
      store.end(ferretId, 'This browser cannot open a voice stream to the machine.');
      return undefined;
    }
    place.current.anyway = false;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let turnNumber = 0;
    const watchRefusal = createRefusalWatch(client, ferretId, store, () => disposed);
    let draftState: DraftState = NO_DRAFTS;
    // When this screen first drew each turn: a message with the turn's words written after it is the turn's message, whatever
    // send id it carries (`live-draft.tsx`). Stamped here because the reducer is pure and rebuilds its drafts; one stamped copy per
    // reducer draft, so a draft keeps its identity between looks (the call bar's expired chips are remembered by it).
    const firstSeen = new Map<number, number>();
    const stamped = new WeakMap<LiveDraft, LiveDraft>();
    const stamp = (draft: LiveDraft): LiveDraft => {
      const known = stamped.get(draft);
      if (known !== undefined) return known;
      const seenAt = firstSeen.get(draft.turn) ?? Date.now();
      firstSeen.set(draft.turn, seenAt);
      const copy = { ...draft, seenAt };
      stamped.set(draft, copy);
      return copy;
    };
    const showDrafts = (next: DraftState): void => {
      if (next === draftState) return;
      draftState = next;
      if (!disposed) {
        const shown = next.drafts.map(stamp);
        noteRejected(shown);
        setDrafts(shown);
      }
    };
    /** Whether the machine had a turn open and unanswered at its last snapshot: what a restart takes with it. */
    let turnOpen = false;
    // A line said before the call has decided whose voice reads it (the machine's voice is still loading) waits here for that
    // (`session-voice.ts` says how long), instead of being handed to a machine that may not speak in this call.
    const held = new Set<{ readonly cancel: () => void; readonly ended: (outcome: LineOutcome) => void }>();
    const dropHeld = (outcome: LineOutcome): void => {
      const now = [...held];
      held.clear();
      for (const each of now) {
        each.cancel();
        each.ended(outcome);
      }
    };
    const workStop = createWorkStop(setInterrupted, () => disposed);
    const cutSpeech = (): void => {
      dropHeld('dropped');
      reader.stop('person');
      lines?.hush();
      // Everything the turn still had to say is dropped, on the phone's own voice as well: nothing is finished or resumed.
      deviceLive.hush();
      store.cutLive(ferretId);
      workStop.cut();
    };
    // A turn was SENT over the old answer: the answer ends, with nothing told to the ferret (its message has gone; a cut note now would be
    // a second turn) and nothing that falls on the new turn (`store.cutLive` would silence the new answer whole).
    const retireSpeech = (): boolean => {
      // The page's live reader marks the answer as over (what stands before the next user row is never said), with no cut note to the ferret.
      // With the sent turn's own row already on the page there is no old answer: nothing is hushed, and a pause the person's voice made is given back.
      if (!store.cutLive(ferretId, 'retire')) {
        player?.resume?.();
        return false;
      }
      // Every line still waiting is hushed too, whether any sound was heard or not.
      dropHeld('hushed');
      reader.stop('automatic');
      lines?.quiet();
      deviceLive.quiet();
      return true;
    };
    const barge = createBargeWiring({
      retire: retireSpeech,
      pause: () => player?.pause?.(),
      resume: () => player?.resume?.(),
      stop: turn => (turn === undefined ? cutSpeech() : opened.voiced(turn, cutSpeech)), // a voiced stop names its turn
      // The ferret's turn is stopped as speech wins (its unsaid rest dropped, the speech stopped too): Claude Code rewinds the cancelled
      // words into the box, and only this stop's rewind is the daemon's to finish (a person's Interrupt leaves them as their draft).
      interruptWork: turn => {
        // Only once the machine ANSWERED that it stopped the turn is the daemon told (it then sends this turn's stop plain: one turn,
        // one interrupt). No hook, a refusal or a failed request leaves its vouched stop a send-now: the owner's stop is never lost.
        const stop = interruptNow.current?.(ferretId, 'speech-wins');
        workStop.asked(afterStopped(stop, () => handle.current?.interruptedTurn(turn)));
      },
      notActed: (turn, why) => console.info('[voice-mode] words not acted on', { turn, why }),
    });
    bargeRef.current = barge;
    // Talking over the phone's own voice (V3): its own detector and its own echo check, per stream. Counts only are logged.
    setEcho('checking');
    const phoneBarge = createPhoneBargeIn(result => {
      setEcho(result.verdict);
      console.info('[voice-mode] echo check', result.verdict, { units: result.units, loudUnits: result.loudUnits });
    });
    const lines =
      player === undefined
        ? undefined
        : createLiveLines({
            stream: sharedStream,
            replyState: machineReply,
            player,
            onMark: readingMark.set,
            onWaiting: waiting.lines,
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
        deviceLineOptions(
          device,
          voicePicks.current,
          typeof navigator === 'undefined' ? 'en-US' : navigator.language,
          !phoneVoice.current,
        ),
      onActive: active => {
        // From its first word on this device has the call: the machine's voice can be taken only from the next one.
        if (active) sessionVoice.deviceBegan();
        if (!disposed) setDeviceLines(active);
      },
    });
    const voiceFor = () => (lines === undefined || wholeVoice() === 'device' ? deviceLive : lines);
    /** This device has the call and no voice to read it with: the words stay text. */
    const isMute = (): boolean => !phoneVoice.current && sessionVoice.device()?.mute === true;
    // A muted reply voice refuses the line at the door: nothing is queued, and the end-of-turn reading (silent too) says it was read.
    store.attachLive(ferretId, {
      say: (line, ended) => {
        if (replyMutedNow.current) return false;
        if (wholeVoice() === 'device' || sessionVoice.decided()) return !isMute() && voiceFor().say(line, ended);
        const entry = {
          ended,
          cancel: sessionVoice.whenDecided(() => {
            held.delete(entry);
            if (disposed) ended('unplayed');
            else if (replyMutedNow.current || isMute() || !voiceFor().say(line, ended)) ended('dropped');
          }),
        };
        held.add(entry);
        sessionVoice.lineWaits();
        return true;
      },
      outdate: ids => {
        lines?.outdate(ids);
        deviceLive.outdate(ids);
      },
      quiet: () => {
        dropHeld('hushed');
        lines?.quiet();
        deviceLive.quiet();
      },
    });
    const backlog = backlogWatch();
    classNow.current = { inFlight: false, backlogged: false };
    // A new stream has been told nothing yet: the old one's counts must not stand in for it.
    setMicState({ paused: false });
    setHearing('starting');
    setScanned(undefined);
    setInFlight(false);
    setBehind(false);
    setDrafts([]);
    const mic = createMic();
    micRef.current = mic;
    // The new connection starts with the Mute that is on screen now; later changes are told below, once each.
    applied.current = userMutedNow.current;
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
        ...speakerStart(voicePicks.current),
        // A call this device has already got asks the machine for no voice: it would load one for nobody, or speak beside this one.
        ...(player === undefined || sessionVoice.device() !== undefined
          ? {}
          : {
              // A call that is the machine's stays the machine's: what was measured of its first half never stops the second.
              reply: anyway.current() || sessionVoice.decided() ? ('machine_anyway' as const) : ('machine' as const),
            }),
      },
      mic,
      {
        onReply: (state, why) => {
          replyState.current = state;
          sessionVoice.onReply(state, why);
        },
        onSpeech: line => {
          sessionVoice.onSpeech(line);
          speaker?.onSpeech(line);
          lines?.onSpeech(line);
        },
        // What was really heard when the stream ends, told before anyone learns it is over: a line the player had not yet sounded is read again.
        onHeardCut: heard => {
          speaker?.onStreamCut(heard);
          lines?.onStreamCut(heard);
        },
        // The words' timings (S4) reach whoever marks the words said: the reading and the live lines each keep their own.
        onLineWords: words => {
          barge.spoken(words.text, words);
          speaker?.onWords(words);
          lines?.onWords(words);
        },
        onSnapshot: (snapshot: StreamSnapshot) => {
          if (disposed) return;
          barge.snapshot(snapshot);
          showDrafts(draftOnSnapshot(draftState, snapshot));
          setState(snapshot.state);
          turnOpen = turnInFlight(snapshot);
          setInFlight(turnOpen);
          setBehind(snapshot.behind === true);
          classNow.current = {
            inFlight: turnOpen,
            backlogged: backlog.observe({
              nowMs: Date.now(),
              sent: handle.current?.unitsSent() ?? 0,
              scanned: snapshot.scanned,
              idle: snapshot.state === 'listening' || snapshot.state === 'muted',
              behind: snapshot.behind === true,
            }),
          };
          setScanned(snapshot.scanned);
          // Only a HEALTHY start starts the reconnect count over: a `loading` frame (the machine sends it before it has claimed the
          // ferret or warmed up) or a fatal one proves nothing, so a machine that keeps failing warmup runs out of tries.
          if (snapshot.error === undefined && snapshot.state !== 'loading') {
            attempts.current = 0;
            setReconnecting(false);
          }
          if (snapshot.turn !== turnNumber) {
            turnNumber = snapshot.turn;
            setOutcome(null);
          }
          if (snapshot.last !== undefined) {
            setOutcomeTurn(snapshot.last.turn);
            setOutcome(outcomeSentence(snapshot.last));
          }
          watchRefusal(snapshot.last);
        },
        // The live words fill the grey draft bubble (above the composer) until the chat has the real message.
        onWords: words => {
          showDrafts(draftOnWords(draftState, words));
          barge.words(words);
        },
        onEnded: ended => {
          if (disposed) return;
          handle.current = null;
          // A turn that was open when the stream dropped is gone (the machine's memory held it): the person is told.
          const lost = lostATurn(ended, turnOpen);
          if (shouldReconnect(ended)) {
            attempts.current += 1;
            if (attempts.current > RECONNECT_ATTEMPTS) {
              store.end(ferretId, withRestartNote(gaveUpSentence(ended, machine), lost), undefined, true);
              return;
            }
            if (lost) {
              setOutcomeTurn(turnNumber);
              setOutcome(lostSentence(ended.code));
            }
            setReconnecting(true);
            const delay = reconnectMs(attempts.current);
            setRetryWait({ ms: delay, crowded: tooManyConnections(ended) });
            // The same session opens a new stream. First ask the machine whether it has speech at all: one that does not gets the
            // install offer, not a loop of refused streams.
            retryTimer = setTimeout(() => {
              if (disposed) return;
              if (client.call === undefined) {
                setReopens(count => count + 1);
                return;
              }
              void readVoiceEngine(apiClientOver(client as VoicePluginClient)).then(
                view => {
                  if (disposed) return;
                  if (view.state === 'ready') setReopens(count => count + 1);
                  else
                    store.end(ferretId, `Voice mode needs speech installed on ${view.machine}.`, {
                      machine: view.machine,
                      sizeBytes: view.sizeBytes,
                      installing: view.state === 'installing',
                    });
                },
                () => {
                  if (!disposed) setReopens(count => count + 1);
                },
              );
            }, delay);
          } else if (ended.status !== undefined) {
            // Refused before it opened. A locked machine is asked again by Retry, whose own reads ask for the unlock.
            const said = ended.sentence ?? refusalSentence(4401, machine);
            store.end(ferretId, said, undefined, ended.status === 401 ? true : undefined);
          } else if (ended.sentence !== undefined) store.end(ferretId, ended.sentence);
          else if (ended.code !== 1000 && ended.code !== undefined)
            store.end(
              ferretId,
              withRestartNote(closeSentence({ ...ended, code: ended.code }, machine, 'voice mode'), lost),
            );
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
        muted: userMutedNow.current,
        ...(player === undefined ? {} : { player }),
        plays: () => wholeVoice() === 'machine' && sessionVoice.decided(),
        // Talking over the machine's voice stops it. Under the phone's own voice the page hears the real sound (`local`) while
        // zeros go upstream; the same 300 ms of speech stops it once the echo check has passed.
        onMicUnit: (samples, local, heardAtCapture, echo, raw, place) => {
          const heard = local ?? samples;
          // The waveform in the composer keeps moving under the phone's voice (a muted unit is zeros, so it draws flat).
          store.setLevel(ferretId, displayLevel(unitRms(heard)));
          // The machine's voice is being heard, whether it reads a whole reply or says a line the ferret just finished.
          // Only sound in the player when the unit was CAPTURED counts as the reply being heard (the mark sent upstream; this is
          // told after the encode): a turn said before the first sound must not cut the reply with its late words.
          const sounding = heardAtCapture ?? replyHeard(player);
          barge.unit(samples, live.current.machineVoice, workNow.current.working, sounding, echo, raw, place, lateMs());
          if (phoneBarge.push(heard, live.current.deviceVoice && !silentVoice.waits() && !live.current.machineVoice))
            cutPhone.current?.(true);
        },
      },
    );
    handle.current = opened;
    setStream(opened);
    const unlistenHearing = opened.onHearing(next => {
      if (!disposed) setHearing(next);
    });
    carry.give(lines);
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
      unlistenHearing();
      cutPhone.current = null;
      barge.release();
      disposed = true;
      clearTimeout(retryTimer);
      handle.current = null;
      micRef.current = null;
      setStream(null);
      store.attachLive(ferretId, null);
      dropHeld('unplayed');
      carry.keep(lines);
      // The panel leaves with a line still waiting or playing: nothing is polled any more, and the reader is told it was not played.
      lines?.dispose();
      waiting.lines(false);
      deviceLive.dispose();
      // The reading is the session's (it waits for the next stream): only the live lines of this stream are over.
      voices.current.lines = false;
      setMachineVoice(voices.current.reading);
      setDeviceLines(false);
      // A class switch reopens the SAME voice mode: it is not the person stopping, so the ferret is not told it is off.
      // So does a call that takes the machine's voice anyway.
      if (place.current.session === session && (place.current.streamClass !== streamClass || place.current.anyway))
        opened.reopen();
      else opened.stop();
    };
  }, [client, createMic, device, ferretId, machine, player, reader, reconnectMs, reopens, session, store, streamClass]);

  useEffect(() => {
    if (micNote === null) return undefined;
    const timer = setTimeout(() => setMicNote(null), MIC_NOTE_MS);
    return () => clearTimeout(timer);
  }, [micNote]);

  // A new reading starts a clean slate for the "stopped" note.
  useEffect(() => {
    if (reading) setInterrupted(false);
  }, [reading]);

  // The machine is told once per change; a new connection was told what is on screen when it was opened.
  useEffect(() => {
    if (applied.current === muted) return;
    applied.current = muted;
    if (muted) bargeRef.current?.release(); // a muted or paused microphone cannot time a pause out
    handle.current?.setMuted(muted);
  }, [muted]);

  // The same for a whole reply this device reads.
  useEffect(() => {
    if (deviceVoice) sessionVoice.deviceBegan();
  }, [deviceVoice, sessionVoice]);

  // Under the phone's own voice the microphone is heard here only; zeros go upstream until talking over it fires.
  useEffect(() => stream?.setLocalOnly(deviceSounds), [stream, deviceSounds]);

  const working = turn?.live === true && turn.state === 'working' && !muted;
  workNow.current = { working };
  // After Unmute "Muted" stays until real sound leaves the page, a moment later.
  const shown: StreamState = muted || hearing === 'muted' ? 'muted' : state;
  const speaking = machineVoice || deviceSounds;
  const status = statusSentence({
    machine,
    reconnecting,
    crowded: retryWait?.crowded === true,
    micState,
    pageVisible,
    speaking,
    machineVoice,
    echoPassed: echo === 'passed',
    interrupted,
    working,
    behind: behind && !muted,
    hearing,
    state,
    shown,
  });
  /** This device has the call by the call's own decision: the person who chose this device needs no reason for it. */
  const ownCall = replyOnPhone ? null : deviceCall;
  const playerNote =
    ownCall !== null
      ? ` ${deviceCallSentence(machine, ownCall)}`
      : player?.failed?.() === true && !replyOnPhone
        ? ` This device can no longer play ${machine}'s voice. Nothing is spoken; the words stay in the chat.`
        : '';
  // A sound over the reply that held no word is nothing to ask for again: not said beside the reply, nor once it is over.
  const uncaught = speaking && outcome === NOT_CAUGHT_SENTENCE;
  useEffect(() => {
    if (uncaught) setOutcome(null);
  }, [uncaught]);
  const shownOutcome = uncaught ? null : outcome;
  const catchingNote = catchingUp && !reconnecting ? ' Catching up…' : '';
  const sentence = `${status}${catchingNote}${shownOutcome === null ? '' : ` ${shownOutcome}`}${micNote === null ? '' : ` ${micNote}.`}${steppedDown ? ` ${SLOW_LINK_NOTE}` : ''}${playerNote}${goneSentence}`;
  const voice = speaking ? (machineVoice ? 'machine' : 'device') : 'none';
  const shownState: StreamState = working ? 'working' : shown;

  // The Talk button shows this; it is the whole of what voice mode draws.
  useEffect(() => {
    store.setStatus(ferretId, {
      state: shownState,
      voice,
      sentence,
      outcome: shownOutcome === null ? null : { turn: outcomeTurn, sentence: shownOutcome },
      reconnecting,
      ...(hearing === 'starting' ? { micStarting: true as const } : {}),
      ...(micPaused ? { micPaused: true as const } : {}),
      ...(behind && !muted ? { behind: true as const } : {}),
    });
  }, [
    store,
    ferretId,
    shownState,
    voice,
    sentence,
    shownOutcome,
    outcomeTurn,
    reconnecting,
    hearing,
    micPaused,
    behind,
    muted,
  ]);

  // The slots are handed the state the Talk button shows, and the call that ends voice mode.
  const end = () => store.end(ferretId);
  const slotProps = {
    ferretId,
    machine,
    state: working ? ('working' as const) : shown,
    stream,
    deviceReads: ownCall !== null,
    end,
    store,
    ...(canCall(client) ? { client } : {}),
  };

  return (
    <>
      {/* First: the lock's note and question take no height and lie over what stands BEFORE them. After a line they would cover it. */}
      <SlotOutlet props={slotProps} registry={voiceModeSlots.banner} />
      {reconnecting && retryWait !== null ? <RetryNote machine={machine} wait={retryWait} /> : null}
      <DeviceVoiceNote
        device={ownCall}
        machine={machine}
        reading={deviceSounds}
        takeAnyway={() => {
          anyway.take();
          if (!sessionVoice.again()) return 'next';
          place.current.anyway = true;
          setReopens(count => count + 1);
          return 'now';
        }}
      />
      {needsResume ? (
        <p className="fy-voice-mode-notice" data-voice-mode-resume-notice="" role="status">
          <span>{status}</span>
          <Button data-voice-mode-resume="" onClick={() => void micRef.current?.resume?.()} type="button">
            <Mic aria-hidden="true" size={16} /> Resume
          </Button>
        </p>
      ) : null}
      <SlotOutlet props={slotProps} registry={voiceModeSlots.notices} />
    </>
  );
}

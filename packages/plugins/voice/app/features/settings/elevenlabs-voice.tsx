/**
 * Settings › Voice › Voice mode › Reply voice source: whether a ferret's spoken lines are read by Kokoro on the machine (the
 * default, free) or by an ElevenLabs voice on the owner's own account. ElevenLabs is optional and OFF until chosen here:
 *
 *   source → "On this machine" | "Phone's own voice" | "ElevenLabs"  (choosing ElevenLabs first SHOWS the cost sentence and
 *                                                         waits for one clear yes; nothing is saved before it. Going back asks nothing)
 *                                                        (the machine's two write `replyVoice.provider` in voice.yaml; the daemon HOLDS
 *                                                         the move to ElevenLabs until the owner confirms it, and this says so. The
 *                                                         phone's own voice is this DEVICE's choice, kept in this browser, and needs no
 *                                                         download)
 *   key    → the Speed-ups key row for `ELEVENLABS_API_KEY` (write-only: pasted once, never shown again, Test is free)
 *   voice  → "Load my voices" reads the account's list (one use of the key, nothing spoken, nothing billed); picking one
 *            writes its id and name
 *   today  → characters spoken so far against the day's limit, so a bill is never a surprise
 *
 * WHAT LEAVES THE MACHINE is said in the row: the text of each spoken line, to ElevenLabs. Never your voice, never the chat.
 */
import { AlertTriangle, ListMusic } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  ELEVENLABS_COST_SENTENCE,
  ELEVENLABS_PATH,
  type ElevenLabsStatus,
  ElevenLabsStatusSchema,
  type ElevenLabsVoice,
  type ElevenLabsVoices,
  ElevenLabsVoicesSchema,
  type ReplyProvider,
} from '../../../contract/index.ts';
import {
  DEFAULT_REPLY_VOICE_CHOICE,
  readReplyVoice,
  type ReplyVoiceChoice,
  type ReplyVoicePatch,
  withReplyVoice,
} from '../../lib/reply-voice-config.ts';
import {
  changeRefusalSentence,
  type DaemonConnection,
  fileIsPending,
  HELD_SAVE_WORDS,
  heldSaveWords,
  readConfigFile,
  Segmented,
  SelectBox,
  SettingRow,
  writeConfigFile,
} from '../../shell-voice.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { SpeedupKeyRow, type SpeedupClientFactory } from '../speedups/key-row.tsx';
import { PHONE_VOICE_NAME, PhoneVoiceHearIt } from './phone-voice.tsx';
import { HearIt, type HearItProps } from './reply-voice.tsx';
import type { VoiceEngineClient } from './voice-engine-api.ts';

const VOICE_FILE = 'voice.yaml';
/** What a read that fails says (the source is not known, so none is shown chosen). */
const READ_WORDS = 'Could not read what is in use (voice.yaml): ';
/** What a status read that fails says (the voice in effect is not known, so none is shown chosen). */
const STATUS_WORDS = 'Could not read which voice is in use (ElevenLabs status): ';
const number = (value: number): string => value.toLocaleString('en-US');
const reason = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** What a read of voice.yaml made NOW says: known (a file that checks, in effect or waiting) or not known (a read that failed, an invalid or unparsable file). */
export type FreshRead =
  | { readonly known: true; readonly provider: ReplyProvider; readonly pending: boolean }
  | { readonly known: false };

/** The words every Voice form says for a file that does not check (one sentence, the same everywhere). */
const FILE_PROBLEM_WORDS = 'voice.yaml has a problem; fix it in the Files panel first.';

/** How a save ended, judged by the PUT alone: `applied` (in effect), `pending` (held for the owner) or `false` (refused or failed). */
export type ReplySaveOutcome = 'applied' | 'pending' | false;

export interface ReplyVoiceSourceState {
  /** What `voice.yaml` SAYS. While `filePending` it is what is saved, not what is in effect. */
  readonly choice: ReplyVoiceChoice;
  /** The file holds a change for the owner's confirm: nothing in this form is in effect on our word until it is confirmed. */
  readonly filePending: boolean;
  /** True once voice.yaml has been read (or a save has said what it holds): until then no source is known, so none is shown chosen. */
  readonly fileKnown: boolean;
  readonly status: ElevenLabsStatus | null;
  /**
   * The voice provider IN EFFECT, as the machine's status says it (the version the voice stream speaks with, never the file's text).
   * `null` while a read is out, after one that failed, and from a daemon that does not say it: the row then names no voice.
   */
  readonly inEffect: ReplyProvider | null;
  /** The last provider the machine said was in effect, kept while a newer read is out so the page below does not jump. */
  readonly lastInEffect: ReplyProvider | null;
  /** A read of the status is out (on opening, after a save, after a frame): the row says "Checking…". */
  readonly reading: boolean;
  readonly voices: ElevenLabsVoices | null;
  readonly busy: 'saving' | 'loading' | null;
  readonly error: string | null;
  /** Said while a change waits: after this form's own held save, or (the shared generic words) when the file is read waiting. */
  readonly pending: string | null;
  /** A read that failed after a save (or on opening), on its own line: it changes neither a save's answer nor the phone voice. */
  readonly readProblem: string | null;
  /** The read of the status (which voice is in effect) failed: said with its reason, and "Try again" reads both again. */
  readonly statusProblem: string | null;
  /**
   * Reads voice.yaml NOW and then which voice is in effect (a press's own fresh answer): what the page believes may be out of date,
   * never the money rule's ground. It answers with the file's read; the status read only decides what is named as in use.
   */
  readonly refresh: () => Promise<FreshRead>;
  /** Writes the change; the outcome is the PUT's alone. */
  readonly save: (patch: ReplyVoicePatch) => Promise<ReplySaveOutcome>;
  readonly loadVoices: () => Promise<void>;
}

/** What the machine's `voice.yaml` and ElevenLabs status say, and the three acts a person has here. */
export function useReplyVoiceSource(client: VoiceEngineClient | null): ReplyVoiceSourceState {
  const [fileChoice, setFileChoice] = useState<ReplyVoiceChoice>(DEFAULT_REPLY_VOICE_CHOICE);
  const [filePending, setFilePending] = useState(false);
  const [fileKnown, setFileKnown] = useState(false);
  const [status, setStatus] = useState<ElevenLabsStatus | null>(null);
  const [inEffect, setInEffect] = useState<ReplyProvider | null>(null);
  const [lastInEffect, setLastInEffect] = useState<ReplyProvider | null>(null);
  const [reading, setReading] = useState(client !== null);
  const statusTicket = useRef(0);
  const [voices, setVoices] = useState<ElevenLabsVoices | null>(null);
  const [busy, setBusy] = useState<'saving' | 'loading' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The words of THIS form's own held save (they name what waits); stay until the next save or until a read says nothing waits.
  const [ownHeld, setOwnHeld] = useState<string | null>(null);
  const [readProblem, setReadProblem] = useState<string | null>(null);
  const [statusProblem, setStatusProblem] = useState<string | null>(null);
  // Only the newest read counts.
  const ticket = useRef(0);

  // `forget`: a read that fails (or finds a file that does not check) makes the source UNKNOWN; right after a save the answer already
  // stands on the PUT, so a failing read then says so on its own line and changes nothing else.
  const readAgain = useCallback(
    async (said: string, forget = true): Promise<FreshRead> => {
      if (client === null) return { known: false };
      const mine = ++ticket.current;
      try {
        const file = await readConfigFile(client, VOICE_FILE);
        const choice = file.state === 'invalid' ? null : readReplyVoice(file.text);
        if (choice === null) {
          if (ticket.current === mine) {
            setFileKnown(false);
            setFilePending(false);
            setReadProblem(FILE_PROBLEM_WORDS);
          }
          return { known: false };
        }
        const pending = fileIsPending(file);
        if (ticket.current === mine) {
          setFileChoice(choice);
          setFilePending(pending);
          setFileKnown(true);
          if (!pending) setOwnHeld(null);
          setReadProblem(null);
        }
        return { known: true, provider: choice.provider, pending };
      } catch (cause) {
        if (ticket.current === mine) {
          setReadProblem(`${said}${reason(cause)}`);
          if (forget) setFileKnown(false);
        }
        return { known: false };
      }
    },
    [client],
  );

  // The ElevenLabs status says which voice is IN EFFECT. While a read is out, or after one that failed, none is: only the newest read counts.
  const readStatus = useCallback(async (): Promise<{ readonly failure?: string }> => {
    if (client === null) return {};
    const mine = ++statusTicket.current;
    setReading(true);
    setInEffect(null);
    setStatusProblem(null);
    try {
      const read = await client.request(ELEVENLABS_PATH, ElevenLabsStatusSchema, { quiet: true });
      if (statusTicket.current === mine) {
        setStatus(read);
        setInEffect(read.provider ?? null);
        setLastInEffect(read.provider ?? null);
        setReading(false);
      }
      return {};
    } catch (cause) {
      if (statusTicket.current === mine) {
        setLastInEffect(null);
        setReading(false);
        setStatusProblem(`${STATUS_WORDS}${reason(cause)}`);
      }
      return { failure: reason(cause) };
    }
  }, [client]);

  // A press reads the file and, beside it, which voice is in effect: nothing is named as in use until that read has answered, and a
  // press NEVER waits for it (a status that does not answer must not hold the press that leaves the paid voice).
  const refresh = useCallback(async (): Promise<FreshRead> => {
    const read = await readAgain(READ_WORDS);
    void readStatus();
    return read;
  }, [readAgain, readStatus]);

  useEffect(() => {
    if (client === null) return undefined;
    void readAgain(READ_WORDS);
    void readStatus();
    // The kernel says the file moved (confirmed, discarded or edited elsewhere): read it again.
    const stop = (client as { onFileChanged?: (path: string, listener: () => void) => () => void }).onFileChanged?.(
      VOICE_FILE,
      () => {
        void readAgain(READ_WORDS);
        void readStatus();
      },
    );
    return () => {
      stop?.();
    };
  }, [client, readAgain, readStatus]);

  const save = useCallback(
    async (patch: ReplyVoicePatch): Promise<ReplySaveOutcome> => {
      if (client === null) return false;
      setBusy('saving');
      setError(null);
      let outcome: 'applied' | 'pending';
      let putSent = false;
      let statusReading: Promise<{ readonly failure?: string }> | null = null;
      try {
        const file = await readConfigFile(client, VOICE_FILE);
        const text = withReplyVoice(file.text, patch);
        if (text === null) {
          setError('voice.yaml has a problem; fix it in the Files panel first.');
          return false;
        }
        putSent = true;
        const written = await writeConfigFile(client, VOICE_FILE, text, file.etag);
        outcome = written.outcome;
        // The answer is the PUT's alone. A change that was ALREADY waiting makes the person's own change wait with it (`joined`).
        ticket.current += 1;
        setFileChoice(readReplyVoice(text) ?? DEFAULT_REPLY_VOICE_CHOICE);
        setFilePending(written.outcome === 'pending');
        setFileKnown(true);
        setOwnHeld(written.outcome === 'pending' ? heldSaveWords(written.pending?.changes, fileIsPending(file)) : null);
        setReadProblem(null);
      } catch (cause) {
        setError(changeRefusalSentence(cause));
        return false;
      } finally {
        // The moment the PUT has answered (or was refused, or got no answer: it may have been applied all the same) the voice
        // highlighted is no longer one the machine said: drop it ("Checking…") and read the status at once, beside the file.
        if (putSent) statusReading = readStatus();
        setBusy(null);
      }
      // What the machine says now is read separately: a read that fails says so on its own line and changes nothing above.
      const [read, statusRead] = await Promise.all([
        readAgain('Saved, but voice.yaml could not be read again: ', false),
        statusReading ?? readStatus(),
      ]);
      if (statusRead.failure !== undefined && read.known)
        setReadProblem(`Saved, but the ElevenLabs status could not be read again: ${statusRead.failure}`);
      return outcome;
    },
    [client, readAgain, readStatus],
  );

  const loadVoices = useCallback(async (): Promise<void> => {
    if (client === null) return;
    setBusy('loading');
    setError(null);
    try {
      setVoices(await client.request(`${ELEVENLABS_PATH}/voices`, ElevenLabsVoicesSchema));
    } catch (cause) {
      setError(reason(cause));
    } finally {
      setBusy(null);
    }
  }, [client]);

  const pending = ownHeld ?? (filePending ? HELD_SAVE_WORDS : null);
  return {
    choice: fileChoice,
    filePending,
    fileKnown,
    status,
    inEffect,
    lastInEffect,
    reading,
    voices,
    busy,
    error,
    pending,
    readProblem,
    statusProblem,
    refresh,
    save,
    loadVoices,
  };
}

/** A press is a press on a CHOICE (its label or its radio), never on the empty edge of the group. */
const isChoice = (target: EventTarget): boolean =>
  target instanceof Element && target.closest('label, input[type="radio"]') !== null;

/** What the picker offers: the machine's two sources, and this device's own voice between them. */
type SourceId = ReplyProvider | 'phone';
const SOURCES: readonly { readonly id: SourceId; readonly label: string }[] = [
  { id: 'kokoro', label: 'On this machine' },
  { id: 'phone', label: PHONE_VOICE_NAME },
  { id: 'elevenlabs', label: 'ElevenLabs' },
];

function VoicePicker({ state }: { readonly state: ReplyVoiceSourceState }) {
  const { choice, voices, busy } = state;
  const listed: readonly ElevenLabsVoice[] = voices?.voices ?? [];
  const chosen = choice.voiceId;
  // The saved voice is always an option, even before the list was loaded or when the account no longer lists it.
  const options = [
    ...(chosen !== undefined && !listed.some(voice => voice.id === chosen)
      ? [{ value: chosen, label: choice.voiceName ?? chosen }]
      : []),
    ...listed.map(voice => ({
      value: voice.id,
      label: voice.category === undefined ? voice.name : `${voice.name} · ${voice.category}`,
    })),
  ];
  return (
    <div className="fy-vs-field" data-voice-eleven-picker="">
      {options.length > 0 && (
        <SelectBox
          className="fy-vs-wide min-h-[44px]"
          id="reply-voice-elevenlabs-voice"
          label="ElevenLabs voice"
          value={chosen ?? ''}
          placeholder="Choose a voice…"
          options={options}
          onChange={id => {
            const picked = listed.find(voice => voice.id === id);
            if (picked !== undefined) void state.save({ voice: { id: picked.id, name: picked.name } });
          }}
        />
      )}
      <button
        type="button"
        className="kt-btn"
        disabled={busy !== null}
        onClick={() => void state.loadVoices()}
        data-voice-eleven-load=""
      >
        <ListMusic size={14} aria-hidden="true" /> {busy === 'loading' ? 'Loading…' : 'Load my voices'}
      </button>
    </div>
  );
}

export interface ReplyVoiceSourceRowProps {
  readonly state: ReplyVoiceSourceState;
  readonly machine: string;
  readonly connection: DaemonConnection;
  readonly createClient?: SpeedupClientFactory | undefined;
  /** Whether speech to text is installed too: only then can a stream open to speak the sample. */
  readonly speechReady: boolean;
  readonly hear?: Omit<HearItProps, 'machine'> | undefined;
}

export function ReplyVoiceSourceRow({
  state,
  machine,
  connection,
  createClient,
  speechReady,
  hear,
}: ReplyVoiceSourceRowProps) {
  const {
    choice,
    status,
    busy,
    error,
    pending,
    filePending,
    fileKnown,
    readProblem,
    statusProblem,
    inEffect,
    lastInEffect,
    reading,
  } = state;
  const device = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const onPhone = device.settings.replyOnPhone;
  // ElevenLabs was picked and the cost is on screen: nothing is saved until the person says yes to it.
  const [pickedAsk, setAsking] = useState(false);
  const asking = pickedAsk;
  // The phone's own voice is this device's own choice, known without the file; a machine source is shown chosen only when the machine
  // SAID it is in effect (its status, not the file's text: a change that waits is not in effect). While a read is out, none is.
  const source: SourceId | '' = onPhone ? 'phone' : (inEffect ?? '');
  // What waits for the owner is a different voice from the one in effect: it is named, and the way back is a button.
  const waitsFor =
    filePending && fileKnown && inEffect !== null && choice.provider !== inEffect ? choice.provider : null;
  // The ElevenLabs rows below (key, voice, usage) follow the LAST voice the machine said was in effect, so they do not jump while it is read again.
  const eleven = !onPhone && lastInEffect === 'elevenlabs';
  // Said when "Use ElevenLabs" was pressed and nothing could be written because something already waits.
  const [joinedNote, setJoinedNote] = useState(false);
  // The press number of this row, and whether the latest press is still reading voice.yaml.
  const press = useRef(0);
  const [checking, setChecking] = useState(false);
  // Leaving the row or the page while a press reads: it stops too, nothing is saved behind the person's back.
  useEffect(
    () => () => {
      press.current += 1;
    },
    [],
  );
  // Said again for somebody else's change: it goes when the file stops waiting.
  useEffect(() => {
    if (!filePending) setJoinedNote(false);
  }, [filePending]);
  /**
   * THE ONE PLACE this device's own voice is left, and only on an answer made fresh for THIS press: the save this press made came back
   * `applied`, or a read of voice.yaml made after the press worked, is in effect (not waiting, not invalid) and already says the voice
   * pressed. What the page believes may be out of date (a frame lost, a read that failed): it is never the ground. Anything else: stay.
   */
  const reach = async (next: ReplyProvider, mine: number, yes = false): Promise<void> => {
    setChecking(true);
    const fresh = await state.refresh();
    // THE LAST PRESS WINS: a newer press (or leaving the row) took the number while this one read, so this one stops here, says
    // nothing and saves nothing. The check and the start of the save below share one turn (no await between), so no press slips in.
    if (press.current !== mine) return;
    setChecking(false);
    // SECOND RULE, beside the last press: THE ONLY WAY to a write that names ElevenLabs is the yes button of the cost question (`yes`
    // is true only from `accept`). A press on the ElevenLabs choice never saves: it asks the question whenever the file is not known
    // or says anything but ElevenLabs in effect, and does nothing when ElevenLabs is already what the machine uses.
    if (next === 'elevenlabs' && !yes) {
      if (!fresh.known || fresh.provider !== 'elevenlabs') setAsking(true);
      return;
    }
    if (!fresh.known) return;
    if (fresh.provider === next) {
      if (!fresh.pending) device.update({ replyOnPhone: false });
      else if (next === 'elevenlabs') setJoinedNote(true);
      return;
    }
    const outcome = await state.save({ provider: next });
    if (outcome === 'applied' && press.current === mine) device.update({ replyOnPhone: false });
  };
  /** EVERY press takes a new number (a choice, "Not now", the question opening again, "Use ElevenLabs"); an older press stops at its next turn. */
  const takePress = (): number => {
    press.current += 1;
    setChecking(false);
    return press.current;
  };
  const choose = (next: SourceId): void => {
    const mine = takePress();
    if (next === 'elevenlabs' && (onPhone || !fileKnown || choice.provider !== 'elevenlabs')) {
      setAsking(true);
      return;
    }
    setAsking(false);
    setJoinedNote(false);
    if (next === 'phone') {
      device.update({ replyOnPhone: true });
      return;
    }
    void reach(next, mine);
  };
  /**
   * A press on a choice the page already shows selected raises no change event, so it is handled here. ElevenLabs shown in effect
   * while the FILE does not say it (another voice waits) is asked the way every other press on ElevenLabs is: `choose` decides, on
   * the file as in the reviewed rules, never on the highlight. Every other press on the selected choice is only a press (a number).
   */
  const pressedSelected = (target: EventTarget): void => {
    const pressed = target instanceof Element ? target.closest('label')?.querySelector('input')?.value : undefined;
    // A click on a choice that is switched off (a save is out) is only a press: it never opens the question.
    if (
      busy !== 'saving' &&
      pressed === 'elevenlabs' &&
      source === 'elevenlabs' &&
      (!fileKnown || choice.provider !== 'elevenlabs')
    )
      choose('elevenlabs');
    else takePress();
  };
  const accept = (): void => {
    const mine = takePress();
    setAsking(false);
    void reach('elevenlabs', mine, true);
  };
  const decline = (): void => {
    takePress();
    setAsking(false);
  };
  const askId = useId();
  const noButton = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const wasAsking = useRef(false);
  // The question takes the focus when it opens (on "Not now", the safe answer, which reads the cost out as its description) and
  // gives it back to the source group when it closes, on the group itself: the choices are disabled while a save runs.
  useEffect(() => {
    if (pickedAsk) noButton.current?.focus();
    else if (wasAsking.current) group.current?.focus();
    wasAsking.current = pickedAsk;
  }, [pickedAsk]);
  const usage = status?.usage;
  // A change that waits is not in effect: there is nothing to hear yet.
  const ready = eleven && pending === null && !filePending && status?.keySet === true && choice.voiceId !== undefined;
  return (
    <SettingRow
      name="Reply voice source"
      hint={
        onPhone
          ? PHONE_VOICE_NAME
          : inEffect === null
            ? reading
              ? 'Checking'
              : 'Not known'
            : filePending
              ? `Waiting for you${waitsFor === null ? '' : `: ${waitsFor === 'elevenlabs' ? 'ElevenLabs' : 'On this machine'}`}`
              : inEffect === 'elevenlabs'
                ? 'ElevenLabs'
                : 'On this machine'
      }
      settingId="voice-mode-reply-source"
      wide
      dataAttributes={{ 'data-voice-reply-source': source === '' ? 'unknown' : source }}
      explanation={
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0">
            Who reads a ferret&apos;s spoken lines. The default is the free voice on {machine}. {PHONE_VOICE_NAME} is
            the voice already on this device: nothing to download, nothing leaves it, and only this device uses it.{' '}
            {ELEVENLABS_COST_SENTENCE}
          </p>
          <p className="m-0">
            If ElevenLabs is not ready or its limit for the day is reached, this device&apos;s own voice reads the line.
          </p>
        </div>
      }
    >
      <div className="fy-vs-body">
        <div
          ref={group}
          tabIndex={-1}
          className="outline-none"
          data-voice-reply-source-group=""
          // Pressing the choice that is ALREADY selected changes nothing and raises no event of its own, but it is still a press: it
          // overtakes an older press that is reading ("Phone's own voice" must work at once, whatever is still out).
          onClickCapture={event => {
            if (isChoice(event.target)) pressedSelected(event.target);
          }}
          onKeyDownCapture={event => {
            // A held Enter repeats: only the first key press is a press.
            if ((event.key === 'Enter' || event.key === ' ') && !event.repeat && isChoice(event.target))
              pressedSelected(event.target);
          }}
        >
          <Segmented<SourceId | ''>
            label="Reply voice source"
            value={source}
            disabled={busy === 'saving'}
            options={SOURCES.map(option => ({ id: option.id, label: option.label }))}
            onChange={next => {
              if (next !== '') choose(next);
            }}
          />
        </div>
        {asking && (
          <section
            className="fy-vs-note flex flex-col gap-2 text-fg"
            aria-label="Use ElevenLabs?"
            data-voice-eleven-ask=""
          >
            <p className="m-0" id={askId}>
              {ELEVENLABS_COST_SENTENCE}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="kt-btn max-md:min-h-[44px]"
                data-variant="primary"
                onClick={accept}
                data-voice-eleven-yes=""
              >
                Use ElevenLabs
              </button>
              <button
                type="button"
                className="kt-btn max-md:min-h-[44px]"
                ref={noButton}
                aria-describedby={askId}
                onClick={decline}
                data-voice-eleven-no=""
              >
                Not now
              </button>
            </div>
          </section>
        )}
        {onPhone && (
          <>
            <p className="fy-vs-note text-fg" data-voice-phone-note="">
              Replies are read in this device&apos;s own voice. Nothing is downloaded and the text never leaves this
              device. Pick which voice in Settings › Read aloud.
            </p>
            <PhoneVoiceHearIt />
          </>
        )}
        {pending !== null && (
          <p className="fy-vs-note" role="status" data-tone="warn" data-voice-reply-pending="">
            {pending}
            {joinedNote && filePending ? ' Your change waits with it.' : ''}
            {!onPhone && waitsFor === 'elevenlabs' && inEffect === 'kokoro' && (
              <span className="mt-2 flex">
                <button
                  type="button"
                  className="kt-btn max-md:min-h-[44px]"
                  disabled={busy === 'saving'}
                  onClick={() => choose('kokoro')}
                  data-voice-reply-keep=""
                >
                  Keep this machine&apos;s voice
                </button>
              </span>
            )}
          </p>
        )}
        {eleven && (
          <>
            <SpeedupKeyRow connection={connection} provider="elevenlabs" createClient={createClient} />
            <p className="fy-vs-note text-fg">
              {choice.voiceId === undefined ? 'No voice chosen yet.' : `Voice: ${choice.voiceName ?? choice.voiceId}.`}
            </p>
            {pending === null && !filePending && <VoicePicker state={state} />}
            {state.voices?.failure !== undefined && (
              <p
                role="alert"
                className="fy-vs-note"
                data-tone="warn"
                data-voice-eleven-failure={state.voices.failure.code}
              >
                <AlertTriangle size={14} aria-hidden="true" className="mr-1 inline align-text-bottom" />
                {state.voices.failure.sentence}
              </p>
            )}
            {usage !== undefined && (
              <p className="fy-vs-note" role="status" data-voice-eleven-usage={usage.usedChars}>
                Spoken today: {number(usage.usedChars)} of {number(usage.dailyChars)} characters. To change the limit,
                edit <code>replyVoice</code> in voice.yaml; raising it asks you to confirm.
              </p>
            )}
            {ready && speechReady && <HearIt machine={machine} maker="ElevenLabs" {...hear} />}
            {ready && !speechReady && <p className="fy-vs-note">Install speech on {machine} above to hear it.</p>}
          </>
        )}
        {(checking || reading) && (
          <p className="fy-vs-note m-0" role="status" data-voice-reply-checking="">
            Checking…
          </p>
        )}
        {(readProblem ?? statusProblem) !== null && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="fy-vs-note m-0" role="status" data-tone="warn" data-voice-reply-read-problem="">
              {readProblem ?? statusProblem}
            </p>
            {(!fileKnown || statusProblem !== null) && (
              <button
                type="button"
                className="kt-btn max-md:min-h-[44px]"
                disabled={busy === 'saving'}
                onClick={() => void state.refresh()}
                data-voice-reply-retry=""
              >
                Try again
              </button>
            )}
          </div>
        )}
        {error !== null && (
          <p role="alert" className="fy-vs-note" data-tone="warn">
            {error}
          </p>
        )}
      </div>
    </SettingRow>
  );
}

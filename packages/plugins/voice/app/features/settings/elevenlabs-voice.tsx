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
  ELEVENLABS_HELD_CHANGE,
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
  readConfigFile,
  readHeldChanges,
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
const number = (value: number): string => value.toLocaleString('en-US');
const reason = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

type Saved = { readonly kind: 'applied' } | { readonly kind: 'pending'; readonly message: string };

export interface ReplyVoiceSourceState {
  /** What is IN EFFECT: while ElevenLabs only waits for the owner this still says the voice that is reading. */
  readonly choice: ReplyVoiceChoice;
  /** The file names ElevenLabs but the machine holds that change: it is not on, and the cost has not been agreed to. */
  readonly waiting: boolean;
  readonly status: ElevenLabsStatus | null;
  readonly voices: ElevenLabsVoices | null;
  readonly busy: 'saving' | 'loading' | null;
  readonly error: string | null;
  /** Said when a change is saved but the machine holds it for the owner to confirm. */
  readonly pending: string | null;
  /** Writes the change; true when the machine took it (applied or held), false when it was refused or failed. */
  readonly save: (patch: ReplyVoicePatch) => Promise<boolean>;
  readonly loadVoices: () => Promise<void>;
}

/** What the machine's `voice.yaml` and ElevenLabs status say, and the three acts a person has here. */
export function useReplyVoiceSource(client: VoiceEngineClient | null): ReplyVoiceSourceState {
  const [fileChoice, setFileChoice] = useState<ReplyVoiceChoice>(DEFAULT_REPLY_VOICE_CHOICE);
  // A move to ElevenLabs the machine is holding for the owner (`GET /v1/config/status` lists voice.yaml with the cost sentence).
  const [heldToEleven, setHeldToEleven] = useState(false);
  const [status, setStatus] = useState<ElevenLabsStatus | null>(null);
  const [voices, setVoices] = useState<ElevenLabsVoices | null>(null);
  const [busy, setBusy] = useState<'saving' | 'loading' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (client === null) return undefined;
    let current = true;
    void readConfigFile(client, VOICE_FILE)
      .then(file => current && setFileChoice(readReplyVoice(file.text) ?? DEFAULT_REPLY_VOICE_CHOICE))
      .catch(() => undefined);
    void readHeldChanges(client)
      .then(held => current && setHeldToEleven(held.get(VOICE_FILE)?.includes(ELEVENLABS_HELD_CHANGE) === true))
      .catch(() => undefined);
    void client
      .request(ELEVENLABS_PATH, ElevenLabsStatusSchema, { quiet: true })
      .then(read => current && setStatus(read))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [client]);

  const save = useCallback(
    async (patch: ReplyVoicePatch): Promise<boolean> => {
      if (client === null) return false;
      setBusy('saving');
      setError(null);
      try {
        const file = await readConfigFile(client, VOICE_FILE);
        const text = withReplyVoice(file.text, patch);
        if (text === null) {
          setError('voice.yaml has a problem; fix it in the Files panel first.');
          return false;
        }
        const written = await writeConfigFile(client, VOICE_FILE, text, file.etag);
        // What the machine says now, not what was sent: other changes may still wait, and a move to ElevenLabs may be one.
        const again = await readConfigFile(client, VOICE_FILE);
        setFileChoice(readReplyVoice(again.text) ?? DEFAULT_REPLY_VOICE_CHOICE);
        setHeldToEleven((await readHeldChanges(client)).get(VOICE_FILE)?.includes(ELEVENLABS_HELD_CHANGE) === true);
        const saved: Saved =
          written.outcome === 'pending'
            ? {
                kind: 'pending',
                message: `Saved, but not in effect until you confirm it: ${(written.pending?.changes ?? []).join('; ')}.`,
              }
            : { kind: 'applied' };
        setPending(saved.kind === 'pending' ? saved.message : null);
        setStatus(await client.request(ELEVENLABS_PATH, ElevenLabsStatusSchema, { quiet: true }));
        return true;
      } catch (cause) {
        setError(changeRefusalSentence(cause));
        return false;
      } finally {
        setBusy(null);
      }
    },
    [client],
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

  // The file names ElevenLabs, the machine holds it, and nothing in effect says so: it waits, and the person has not yet seen the
  // cost HERE (a yes in this view leaves its own "saved, but not in effect" message, which is not asked again).
  const waiting = heldToEleven && pending === null;
  // While it only waits, the row says what IS reading: a held move is only listed when ElevenLabs was NOT in effect, so it is the
  // free voice. It must never look as if ElevenLabs were on.
  const choice = heldToEleven ? { ...fileChoice, provider: 'kokoro' as const } : fileChoice;
  return { choice, waiting, status, voices, busy, error, pending, save, loadVoices };
}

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
  const { choice, status, busy, error, pending, waiting } = state;
  const device = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const onPhone = device.settings.replyOnPhone;
  // ElevenLabs was picked and the cost is on screen: nothing is saved until the person says yes to it.
  const [pickedAsk, setAsking] = useState(false);
  // A change to ElevenLabs that the machine holds asks the same question, before anything else is saved.
  const asking = pickedAsk || waiting;
  const source: SourceId = onPhone ? 'phone' : choice.provider;
  const eleven = !onPhone && choice.provider === 'elevenlabs';
  const choose = (next: SourceId): void => {
    if (next === 'elevenlabs' && (onPhone || choice.provider !== 'elevenlabs')) {
      setAsking(true);
      return;
    }
    setAsking(false);
    if (next === 'phone') {
      device.update({ replyOnPhone: true });
      return;
    }
    device.update({ replyOnPhone: false });
    if (next !== choice.provider) void state.save({ provider: next });
  };
  const accept = (): void => {
    setAsking(false);
    if (waiting) {
      group.current?.focus();
      void state.save({ provider: 'elevenlabs' });
      return;
    }
    // Already on ElevenLabs on the machine (only this device was on its own voice): nothing to write. Otherwise save FIRST and leave
    // the phone's voice only once the machine took it, so a refused save keeps the person's choice.
    if (choice.provider === 'elevenlabs') {
      device.update({ replyOnPhone: false });
      return;
    }
    void state.save({ provider: 'elevenlabs' }).then(took => {
      if (took) device.update({ replyOnPhone: false });
    });
  };
  // "Not now" on a waiting change puts the file back to what is in effect, so nothing waits for it any more.
  const decline = (): void => {
    setAsking(false);
    if (waiting) {
      group.current?.focus();
      void state.save({ provider: 'kokoro' });
    }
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
  // A move the machine is holding is not in effect, so the machine would still speak in Kokoro: there is nothing to hear yet.
  const ready = eleven && pending === null && status?.keySet === true && choice.voiceId !== undefined;
  return (
    <SettingRow
      name="Reply voice source"
      hint={onPhone ? PHONE_VOICE_NAME : eleven ? 'ElevenLabs' : 'On this machine'}
      settingId="voice-mode-reply-source"
      wide
      dataAttributes={{ 'data-voice-reply-source': source }}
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
        <div ref={group} tabIndex={-1} className="outline-none" data-voice-reply-source-group="">
          <Segmented
            label="Reply voice source"
            value={source}
            disabled={busy === 'saving'}
            options={SOURCES.map(option => ({ id: option.id, label: option.label }))}
            onChange={choose}
          />
        </div>
        {asking && (
          <section
            className="fy-vs-note flex flex-col gap-2 text-fg"
            aria-label="Use ElevenLabs?"
            data-voice-eleven-ask=""
          >
            {waiting && (
              <p className="m-0" data-voice-eleven-waiting="">
                A change to use ElevenLabs is waiting for you. It is not on yet.
              </p>
            )}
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
          </p>
        )}
        {eleven && (
          <>
            <SpeedupKeyRow connection={connection} provider="elevenlabs" createClient={createClient} />
            <p className="fy-vs-note text-fg">
              {choice.voiceId === undefined ? 'No voice chosen yet.' : `Voice: ${choice.voiceName ?? choice.voiceId}.`}
            </p>
            <VoicePicker state={state} />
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
        {error !== null && (
          <p role="alert" className="fy-vs-note" data-tone="warn">
            {error}
          </p>
        )}
      </div>
    </SettingRow>
  );
}

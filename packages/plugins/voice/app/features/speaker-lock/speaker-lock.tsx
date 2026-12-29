/**
 * SPEAKER LOCK IN VOICE MODE (the page's half; the machine's is `daemon/lib/speaker/`). It fills V-0's `banner` slot beside the
 * composer and Settings › Voice mode, and nothing else in voice mode knows it exists:
 *
 *   - a small mark in the composer's row (`lock-mark.tsx`): learning, locked or asking (nothing when the lock is off);
 *   - ONE dismissable note, once per voice-mode session, when this machine cannot run the lock, or not yet: its model is still being
 *     downloaded (the note goes by itself when the lock joins the call, and once it holds the person's voice that is said, until they
 *     speak again), or that download failed;
 *   - the question, while the machine has one open: "Someone else is talking. Is that you?" with It's me / Let them in / Ignore
 *     them. A tap sends the answer frame and hides the card at once; the snapshot without `ask` confirms it. The machine speaks
 *     the question when its own voice is the reply voice; when the PHONE's voice is, this page speaks it, once per question.
 *
 * Words the lock did not send are drawn greyed by the live draft (`lib/voice-mode/draft.ts`), not here.
 */
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReplyState, SpeakerAnswer, SpeakerLevel, SpeakerSnapshot } from '../../../contract/index.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { type PanelSlotProps, voiceModeSettingsRows, voiceModeSlots } from '../../lib/voice-mode/slots.tsx';
import { type VoiceModeStore, useVoiceMode } from '../../lib/voice-mode/voice-mode-store.ts';
import { Button, SettingRow, SettingSwitch } from '../../shell-voice.ts';
import './speaker-lock.css';
import { attachClaimSender } from './claim.ts';
import { setLockMark } from './lock-mark.tsx';
import { StrictnessRow } from './strictness-row.tsx';
import { ASK_ANSWERS, NOTE_SENTENCES, SPEAKER_ASK_SENTENCE, type SpeakerNote, speakerView } from './speaker-view.ts';

/** "Only my voice": this device's choice, kept in this browser. OFF by default (owner 2026-12-25); read when a voice-mode stream starts. */
function SpeakerLockRow() {
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  return (
    <SettingRow
      settingId="voice-mode-speaker-lock"
      name="Only my voice"
      hint="Only the voice that started the call is sent. It can also drop your own short sentences."
      explanation="When on, voice mode learns your voice from the first seconds you speak after you press Talk, and keeps it in the machine's memory for that call only. When off, nothing judges whose voice it is. It applies the next time you turn voice mode on. This is this device's choice only."
      control={labelId => (
        <SettingSwitch
          checked={settings.lockToMyVoice}
          labelledBy={labelId}
          onChange={lockToMyVoice => update({ lockToMyVoice })}
        />
      )}
    />
  );
}

function SpeakerLockPanel({
  ferretId,
  stream,
  store,
  deviceReads = false,
}: PanelSlotProps & { readonly store: VoiceModeStore }) {
  const [speaker, setSpeaker] = useState<SpeakerSnapshot | undefined>(undefined);
  /** The question ids answered on THIS stream (the machine counts its questions up from 0 on each stream). */
  const [answered, setAnswered] = useState<ReadonlySet<number>>(new Set());
  /** The person answered "It's me" on this stream and the lock has not locked again: it is learning their voice anew. */
  const [relearning, setRelearning] = useState(false);
  /** The machine has said `learning` since that answer (the lock only ends the re-learning by locking again after it). */
  const relearnSeen = useRef(false);
  /** The notes put away: for the whole voice-mode session, so a reopened stream does not say them again. */
  const [dismissed, setDismissed] = useState<ReadonlySet<SpeakerNote>>(new Set());
  /** This session was told that the lock is still on its way. */
  const waited = useRef(false);
  /** The turn at which the lock that came late first held the person's voice: said until they speak again. */
  const [joinedAt, setJoinedAt] = useState<number | null>(null);
  const reply = useRef<ReplyState | undefined>(undefined);
  const spoken = useRef(new Set<number>());
  const { settings } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const { replyMuted } = useVoiceMode(store, ferretId);
  const phoneVoice = useRef(false);
  // The phone's own voice reads when the person chose it, or when the machine has no reply voice (never asked, or `absent`).
  phoneVoice.current =
    !replyMuted && (settings.replyOnPhone || deviceReads || reply.current === undefined || reply.current === 'absent');

  useEffect(() => {
    setSpeaker(undefined);
    setAnswered(new Set());
    setRelearning(false);
    setJoinedAt(null);
    relearnSeen.current = false;
    reply.current = undefined;
    spoken.current = new Set();
    if (stream === null) return undefined;
    return stream.onSnapshot(snapshot => {
      if (snapshot.reply !== undefined) reply.current = snapshot.reply;
      setSpeaker(snapshot.speaker);
      const lock = snapshot.speaker?.lock;
      if (lock === 'learning') relearnSeen.current = true;
      else if (lock !== 'locked' || relearnSeen.current) {
        relearnSeen.current = false;
        setRelearning(false);
      }
      if (lock === 'coming') waited.current = true;
      else if (lock === 'locked' && waited.current) {
        waited.current = false;
        setJoinedAt(snapshot.turn);
      }
      if (snapshot.state === 'hearing') setJoinedAt(at => (at === snapshot.turn ? at : null));
    });
  }, [stream]);

  // A change of the level during the call (Settings, or the small lock) goes to the machine, which counts it at once.
  // The stream's own start record carried the level it began with, so only a later change is sent.
  const level = settings.lockLevel;
  const levelSeen = useRef<{ readonly stream: unknown; readonly level: SpeakerLevel } | null>(null);
  useEffect(() => {
    const before = levelSeen.current;
    levelSeen.current = stream === null ? null : { stream, level };
    if (stream !== null && before?.stream === stream && before.level !== level) stream.lockLevel(level);
  }, [stream, level]);

  // "That was me" on a greyed bubble (drawn in the chat, not here) reaches this stream through this registration.
  useEffect(
    () => (stream === null ? undefined : attachClaimSender(ferretId, turn => stream.claimTurn(turn))),
    [stream, ferretId],
  );

  const view = speakerView(speaker, answered, relearning);
  const ask = view.ask;
  // The question is spoken ONCE per id, by the phone's voice only (the machine's voice speaks it itself).
  useEffect(() => {
    if (ask === null || spoken.current.has(ask)) return;
    spoken.current.add(ask);
    if (phoneVoice.current)
      store
        .live(ferretId)
        ?.say({ id: `speaker-ask-${ask}`, text: SPEAKER_ASK_SENTENCE, kind: 'line' }, () => undefined);
  }, [ask, store, ferretId]);

  const answer = (id: number, choice: SpeakerAnswer): void => {
    stream?.answerSpeaker(id, choice);
    setAnswered(previous => new Set(previous).add(id));
    if (choice === 'me') setRelearning(true);
  };
  const note = view.note ?? (joinedAt === null ? null : 'joined');
  const showNote = note !== null && !dismissed.has(note);
  const kind = ask !== null ? 'asking' : view.lock === 'locked' ? 'locked' : 'learning';
  const sentence = ask !== null ? SPEAKER_ASK_SENTENCE : view.status;
  useEffect(() => {
    setLockMark(ferretId, sentence === null ? null : { kind, sentence });
  }, [ferretId, kind, sentence]);
  useEffect(() => () => setLockMark(ferretId, null), [ferretId]);
  if (ask === null && !showNote) return null;
  return (
    // No height of its own: the question and the note lie over the end of the chat, above the composer.
    <div className="fy-speaker" data-speaker-lock={view.lock ?? ''}>
      <div className="fy-speaker__over">
        {ask === null ? null : (
          <section aria-labelledby="fy-speaker-ask-text" className="fy-speaker__ask" data-speaker-ask={ask}>
            <p id="fy-speaker-ask-text">{SPEAKER_ASK_SENTENCE}</p>
            <div className="fy-speaker__answers">
              {ASK_ANSWERS.map(choice => (
                <Button
                  data-speaker-answer={choice.answer}
                  key={choice.answer}
                  onClick={() => answer(ask, choice.answer)}
                  type="button"
                >
                  {choice.label}
                </Button>
              ))}
            </div>
          </section>
        )}
        {showNote ? (
          <p className="fy-speaker__note" data-speaker-note={note} role="status">
            <span>{NOTE_SENTENCES[note]}</span>
            <button
              aria-label="Dismiss"
              data-speaker-note-dismiss=""
              onClick={() => setDismissed(previous => new Set(previous).add(note))}
              type="button"
            >
              <X aria-hidden="true" size={16} />
            </button>
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Puts the Speaker lock row in Settings and the status, note and question in the voice-mode panel. Returns the call that takes them out again. */
export function registerSpeakerLock(store: VoiceModeStore): () => void {
  const offRow = voiceModeSettingsRows.register('speaker-lock', () => <SpeakerLockRow />, 120);
  const offStrict = voiceModeSettingsRows.register('speaker-strictness', () => <StrictnessRow />, 121);
  const offPanel = voiceModeSlots.banner.register(
    'speaker-lock',
    props => <SpeakerLockPanel {...props} store={store} />,
    90, // before the other lines of the panel: it lies over what stands before it
  );
  return () => {
    offRow();
    offStrict();
    offPanel();
  };
}

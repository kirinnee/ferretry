/**
 * Settings › Voice › Voice mode › "Computer's voice": how fast THIS MACHINE's own voice (Kokoro) speaks. The key is `replyVoice.speed` in the
 * machine's voice.yaml, read at each line, so a change is heard from the next sentence in a call that is already open. The device's own
 * voice has its own line ("This device's voice", Settings › Read aloud): they never share a value. ElevenLabs is not covered. It shows
 * what the file says: nothing is drawn as set until it was read.
 */
import { useEffect, useRef, useState } from 'react';
import { REPLY_SPEED_DEFAULT, REPLY_SPEED_MAX, REPLY_SPEED_MIN, REPLY_SPEED_STEP } from '../../../contract/index.ts';
import { readSpeedFile, saveSpeedFile, VOICE_FILE } from '../../lib/reply-speed-file.ts';
import { changeRefusalSentence, SettingRow } from '../../shell-voice.ts';
import './voice-settings.css';
import type { VoiceEngineClient } from './voice-engine-api.ts';

/** "1.5×" and, at the shipped speed, "Normal". */
const speedText = (speed: number): string => (speed === REPLY_SPEED_DEFAULT ? 'Normal' : `${speed.toFixed(1)}×`);

export function ReplySpeedRow({
  client,
  elevenlabs = false,
  onDevice = false,
  slowEngine = false,
  keepsUpTo,
}: {
  readonly client: VoiceEngineClient | null;
  /** The machine speaks with ElevenLabs now: this setting is not used by it (it comes back when the free voice is chosen). */
  readonly elevenlabs?: boolean;
  /** This device reads the replies itself (its own voice, `replyOnPhone`): the machine's voice is not heard, so this line is not used. */
  readonly onDevice?: boolean;
  /**
   * This computer's voice runs on the WebAssembly engine, which makes sound slower than it plays already at 1.0 (measured: 2.3 s of work
   * for each second of sound), so nothing above Normal is offered: a faster speed leaves it no more time per second of sound.
   */
  readonly slowEngine?: boolean;
  /** The highest speed this computer keeps up with, when that is less than the speed asked for (measured, `ReplyVoiceView.keepsUpTo`). */
  readonly keepsUpTo?: number | undefined;
}) {
  const [speed, setSpeed] = useState<number | null>(null);
  /** What the slider shows while it is moved; it is written when it is let go. */
  const [draft, setDraft] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What the file says, for the save that runs (state is one render behind). */
  const saved = useRef<number | null>(null);
  /** The last value let go while a save was running: it is written when that save is over. */
  const queued = useRef<number | null>(null);
  const running = useRef(false);

  useEffect(() => {
    if (client === null) return undefined;
    let current = true;
    const look = (): void => {
      void readSpeedFile(client).then(
        said => {
          if (!current) return;
          saved.current = said.speed;
          setSpeed(said.speed);
          if (!said.waits) setError(null); // else the line that says what waits stays
        },
        cause => {
          if (current) setError(changeRefusalSentence(cause));
        },
      );
    };
    look();
    const stop = client.onFileChanged?.(VOICE_FILE, look);
    return () => {
      current = false;
      stop?.();
    };
  }, [client]);

  const takeQueued = (): number | null => {
    const next = queued.current;
    queued.current = null;
    return next;
  };

  /** Writes `first`, then whatever was let go meanwhile. The slider is never disabled for it: a browser would take its focus away. */
  const run = async (target: VoiceEngineClient, first: number): Promise<void> => {
    running.current = true;
    setSaving(true);
    let value: number | null = first;
    let lastWritten: number | null = null;
    try {
      while (value !== null) {
        lastWritten = value;
        if (value !== saved.current) {
          const waits = await saveSpeedFile(target, value);
          const said = (await readSpeedFile(target)).speed;
          saved.current = said;
          setSpeed(said);
          setError(waits);
        }
        value = takeQueued();
      }
    } catch (cause) {
      setError(changeRefusalSentence(cause));
    } finally {
      running.current = false;
      queued.current = null;
      // The person may already be moving the slider again: only a draft that is the value just written is cleared.
      setDraft(now => (now === lastWritten ? null : now));
      setSaving(false);
    }
  };

  const commit = (next: number): void => {
    if (client === null || saved.current === null) return;
    if (running.current) {
      queued.current = next;
      return;
    }
    if (next === saved.current) {
      setDraft(null);
      return;
    }
    void run(client, next);
  };

  const offeredMax = slowEngine ? REPLY_SPEED_DEFAULT : REPLY_SPEED_MAX;
  // A file that was edited by hand to say more than is offered still shows where it stands, and can be pulled down to the end.
  const max = Math.max(offeredMax, speed ?? 0);
  const shown = draft ?? speed ?? REPLY_SPEED_DEFAULT;
  return (
    <SettingRow
      settingId="voice-mode-computer-voice-speed"
      name="Computer's voice"
      hint={
        elevenlabs
          ? 'Not used by ElevenLabs'
          : onDevice
            ? 'Not used while this device reads replies'
            : slowEngine
              ? 'Normal or slower'
              : 'Slower to faster'
      }
      wide
      explanation={
        <p className="m-0">
          How fast the voice on your computer speaks in voice mode, from {REPLY_SPEED_MIN.toFixed(1)} to{' '}
          {offeredMax.toFixed(1)} times, from the next sentence on; a sentence already made finishes as it was.
          ElevenLabs is not covered by this line, and neither is the voice of a device that reads replies itself. That
          voice has its own line, under Read aloud.
        </p>
      }
      control={labelId => (
        <div className="fy-vs-field fy-vs-wide">
          <input
            aria-labelledby={labelId}
            id="reply-voice-speed"
            type="range"
            min={REPLY_SPEED_MIN}
            max={max}
            step={REPLY_SPEED_STEP}
            value={shown}
            disabled={client === null || speed === null || elevenlabs || onDevice}
            aria-valuetext={speedText(shown)}
            aria-busy={saving}
            className="fy-ar-range min-w-0 flex-1"
            onChange={event => setDraft(Number(event.target.value))}
            onPointerUp={() => commit(shown)}
            onKeyUp={() => commit(shown)}
            onBlur={() => commit(shown)}
          />
          <output htmlFor="reply-voice-speed" className="w-14 shrink-0 text-ui tabular-nums">
            {speed === null ? '' : speedText(shown)}
          </output>
        </div>
      )}
    >
      {slowEngine ? (
        <div className="fy-vs-body">
          <p className="fy-vs-note" role="status" data-voice-speed-slow-engine="">
            Nothing faster than Normal is offered: this computer makes its voice with the slow engine, which already
            works slower than the sound plays.
          </p>
        </div>
      ) : null}
      {keepsUpTo !== undefined && !slowEngine && !elevenlabs && !onDevice && keepsUpTo < shown ? (
        <div className="fy-vs-body">
          <p className="fy-vs-note" role="status" data-voice-speed-keeps-up="">
            This computer keeps up to {keepsUpTo.toFixed(1)}× without holes, so it speaks at that.
          </p>
        </div>
      ) : null}
      {error === null ? null : (
        <div className="fy-vs-body">
          <p role="alert" className="fy-vs-note" data-tone="warn">
            {error}
          </p>
        </div>
      )}
    </SettingRow>
  );
}

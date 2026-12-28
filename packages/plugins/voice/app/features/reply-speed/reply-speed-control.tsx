/**
 * THE SPEED OF THE REPLY, IN THE CALL: the button beside "Mute reply voice" that says how fast the reply is spoken and makes it faster with
 * one press, the spoken "faster" / "slower" / "normal speed", and the one line when the computer cannot keep up or the change was not saved.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { SPEED_CODES, type SpeedStep } from '../../../contract/index.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { type PanelSlotProps, voiceModeSlots } from '../../lib/voice-mode/slots.tsx';
import { apiClientOver, Button, type VoicePluginClient } from '../../shell-voice.ts';
import { createReplySpeedStore, heardWish, NOT_SENT, type ReplySpeedStore, speedText } from './reply-speed-store.ts';
import { nextSpeed, steppedSpeed } from './speed-steps.ts';

/** How long the line under the controls stays. */
const NOTE_MS = 8_000;

/** Said when a person asks for another speed and the voice in use has none to change. */
const NO_SPEED = `The speed of this voice cannot be changed here. ${NOT_SENT}`;

const stores = new WeakMap<object, ReplySpeedStore>();
/** One store for one client, so the button and the spoken words move the same speed. */
export function replySpeedOf(client: VoicePluginClient): ReplySpeedStore {
  const held = stores.get(client);
  if (held !== undefined) return held;
  const made = createReplySpeedStore(apiClientOver(client));
  stores.set(client, made);
  return made;
}

/** The speed that is heard now, whoever speaks, and how to change it (`aloud`: it was said, so a line answers it). `null`: nothing here has a speed to change. */
function useHeardSpeed(client: VoicePluginClient): {
  readonly speed: number | null;
  readonly set: (to: number, aloud?: boolean) => void;
} {
  const store = replySpeedOf(client);
  const machine = useSyncExternalStore(store.subscribe, store.get, store.get);
  const device = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  return device.settings.replyOnPhone
    ? {
        speed: device.settings.rate,
        set: (rate, aloud) => {
          device.update({ rate });
          if (aloud === true) store.say(heardWish(rate));
        },
      }
    : { speed: machine.speed, set: (speed, aloud) => void store.set(speed, aloud) };
}

export function ReplySpeedButton({ client }: { readonly client: VoicePluginClient }) {
  const { speed, set } = useHeardSpeed(client);
  if (speed === null) return null;
  const next = nextSpeed(speed);
  return (
    <Button
      aria-label={`Reply speed ${speedText(speed)}. Change to ${speedText(next)}`}
      className="fy-voice-talk min-h-[44px] min-w-[44px] shrink-0 select-none px-1 text-ui tabular-nums"
      data-voice-mode-speed={speed}
      onClick={() => set(next)}
      size="sm"
      title={`Reply speed ${speedText(speed)}. Tap for ${speedText(next)}, or say “faster”.`}
      type="button"
      variant="ghost"
    >
      {speedText(speed)}
    </Button>
  );
}

const stepOf = (code: string | undefined): SpeedStep | undefined =>
  (Object.keys(SPEED_CODES) as SpeedStep[]).find(step => SPEED_CODES[step] === code);

/** Hears the turns that were only a wish about the speed, and says the one line. */
function SpokenSpeed({ client, stream }: Pick<PanelSlotProps, 'stream'> & { readonly client: VoicePluginClient }) {
  const store = replySpeedOf(client);
  const { note } = useSyncExternalStore(store.subscribe, store.get, store.get);
  const heard = useHeardSpeed(client);
  const live = useRef(heard);
  live.current = heard;
  useEffect(() => {
    if (stream === null) return undefined;
    let done = -1;
    return stream.onSnapshot(({ last }) => {
      const step = stepOf(last?.code);
      // The outcome stands in every unit until the next turn: each is acted on once.
      if (last === undefined || step === undefined || last.turn === done) return;
      done = last.turn;
      const { speed, set } = live.current;
      if (speed === null) store.say(NO_SPEED);
      else set(steppedSpeed(speed, step), true);
    });
  }, [stream, store]);
  useEffect(() => {
    if (note === null) return undefined;
    const timer = setTimeout(store.quiet, NOTE_MS);
    return () => clearTimeout(timer);
  }, [note, store]);
  return note === null ? null : (
    <p className="fy-voice-mode-notice" data-voice-speed-note="" role="status">
      <span>{note}</span>
    </p>
  );
}

/** Puts the listener and its line in the voice-mode panel, over the client of the call it is drawn for. Returns the call that takes it out again. */
export function registerReplySpeed(): () => void {
  return voiceModeSlots.banner.register(
    'reply-speed',
    ({ client, stream }) => (client === undefined ? null : <SpokenSpeed client={client} stream={stream} />),
    110,
  );
}

/**
 * THE SENTENCE THE TALK BUTTON SHOWS (its tooltip and screen-reader label): what voice mode is doing, in words. Pure: the panel
 * hands it what it knows and draws nothing itself.
 */
import type { StreamState } from '../../../contract/index.ts';
import type { MicHearing, MicState } from '../stream/voice-stream.ts';
import { TOO_MANY_CONNECTIONS } from '../stream/end-sentence.ts';
import { RECONNECTING_SENTENCE } from './turn-loss.ts';

/** What each machine state says. `working` here is the MACHINE turning the pause into words, not the ferret. */
const STATE_SENTENCE: Record<StreamState, (machine: string) => string> = {
  loading: machine => `Loading speech on ${machine}…`,
  listening: () => 'Listening. Just talk.',
  hearing: () => 'Hearing you…',
  working: machine => `${machine} is turning that into words…`,
  muted: () => 'Muted. Nothing you say leaves this device.',
};

export interface StatusInput {
  readonly machine: string;
  readonly reconnecting: boolean;
  /** The last try was refused because there are too many connections. */
  readonly crowded?: boolean;
  readonly micState: MicState;
  readonly pageVisible: boolean;
  /** A reading, the machine's voice or the phone's lines are sounding. */
  readonly speaking: boolean;
  readonly machineVoice: boolean;
  readonly echoPassed: boolean;
  readonly interrupted: boolean;
  /** The ferret is working and the machine's own state is listening or hearing. */
  readonly working: boolean;
  /** The machine said it is late with the open turn (its snapshot's `behind`): the words will be sent, late. */
  readonly behind?: boolean;
  /** Whether real sound leaves the page: until it does, nothing here says the person is heard. */
  readonly hearing: MicHearing;
  /** The machine's state, and the one shown (mute wins, and lasts until real sound leaves after Unmute). */
  readonly state: StreamState;
  readonly shown: StreamState;
}

/** What the Talk button says while the machine is late with what was said (the turn is sent once it catches up). */
export const BEHIND_SENTENCE = 'Still working on what you said. It will be sent. No need to repeat it.';

/** What it says until the microphone's first sound has left the page. True whether or not the browser is asking for permission. */
export const MIC_STARTING_SENTENCE = 'Starting the microphone. Allow it if your browser asks.';

/** The first sentence: what is happening now. */
export function statusSentence(input: StatusInput): string {
  const { machine, micState, shown } = input;
  if (input.reconnecting)
    return input.crowded === true ? `${TOO_MANY_CONNECTIONS} ${RECONNECTING_SENTENCE}` : RECONNECTING_SENTENCE;
  if (micState.paused)
    return (
      micState.failure ??
      (input.pageVisible
        ? 'Mic paused. The reply voice keeps going. Tap Resume to listen again.'
        : 'Mic paused. The reply voice keeps going; the microphone is back when this page is.')
    );
  if (input.hearing === 'starting' && shown !== 'muted') return MIC_STARTING_SENTENCE;
  if (input.behind === true) return BEHIND_SENTENCE;
  if (input.speaking)
    return input.machineVoice || input.echoPassed
      ? 'Speaking. Talk any time to interrupt.'
      : 'Reading the reply. Tap Mute reply voice to stop it.';
  if (input.interrupted) return 'Stopped. Go ahead, I am listening.';
  if (input.working && (input.state === 'listening' || input.state === 'hearing'))
    return 'Working… you can keep talking.';
  return STATE_SENTENCE[shown](machine);
}

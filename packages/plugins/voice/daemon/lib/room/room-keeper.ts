import type { VoiceRoom } from '@ferretry/plugin-terminals/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { minutes, seconds } from '@ferretry/std';
import { VoiceEngineError } from '../../../contract/index.ts';

const GB = 1e9;

/**
 * What each model takes at its PEAK, with what loading it needs beside it and some air (`native` and `reply-native` measured 2026-12-29 on
 * 4 processors, docs/ferret-limits.md § Voice: 1233 MB for hearing with the host, 1892 MB with speaking and the stop words). GOOGLE'S LARGER ONE takes
 * far more: a call with it and speaking was seen at 3.5 GB on 2026-12-22, so it asks for what is left of that without speaking, and it does not fit where voice may
 * use 2.8 GiB; the small one was seen at 440 MiB for its model alone. The WebAssembly ones are estimates on the safe side. The host's own part is asked for with the first of them.
 */
export const MODEL_NEEDS = {
  google: 3 * GB,
  'google-small': 0.6 * GB,
  native: 1.2 * GB,
  wasm: 1.6 * GB,
  'reply-native': 0.8 * GB,
  'reply-wasm': 1 * GB,
  speaker: 0.3 * GB,
} as const;
export type VoiceModel = keyof typeof MODEL_NEEDS;
const HOST_NEEDS = 0.1 * GB;
/**
 * The voice lock comes LAST: a call without it still hears and speaks, one without hearing is no call. So it is let in only when what the call
 * still has to load fits beside it, whichever asks first.
 */
const HEARING = MODEL_NEEDS.native;
const SPEAKING = MODEL_NEEDS['reply-native'];
const speaks = (model: VoiceModel): boolean => model === 'reply-native' || model === 'reply-wasm';
const hears = (model: VoiceModel): boolean => model !== 'speaker' && !speaks(model);

/** How often the room is looked at while a model is loaded, and how many looks in a row must say the same: one high reading is not yet a trend. */
const LOOK_EVERY = seconds(1);
const LOOKS_IN_A_ROW = 2;
/** This many endings for lack of memory within {@link SOON} and voice stays off until somebody presses it. */
const ENDINGS = 2;
const SOON = minutes(10);

export const MADE_ROOM =
  'Voice stopped so that your ferrets can go on. Start it again when a ferret is done, or stop one you do not need.';
/** Voice went over its OWN limit where there is no fence to hold it: stopping a ferret would not help. */
export const TOO_MUCH =
  'Voice needed more memory than it may use and was stopped. Your ferrets go on. Start it again.';
/** The system ended voice, faster than this daemon could: said in every open call. */
export const RAN_OUT =
  'Voice ran out of memory and was ended. Your ferrets go on. Stop one you do not need, then start voice again.';
/** The ferrets and voice stand at their edge: whatever voice needs, it would only make everything slow. */
export const AT_THE_EDGE =
  'Your ferrets are at the edge of the memory they may use, so voice was not started. Stop a ferret you do not need and try again.';
/** It would fit once the download that keeps a used program is through: neither a number nor a ferret to stop would be the reason. */
export const STILL_DOWNLOADING = 'Voice is still downloading. Try again when the download is done.';
export const STAYS_OFF =
  'Voice stopped twice within ten minutes because memory was short. Stop a ferret you do not need, then start voice again.';

const inGb = (bytes: number): string => `${(bytes / GB).toFixed(1)} GB`;
/**
 * The refusal says what a person can do, the best way for the ear first. For Google's larger listening that is the fast one, when it would fit
 * now and an Install would take it (`fastByInstall`); then the smaller of the two Google models, which knows English only: this daemon does not
 * know which language a person speaks, so the sentence says it. Both run on this computer like the larger one, which their names do not say.
 * Where there is nothing smaller to name, dictation is what still works: it can listen on the device itself and asks nothing of this computer.
 */
export const doesNotFit = (model: VoiceModel, needs: number, free: number, fastByInstall = false): string => {
  const host = needs - MODEL_NEEDS[model];
  const fits = (other: VoiceModel): boolean => free >= host + MODEL_NEEDS[other];
  const which = model === 'google' ? 'The Google listening' : 'Voice';
  const start = `${which} needs about ${inGb(needs)} and ${inGb(free)} is free for it. Nothing was started.`;
  if (model === 'google' && fastByInstall && fits('native'))
    return `${start} In Settings, Voice, press Remove, then Install: that brings the fast listening, about ${inGb(host + MODEL_NEEDS.native)}. It runs on this computer too.`;
  const stop = 'Stop a ferret you do not need and try again';
  if (model === 'google' && fits('google-small'))
    return `${start} ${stop}, or choose the smaller listening (“Google, small”, English only) in Settings, Voice, Voice mode. It also stays on this computer.`;
  return `${start} ${stop}.${hears(model) ? ' Dictation can still listen on your own device.' : ''}`;
};

export interface RoomKeeperParts {
  /** Terminals' reading (`PlacementApi.voiceRoom`); `undefined` where Terminals is not there: then nothing is held back. */
  readonly room: (hostPid?: number) => Promise<VoiceRoom | undefined>;
  /** The running voice host, if there is one. */
  readonly hostPid: () => number | undefined;
  /**
   * Resolves when no voice host is on its way out any more: what one still holds is about to be free, and must not refuse the call behind it.
   * It gives up after a while, and says so when a long download is why.
   */
  readonly settled: () => Promise<{ readonly downloading: boolean }>;
  /** Ends the voice host in order, and every model with it; `forFerrets`: they need the memory, voice did not take too much. */
  readonly end: (sentence: string, forFerrets: boolean) => void;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  readonly log: { info(event: string, fields?: Readonly<Record<string, string | number | boolean | undefined>>): void };
}

/**
 * VOICE AND THE MEMORY IT SHARES WITH THE FERRETS (docs/ferret-limits.md § Voice). It asks before each load whether the model fits and
 * refuses in one sentence when it does not; while a model is loaded it looks once a second and ends voice in order before the ferrets'
 * soft edge makes everything slow. THE DAEMON looks, never voice itself: a program that is stuck cannot end itself. It never stops a ferret.
 */
export class RoomKeeper {
  /** Loads let in and not over yet: their models are not in any reading, or only in part. */
  private readonly promised = new Set<{ readonly bytes: number }>();
  /** What this voice host was let load. */
  private readonly letIn = new Set<VoiceModel>();
  /** What was free when the first of {@link promised} was let in. */
  private freeAtFirst = 0;
  /** Decisions one after another: two loads asked at once must not both be given the same room. */
  private turn: Promise<unknown> = Promise.resolve();
  private endings: number[] = [];
  private staysOff = false;
  private cancelLook: (() => void) | undefined;
  private watching = false;
  private looksOver = 0;

  constructor(private readonly parts: RoomKeeperParts) {}

  /** Room for one model, or a refusal in one sentence. The answer is called when the load is over, whichever way it ended. */
  async take(model: VoiceModel, fastByInstall = false): Promise<() => void> {
    const mine = this.turn.then(async () => await this.decide(model, fastByInstall));
    this.turn = mine.catch(() => undefined);
    return await mine;
  }

  private async decide(model: VoiceModel, fastByInstall: boolean): Promise<() => void> {
    if (this.staysOff) throw new VoiceEngineError('no_memory', STAYS_OFF);
    const { downloading } = await this.parts.settled();
    const pid = this.parts.hostPid();
    // A reading that fails holds nothing back and blames no engine: the fence is still there.
    const room = await this.parts.room(pid).catch(() => undefined);
    if (room === undefined) return () => undefined;
    const first = pid === undefined && this.promised.size === 0;
    if (first) this.letIn.clear();
    const needs = MODEL_NEEDS[model] + (first ? HOST_NEEDS : 0);
    const kept = model === 'speaker' ? this.stillToCome() : 0;
    let free = room.bytes;
    if (this.promised.size === 0) this.freeAtFirst = free;
    else free = Math.min(free, this.freeAtFirst - [...this.promised].reduce((sum, one) => sum + one.bytes, 0));
    if (room.over !== undefined || needs + kept > free) {
      free = Math.max(0, free);
      this.parts.log.info('voice.room.refused', { model, needs, free, over: room.over });
      if (room.over === 'ferrets') throw new VoiceEngineError('no_memory', AT_THE_EDGE);
      throw new VoiceEngineError(
        'no_memory',
        downloading ? STILL_DOWNLOADING : doesNotFit(model, needs, free, fastByInstall),
      );
    }
    const promise = { bytes: needs };
    this.promised.add(promise);
    this.letIn.add(model);
    this.look();
    return () => void this.promised.delete(promise);
  }

  /** What hearing and speaking of this call still need. */
  private stillToCome(): number {
    const loaded = [...this.letIn];
    return (loaded.some(hears) ? 0 : HEARING) + (loaded.some(speaks) ? 0 : SPEAKING);
  }

  /** Somebody pressed voice (never a page that opens the same call again by itself): what stopped before is forgotten, and it may try again. */
  pressed(): void {
    this.staysOff = false;
    this.endings = [];
  }

  /** The voice host was ended for lack of memory, by {@link look} or by the system. */
  endedForMemory(): void {
    const now = this.parts.clock.nowMs();
    this.endings = [...this.endings.filter(at => now - at < SOON), now];
    if (this.endings.length < ENDINGS) return;
    this.staysOff = true;
    this.parts.log.info('voice.room.stays_off', { endings: this.endings.length });
  }

  stop(): void {
    this.cancelLook?.();
    this.cancelLook = undefined;
    this.watching = false;
  }

  /** One look a second for as long as a host runs or a load is on its way; the next one is only planned when this one is over. */
  private look(): void {
    if (this.watching) return;
    this.watching = true;
    this.looksOver = 0;
    this.planLook();
  }

  private planLook(): void {
    this.cancelLook = this.parts.clock.after(LOOK_EVERY, () => {
      // A reading that failed says nothing: the next one is a second away.
      void this.lookOnce()
        .catch(() => true)
        .then(goesOn => {
          if (!this.watching) return;
          if (goesOn) this.planLook();
          else this.stop();
        });
    });
  }

  /** Answers whether there is still something to look at. */
  private async lookOnce(): Promise<boolean> {
    const pid = this.parts.hostPid();
    if (pid === undefined) return this.promised.size > 0;
    const room = await this.parts.room(pid);
    this.looksOver = room?.over === undefined ? 0 : this.looksOver + 1;
    if (this.looksOver < LOOKS_IN_A_ROW || !this.watching || this.parts.hostPid() !== pid) return true;
    this.looksOver = 0;
    this.parts.log.info('voice.room.made', { over: room?.over });
    this.endedForMemory();
    const forFerrets = room?.over !== 'voice';
    this.parts.end(forFerrets ? MADE_ROOM : TOO_MUCH, forFerrets);
    return true;
  }
}

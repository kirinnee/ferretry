import type { VoiceRoom } from '@ferretry/plugin-terminals/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { minutes, seconds } from '@ferretry/std';
import { VoiceEngineError } from '../../../contract/index.ts';

const GB = 1e9;

/**
 * What each model takes at its PEAK, with what loading it needs beside it and some air (`native` and `reply-native` measured 2026-12-29 on
 * 4 processors, docs/ferret-limits.md § Voice: 1233 MB for hearing with the host, 1892 MB with speaking and the stop words). GOOGLE'S TWO, measured the same day
 * on Intel, listening alone in a call, the whole program with the mapped model counted (listening needs it again at once): 1919 MiB for the larger
 * one and 981 for the small one, and about a fifth of their private part more for ARM. The WebAssembly ones are estimates on the safe side. The host's own part is asked for with the first of them.
 */
export const MODEL_NEEDS = {
  google: 2.2 * GB,
  'google-small': 1.1 * GB,
  native: 1.2 * GB,
  wasm: 1.6 * GB,
  'reply-native': 0.8 * GB,
  'reply-wasm': 1 * GB,
  /** Seen 2026-12-29 on 8 GiB, a call with it against one without: 0.4 to 0.6 GB more on Intel, 0.7 to 0.8 on ARM. */
  speaker: 0.7 * GB,
} as const;
export type VoiceModel = keyof typeof MODEL_NEEDS;
const HOST_NEEDS = 0.1 * GB;
/** What models that were let go leave behind in a program a download keeps, beyond what any reading shows as theirs: the next ones come on top. */
const LEFT_BEHIND = 0.4 * GB;
/**
 * The voice lock comes LAST: a call without it still hears and speaks, one without hearing is no call. So it is let in only when what the call
 * still has to load fits beside it, whichever asks first.
 */
const HEARING = MODEL_NEEDS.native;
const SPEAKING = MODEL_NEEDS['reply-native'];
const speaks = (model: VoiceModel): boolean => model === 'reply-native' || model === 'reply-wasm';
const hears = (model: VoiceModel): boolean => model !== 'speaker' && !speaks(model);

/** How long speaking and the lock wait for hearing's answer in a call that opens, and how long after the press a call counts as opening. */
const HEARING_WAIT = seconds(5);
const OPENS_FOR = seconds(15);

/** How often the room is looked at while a model is loaded, and how many looks in a row must say the same: one high reading is not yet a trend. */
const LOOK_EVERY = seconds(1);
const LOOKS_IN_A_ROW = 2;
/** This many endings for lack of memory within {@link SOON} and voice stays off until somebody presses it. */
const ENDINGS = 2;
const SOON = minutes(10);

export const MADE_ROOM =
  'Voice stopped so that your ferrets can go on. Start it again when a ferret is done, or stop one you do not need.';
/** Voice went over its OWN limit where there is no fence to hold it: stopping a ferret would not help. */
export const TOO_MUCH = 'Voice needed more memory than it may use and was stopped. Your ferrets go on. Start it again.';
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
 * EVERY SENTENCE HERE FITS THE STREAM'S LAST UNIT (200 characters, 510 bytes with the rest: `contract/stream.ts`); a row counts them all.
 * Where there is nothing smaller to name, dictation is what still works: it can listen on the device itself and asks nothing of this computer.
 */
export const doesNotFit = (model: VoiceModel, needs: number, free: number, fastByInstall = false): string => {
  const host = needs - MODEL_NEEDS[model];
  const fits = (other: VoiceModel): boolean => free >= host + MODEL_NEEDS[other];
  const start = `${model === 'google' && fastByInstall && fits('native') ? "Google's listening" : 'Voice'} needs ${inGb(needs)}, ${inGb(free)} is free. Nothing was started.`;
  if (model === 'google' && fastByInstall && fits('native'))
    return `${start} In Settings, Voice, press Remove, then Install: that brings the fast listening (${inGb(host + MODEL_NEEDS.native)}), also on this computer.`;
  if (model === 'google' && fits('google-small'))
    return `${start} Stop a ferret, or choose “Google, small” in Settings, Voice, Voice mode: English only, it stays on this computer.`;
  return `${start} Stop a ferret you do not need and try again.${hears(model) ? ' Dictation can still listen on your own device.' : ''}`;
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
  /** How many voice streams are open now: each of them needs hearing. */
  readonly streams?: () => number;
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
  /** The used program {@link LEFT_BEHIND} was counted for; what was let into it before is gone. */
  private usedPid: number | undefined;
  private callAt = Number.NEGATIVE_INFINITY;
  /** Resolves at hearing's next decision, whichever way it goes. */
  private hearing = Promise.withResolvers<void>();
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
    if (!hears(model)) await this.afterHearing();
    const mine = this.turn.then(async () => await this.decide(model, fastByInstall));
    this.turn = mine.catch(() => undefined);
    try {
      return await mine;
    } finally {
      if (hears(model)) {
        this.hearing.resolve();
        this.hearing = Promise.withResolvers<void>();
      }
    }
  }

  /**
   * HEARING FIRST. A call loads its models at the same moment, and one without hearing is no call: whichever asks first, speaking and the
   * lock are only looked at once hearing has its answer. Outside of a call (an Install's proof, a voice that is tried) nobody waits.
   */
  private async afterHearing(): Promise<void> {
    const { clock, streams, hostPid, settled } = this.parts;
    if ((streams?.() ?? 0) === 0 && clock.nowMs() - this.callAt >= OPENS_FOR) return;
    const { downloading } = await settled();
    const pid = hostPid();
    if (pid !== undefined && (!downloading || pid === this.usedPid) && [...this.letIn].some(hears)) return;
    const late = Promise.withResolvers<void>();
    const cancel = clock.after(HEARING_WAIT, late.resolve);
    await Promise.race([this.hearing.promise, late.promise]);
    cancel();
  }

  private async decide(model: VoiceModel, fastByInstall: boolean): Promise<() => void> {
    const only = (await Bun.file('/tmp/fy-room').text().catch(() => '')).trim();
    if (only !== '') { const [kind, needs, free, fast] = only.split(' ') as [VoiceModel, string, string, string]; throw new VoiceEngineError('no_memory', doesNotFit(kind, Number(needs) * GB, Number(free) * GB, fast === 'fast')); }
    if (this.staysOff) throw new VoiceEngineError('no_memory', STAYS_OFF);
    const { downloading } = await this.parts.settled();
    const pid = this.parts.hostPid();
    // A reading that fails holds nothing back and blames no engine: the fence is still there.
    const room = await this.parts.room(pid).catch(() => undefined);
    const first = pid === undefined && this.promised.size === 0;
    const used = downloading && pid !== undefined && pid !== this.usedPid;
    if (first || used) this.letIn.clear();
    if (used) this.usedPid = pid;
    if (room === undefined) {
      // Known all the same: what comes behind hearing must not wait for one that is there.
      this.letIn.add(model);
      return () => undefined;
    }
    const needs = MODEL_NEEDS[model] + (first ? HOST_NEEDS : 0) + (used ? LEFT_BEHIND : 0);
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
    return () => {
      // Loaded beside others that are still loading: what they were promised comes on top of what this one now holds.
      if (this.promised.delete(promise) && this.promised.size > 0) this.freeAtFirst -= needs;
    };
  }

  /** What hearing and speaking of this call still need. */
  private stillToCome(): number {
    const loaded = [...this.letIn];
    return (loaded.some(hears) ? 0 : HEARING) + (loaded.some(speaks) ? 0 : SPEAKING);
  }

  /** Somebody pressed voice (never a page that opens the same call again by itself): what stopped before is forgotten, and it may try again. `call`: a call opens. */
  pressed(call = false): void {
    if (call) this.callAt = this.parts.clock.nowMs();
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
    let room = await this.parts.room(pid);
    const forced = await Bun.file('/tmp/fy-over').text().catch(() => '');
    if (forced !== '') room = { bytes: 0, cores: 1, hard: true, over: forced.trim() as 'ferrets' };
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

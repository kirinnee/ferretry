import type { HostProgram } from '../host/protocol.ts';
import type { VoiceRoom } from '@ferretry/plugin-terminals/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { minutes, seconds } from '@ferretry/std';
import { VoiceEngineError } from '../../../contract/index.ts';

const GB = 1e9;

/**
 * What each model takes at its PEAK, with what loading it needs beside it and some air (`native` and `reply-native` measured 2026-12-29 on
 * 4 processors of ARM in whole calls, docs/ferret-limits.md § Voice: up to 1.6 GB for hearing with the host, 2.4 GB with speaking and the stop words). GOOGLE'S TWO, measured the same day
 * on Intel, listening alone in a call, the whole program with the mapped model counted (listening needs it again at once): 1919 MiB for the larger
 * one and 981 for the small one. With speaking the larger one took 2635 MiB on ARM and 2621 on Intel, where 3.1 GB are asked for. The WebAssembly
 * ones are estimates on the safe side. The host's own part is asked for with the first of them.
 */
export const MODEL_NEEDS = {
  google: 2.2 * GB,
  'google-small': 1.1 * GB,
  native: 1.5 * GB,
  /**
   * TinyASR. The whole program with it, listening alone, two threads, on Intel (2026-12-30, tests/realworld/tiny-asr.realworld.test.ts): 395 MiB at its
   * highest with one language after 60 turns, 451 with two; this and the host's own part are 477. A whole call with speaking is not measured.
   */
  tiny: 0.4 * GB,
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
/** One engine of each kind at most: hearing, speaking, the lock. */
const sameKind = (a: VoiceModel, b: VoiceModel): boolean => hears(a) === hears(b) && speaks(a) === speaks(b);
/** The host's program a model lives in: once that is gone, so is the model. */
const PROGRAM: Readonly<Record<VoiceModel, HostProgram>> = {
  google: 'google',
  'google-small': 'google',
  native: 'speech',
  tiny: 'speech',
  wasm: 'speech',
  'reply-native': 'reply',
  'reply-wasm': 'reply',
  speaker: 'speaker',
};

/** How long speaking and the lock wait for hearing's answer in a call that opens, and how long after the press a call counts as opening. */
const HEARING_WAIT = seconds(5);
const OPENS_FOR = seconds(15);
/** How long an Install's test waits for the other one's to end before it is refused, and how often it looks. */
const TEST_WAIT = minutes(1);
const TEST_LOOKS = seconds(1);

/** An Install's own test asks: nobody talks yet, so it may wait for room another engine is about to give back. */
export interface TestWait {
  /** The person's Cancel ends the wait. */
  readonly signal: AbortSignal | undefined;
  /** Said when the wait begins and when it is over: Settings shows it. */
  waits(now: boolean): void;
}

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
/**
 * It would fit without what voice itself holds: from before (a call's engines leave a minute after it, a voice that was tried in Settings ten), for
 * another call or dictation that is open, or for an Install's test. No ferret has to stop.
 */
export const OWN_MEMORY = "Voice's own memory is still in use, so nothing was started. Try again in a few minutes.";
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
  /** What it holds open now, `staying`: without what is on its way out. A model whose program is gone is gone. */
  readonly programs: (staying?: boolean) => ReadonlySet<HostProgram>;
  /**
   * Resolves when no voice host is on its way out any more: what one still holds is about to be free, and must not refuse the call behind it.
   * It gives up after a while, and says so when a long download is why.
   */
  readonly settled: () => Promise<{ readonly downloading: boolean }>;
  /** Ends the voice host in order, and every model with it; `forFerrets`: they need the memory, voice did not take too much. */
  readonly end: (sentence: string, forFerrets: boolean) => void;
  /** How many voice streams are open now: each of them needs hearing. */
  readonly streams?: () => number;
  /** Lets go of what voice only keeps for the next time (the reply voice, the lock); answers whether anything left. */
  readonly giveWay?: () => Promise<boolean>;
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
  private readonly promised = new Set<{
    readonly model: VoiceModel;
    readonly bytes: number;
    readonly coming: boolean;
  }>();
  /** Hearing that has asked and has no answer yet: an old voice may still be leaving for it. */
  private asking = 0;
  /** What this voice host was let load. */
  private readonly letIn = new Set<VoiceModel>();
  /** What this voice host itself was counted for, beside its models. */
  private base = 0;
  /** The used program {@link LEFT_BEHIND} was counted for; what was let into it before is gone. */
  private usedPid: number | undefined;
  private callAt = Number.NEGATIVE_INFINITY;
  /** How many other streams were open when somebody last pressed: what they use is not taken from under them. */
  private others = 0;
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
  async take(model: VoiceModel, fastByInstall = false, test?: TestWait): Promise<() => void> {
    if (!hears(model)) await this.hearingAnswered();
    if (test === undefined) return await this.ask(model, fastByInstall);
    let said = false;
    try {
      for (let left = TEST_WAIT / TEST_LOOKS; ; left -= 1)
        try {
          return await this.ask(model, fastByInstall);
        } catch (refusal) {
          // Only another engine of this voice gives room back by itself; a ferret does not, and a cancelled Install wants none.
          if (left <= 0 || test.signal?.aborted === true || !this.besides(model)) throw refusal;
          if (!said) test.waits(true);
          said = true;
          await new Promise<void>(resolve => void this.parts.clock.after(TEST_LOOKS, resolve));
        }
    } finally {
      if (said) test.waits(false);
    }
  }

  private async ask(model: VoiceModel, fastByInstall: boolean): Promise<() => void> {
    if (hears(model)) this.asking += 1;
    const mine = this.turn.then(async () => await this.decide(model, fastByInstall));
    this.turn = mine.catch(() => undefined);
    try {
      return await mine;
    } finally {
      if (hears(model)) {
        this.asking -= 1;
        this.hearing.resolve();
        this.hearing = Promise.withResolvers<void>();
      }
    }
  }

  /**
   * HEARING FIRST. A call loads its models at the same moment, and one without hearing is no call: whichever asks first, speaking and the
   * lock are only looked at once hearing has its answer. Outside of a call (an Install's proof, a voice that is tried) nobody waits.
   * THE SOUND CODEC OF A CALL WAITS HERE TOO, though it asks for no room: opened while a resting voice leaves for hearing, it would keep the used
   * program, and with it all the memory that was to come free. Once hearing was let in there is nothing left to wait for, also while the new
   * program is only being started and has no number yet ({@link comes}).
   */
  async hearingAnswered(): Promise<void> {
    const { clock, streams, hostPid, settled } = this.parts;
    if ((streams?.() ?? 0) === 0 && clock.nowMs() - this.callAt >= OPENS_FOR) return;
    const { downloading } = await settled();
    const pid = hostPid();
    if (pid !== undefined && (!downloading || pid === this.usedPid) && this.present(true).some(hears)) return;
    if (pid === undefined && this.comes()) return;
    const late = Promise.withResolvers<void>();
    const cancel = clock.after(HEARING_WAIT, late.resolve);
    const answered = await Promise.race([this.hearing.promise.then(() => true), late.promise.then(() => false)]);
    cancel();
    if (!answered) this.parts.log.info('voice.room.hearing_late', { waitedMs: HEARING_WAIT });
  }

  private async decide(model: VoiceModel, fastByInstall: boolean, gaveWay = false): Promise<() => void> {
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
      const unread = { model, bytes: 0, coming: pid === undefined };
      this.promised.add(unread);
      return () => void this.promised.delete(unread);
    }
    const extra = (first ? HOST_NEEDS : 0) + (used ? LEFT_BEHIND : 0);
    const needs = MODEL_NEEDS[model] + extra;
    const kept = model === 'speaker' ? this.stillToCome() : 0;
    let free = room.bytes - (first || used ? 0 : this.toCome(model, pid === undefined ? 0 : room.held));
    if (room.over !== undefined || needs + kept > free) {
      // What is free with every model of voice gone: hearing would fit then, and only voice's own memory is in the way.
      const own = hears(model) && MODEL_NEEDS[model] + HOST_NEEDS <= room.bytes + (room.held ?? 0);
      if (
        own &&
        room.over === undefined &&
        !downloading &&
        !gaveWay &&
        this.nobodyElse() &&
        (await this.parts.giveWay?.()) === true
      ) {
        this.parts.log.info('voice.room.gave_way', { model, needs, free: Math.max(0, free) });
        return await this.decide(model, fastByInstall, true);
      }
      free = Math.max(0, free);
      this.parts.log.info('voice.room.refused', { model, needs, free, over: room.over });
      if (room.over === 'ferrets') throw new VoiceEngineError('no_memory', AT_THE_EDGE);
      throw new VoiceEngineError(
        'no_memory',
        downloading ? STILL_DOWNLOADING : own ? OWN_MEMORY : doesNotFit(model, needs, free, fastByInstall),
      );
    }
    const promise = { model, bytes: needs, coming: pid === undefined };
    this.promised.add(promise);
    if (first || used) this.base = HOST_NEEDS + (used ? LEFT_BEHIND : 0);
    for (const other of this.letIn) if (sameKind(other, model)) this.letIn.delete(other);
    this.letIn.add(model);
    this.look();
    return () => void this.promised.delete(promise);
  }

  /** What stands beside `model` now: loading, or loaded and its program still there. */
  private standing(model: VoiceModel): VoiceModel[] {
    return this.present().filter(other => !sameKind(other, model));
  }

  /**
   * What is loading, or loaded and its program still there: a model that was let in once and has left is not. One that is just leaving
   * is no answer to who waits for hearing (`staying`), but it still gives back what an Install's test waits for.
   */
  private present(staying = false): VoiceModel[] {
    const programs = this.parts.programs(staying);
    const loads = [...this.promised].map(one => one.model);
    return [...this.letIn].filter(model => loads.includes(model) || programs.has(PROGRAM[model]));
  }

  /**
   * Whether hearing was let in and its program is on its way: let in when none ran, not over yet (a load that failed or was cancelled gives its
   * promise back), and nobody else asks for hearing meanwhile.
   */
  private comes(): boolean {
    return this.asking === 0 && [...this.promised].some(one => one.coming && hears(one.model));
  }

  /** Whether another engine of this voice is loading or loaded. */
  private besides(model: VoiceModel): boolean {
    return this.standing(model).length > 0;
  }

  /**
   * What the models beside this one were let in for and do not hold yet. A model that has only just loaded holds little, and grows with the
   * first sentence it works on: what is free in that second is not free. Counted together, with the host's own part: whichever is larger, what
   * they were let in for or what voice holds, so nothing counts twice. Where nobody can say what voice holds, only loads under way count.
   */
  private toCome(model: VoiceModel, held: number | undefined): number {
    if (held === undefined) return [...this.promised].reduce((sum, one) => sum + one.bytes, 0);
    return Math.max(0, this.asked(model) - held);
  }

  /**
   * Whether what voice keeps loaded serves nobody but the call that asks: no stream is open, or only the one that is just opening. A dictation
   * and a voice tried in Settings are streams too; "Read aloud" is the device's own voice and needs nothing here.
   */
  private nobodyElse(): boolean {
    const { clock, streams } = this.parts;
    const open = streams?.() ?? 0;
    return open === 0 || (clock.nowMs() - this.callAt < OPENS_FOR && Math.min(this.others, open) === 0);
  }

  /** What the models beside this one were let in for, with the host's own part. */
  private asked(model: VoiceModel): number {
    return this.standing(model).reduce<number>((sum, other) => sum + MODEL_NEEDS[other], this.base);
  }

  /** What hearing and speaking of this call still need. */
  private stillToCome(): number {
    const loaded = this.standing('speaker');
    return (loaded.some(hears) ? 0 : HEARING) + (loaded.some(speaks) ? 0 : SPEAKING);
  }

  /**
   * A download loads no model, but it runs in the voice host, which takes memory like any start of it. So it is refused with the same words while
   * voice stays off, and while the ferrets stand at their edge. What is saved already is kept: the next Install goes on from there.
   */
  async download(): Promise<void> {
    if (this.staysOff) throw new VoiceEngineError('no_memory', STAYS_OFF);
    const room = await this.parts.room(this.parts.hostPid()).catch(() => undefined);
    if (room?.over === 'ferrets') throw new VoiceEngineError('no_memory', AT_THE_EDGE);
  }

  /** Somebody pressed voice (never a page that opens the same call again by itself): what stopped before is forgotten, and it may try again. `call`: a call opens. */
  pressed(call = false): void {
    if (call) this.opens(this.parts.streams?.() ?? 0);
    this.staysOff = false;
    this.endings = [];
  }

  /** A call or a dictation opens beside `others` open streams (a page that opens its call again by itself, too). */
  opens(others: number): void {
    this.callAt = this.parts.clock.nowMs();
    this.others = others;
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

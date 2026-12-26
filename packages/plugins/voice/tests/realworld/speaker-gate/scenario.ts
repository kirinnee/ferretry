/**
 * A call, written down and rendered: who speaks when (the ground truth the gate scores against) and the one audio track that
 * is what the microphone hears, with each voice put through its own room. Deterministic from a seed.
 *
 *   owner : the person who pressed Talk (close to the microphone, a little room)
 *   other : a second person in the room (further away, more room)
 *   tv    : a screen in the room: a continuous podcast-like run of OTHER voices, band-limited by its little speaker, in the room
 *
 * Levels are active-speech dBFS (see mix.ts). The owner is -23, the second person -24, the TV `owner - tvBelowDb` (10-15 dB below the person).
 */
import { type Clip, type Library, seconds, shortSegments } from './clips.ts';
import {
  RATE,
  addInto,
  atLevel,
  bandLimit,
  convolve,
  guardClip,
  musicBed,
  rng,
  roomImpulse,
  roomNoise,
  windowRms,
} from './mix.ts';

export type Kind = 'owner' | 'other' | 'tv';
/** `enrol`: the owner's opening words; `long`: 1-8 s; `short`: under a second; `bed`: a TV utterance. */
type Role = 'enrol' | 'long' | 'short' | 'bed';

export interface Segment {
  readonly kind: Kind;
  readonly role: Role;
  readonly speaker: string;
  readonly clipId: string;
  /** Seconds from the start of the track. */
  readonly startS: number;
  readonly endS: number;
  /** The reply cell's tags (see reply-scenario.ts): the episode this segment belongs to and the words it says (as the engine heard them clean). */
  readonly episode?: string;
  readonly text?: string;
}

export interface Scenario {
  readonly name: string;
  readonly seed: number;
  readonly owner: string;
  readonly track: Float32Array;
  readonly segments: readonly Segment[];
  readonly durationS: number;
}

interface Levels {
  readonly ownerDb: number;
  readonly otherDb: number;
  /** How far below the owner the TV plays (10-15 dB is "room level"). */
  readonly tvBelowDb: number;
  readonly noiseDb: number;
}

const DEFAULT_LEVELS: Levels = { ownerDb: -23, otherDb: -24, tvBelowDb: 12, noiseDb: -52 };

export const ROOMS = {
  owner: { rt60: 0.25, reverbDb: -14, delayMs: 0 },
  other: { rt60: 0.35, reverbDb: -9, delayMs: 8 },
  tv: { rt60: 0.45, reverbDb: -5, delayMs: 12 },
} as const;

/** `samples` cut to about `targetS`, ending in the quietest 20 ms window of the last 0.6 s so the cut is not in a word. */
export function cutAtValley(samples: Float32Array, targetS: number): Float32Array {
  const target = Math.round(targetS * RATE);
  if (samples.length <= target) return samples;
  const windows = windowRms(samples.subarray(0, target));
  const from = Math.max(0, windows.length - 30);
  let best = windows.length - 1;
  for (let index = from; index < windows.length; index += 1)
    if ((windows[index] as number) < (windows[best] as number)) best = index;
  return samples.slice(0, (best + 1) * 320);
}

interface Placed {
  readonly kind: Kind;
  readonly role: Role;
  readonly clip: Clip;
  readonly samples: Float32Array;
  readonly startS: number;
}

export const pick = <T>(items: readonly T[], random: () => number): T =>
  items[Math.floor(random() * items.length)] as T;

export const between = (random: () => number, low: number, high: number): number => low + random() * (high - low);

export interface CallOptions {
  readonly owner: string;
  readonly seed: number;
  /** Owner utterances of 1-8 s after the opening (default 22). */
  readonly ownerLong?: number;
  /** Owner utterances under a second (default 10). */
  readonly ownerShort?: number;
  /** Utterances of the second person, interleaved (default 12). 0 for none. */
  readonly otherLong?: number;
  /** The second person's speaker ids (default: two picked from the others). */
  readonly otherSpeakers?: readonly string[];
  /** A TV that plays through the whole call from `startS` for `seconds` (music bed optional). */
  readonly tv?: {
    readonly startS: number;
    readonly seconds: number;
    readonly music?: boolean;
    readonly speakers?: readonly string[];
    /** The silence between one TV utterance and the next, seconds [low, high] (default [0.15, 0.7]: a show with no air; a podcast is [0.3, 1.4]). */
    readonly gapS?: readonly [number, number];
  };
  /** Seconds of nothing before the owner's first word (the Talk press is at 0). Default 1.5. */
  readonly leadS?: number;
  /** When the owner's opening begins (the TV-first case: later than the Talk press). Overrides `leadS`. */
  readonly ownerStartsS?: number;
  /** The gap between one utterance and the next, seconds [low, high] (default [1.4, 4]; a TV scene uses long ones). */
  readonly gapS?: readonly [number, number];
  readonly levels?: Levels;
}

/** The TV: other voices back to back, `seconds` long, as a podcast runs (short gaps, no long silence). */
export function tvRun(
  library: Library,
  speakers: readonly string[],
  seconds_: number,
  random: () => number,
  gapS: readonly [number, number],
): { parts: { clip: Clip; samples: Float32Array; at: number }[] } {
  const parts: { clip: Clip; samples: Float32Array; at: number }[] = [];
  let at = 0;
  let turn = 0;
  const used = new Set<string>();
  while (at < seconds_) {
    // A host and a guest: two voices take turns, each speaking a stretch of a few utterances.
    const speaker = speakers[Math.floor(turn / 3) % speakers.length] as string;
    const clips = (library.speakers.get(speaker) ?? []).filter(clip => !used.has(clip.id));
    const clip = pick(clips.length > 0 ? clips : (library.speakers.get(speaker) as Clip[]), random);
    used.add(clip.id);
    parts.push({ clip, samples: clip.samples, at });
    at += seconds(clip) + between(random, gapS[0], gapS[1]);
    turn += 1;
  }
  return { parts };
}

/** Builds one call. */
export function buildCall(library: Library, options: CallOptions): Scenario {
  const levels = options.levels ?? DEFAULT_LEVELS;
  const random = rng(options.seed);
  const owner = library.speakers.get(options.owner);
  if (owner === undefined) throw new Error(`no speaker ${options.owner} in the clip folder`);
  const others = [...library.speakers.keys()].filter(speaker => speaker !== options.owner);
  const otherSpeakers = options.otherSpeakers ?? [pick(others, random), pick(others, random)];
  const tvSpeakers =
    options.tv?.speakers ??
    others
      .filter(speaker => !otherSpeakers.includes(speaker))
      .sort(() => random() - 0.5)
      .slice(0, 3);

  // The owner's utterances: the opening (long enough to learn a voice from), then 1-8 s ones, then shorts.
  const ownerPool = [...owner].sort(() => random() - 0.5);
  const opening = ownerPool.find(clip => seconds(clip) >= 6) ?? (ownerPool[0] as Clip);
  const rest = ownerPool.filter(clip => clip !== opening);
  const ownerLongN = options.ownerLong ?? 22;
  const ownerShortN = options.ownerShort ?? 10;
  const longs = rest.slice(0, ownerLongN).map(clip => ({
    clip,
    samples: cutAtValley(clip.samples, between(random, 1.2, 8)),
  }));
  const shortPool = ownerPool.flatMap(shortSegments).sort(() => random() - 0.5);
  const shorts = shortPool.slice(0, ownerShortN).map(clip => ({ clip, samples: clip.samples }));
  const otherPool = otherSpeakers.flatMap(speaker => library.speakers.get(speaker) ?? []).sort(() => random() - 0.5);
  const otherN = options.otherLong ?? 12;
  const others_ = otherPool.slice(0, otherN).map(clip => ({
    clip,
    samples: cutAtValley(clip.samples, between(random, 1.2, 8)),
  }));

  // The order: owner utterances, a second person after about every two, a short one now and then.
  const queue: { kind: Kind; role: Role; clip: Clip; samples: Float32Array }[] = [];
  const ownerQueue = [
    ...longs.map(item => ({ ...item, role: 'long' as const })),
    ...shorts.map(item => ({ ...item, role: 'short' as const })),
  ].sort(() => random() - 0.5);
  const otherQueue = [...others_];
  let sinceOther = 0;
  while (ownerQueue.length > 0 || otherQueue.length > 0) {
    const takeOther = otherQueue.length > 0 && (ownerQueue.length === 0 || (sinceOther >= 2 && random() < 0.7));
    if (takeOther) {
      const item = otherQueue.shift() as (typeof others_)[number];
      queue.push({ kind: 'other', role: 'long', ...item });
      sinceOther = 0;
    } else {
      const item = ownerQueue.shift() as (typeof ownerQueue)[number];
      queue.push({ kind: 'owner', role: item.role, clip: item.clip, samples: item.samples });
      sinceOther += 1;
    }
  }

  const placed: Placed[] = [];
  let at = options.leadS ?? 1.5;
  if (options.ownerStartsS !== undefined) at = options.ownerStartsS;
  const first = cutAtValley(opening.samples, 9);
  placed.push({ kind: 'owner', role: 'enrol', clip: opening, samples: first, startS: at });
  at += first.length / RATE;
  for (const item of queue) {
    // A natural gap; a few are tight (a quick reply) but never under the pause that ends a turn (0.5 s) plus a margin.
    at += between(random, options.gapS?.[0] ?? 1.4, options.gapS?.[1] ?? 4);
    placed.push({ ...item, startS: at });
    at += item.samples.length / RATE;
  }
  const endOfTalk = at + 3;

  const tvParts =
    options.tv === undefined
      ? []
      : tvRun(library, tvSpeakers, options.tv.seconds, random, options.tv.gapS ?? [0.15, 0.7]).parts;
  const durationS = Math.max(endOfTalk, options.tv === undefined ? 0 : options.tv.startS + options.tv.seconds + 2);
  const length = Math.ceil(durationS * RATE);
  const tracks = { owner: new Float32Array(length), other: new Float32Array(length), tv: new Float32Array(length) };
  const segments: Segment[] = [];
  for (const item of placed) {
    const db = item.kind === 'owner' ? levels.ownerDb : levels.otherDb;
    addInto(tracks[item.kind], atLevel(item.samples, db), Math.round(item.startS * RATE));
    segments.push({
      kind: item.kind,
      role: item.role,
      speaker: item.clip.speaker,
      clipId: item.clip.id,
      startS: item.startS,
      endS: item.startS + item.samples.length / RATE,
    });
  }
  if (options.tv !== undefined) {
    const tvStart = options.tv.startS;
    for (const part of tvParts) {
      addInto(
        tracks.tv,
        atLevel(part.samples, levels.ownerDb - levels.tvBelowDb),
        Math.round((tvStart + part.at) * RATE),
      );
      segments.push({
        kind: 'tv',
        role: 'bed',
        speaker: part.clip.speaker,
        clipId: part.clip.id,
        startS: tvStart + part.at,
        endS: tvStart + part.at + part.samples.length / RATE,
      });
    }
    if (options.tv.music === true)
      addInto(
        tracks.tv,
        musicBed(Math.round(options.tv.seconds * RATE), levels.ownerDb - levels.tvBelowDb - 6, options.seed + 7),
        Math.round(tvStart * RATE),
      );
  }

  // Each voice through its own room, then summed with the room's hiss.
  const mix = new Float32Array(length);
  const owned = convolve(tracks.owner, roomImpulse({ ...ROOMS.owner, seed: options.seed + 1 }));
  const other = convolve(tracks.other, roomImpulse({ ...ROOMS.other, seed: options.seed + 2 }));
  const tv = convolve(bandLimit(tracks.tv, 160, 7_000), roomImpulse({ ...ROOMS.tv, seed: options.seed + 3 }));
  addInto(mix, owned, 0);
  addInto(mix, other, 0);
  addInto(mix, tv, 0);
  addInto(mix, roomNoise(mix.length, levels.noiseDb, options.seed + 4), 0);
  return {
    name: `${options.owner}#${String(options.seed)}`,
    seed: options.seed,
    owner: options.owner,
    track: guardClip(mix),
    segments: segments.sort((a, b) => a.startS - b.startS),
    durationS,
  };
}

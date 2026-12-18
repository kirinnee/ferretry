/**
 * THE REPLY CALL: a scripted call in which the machine's reply is PLAYING while other sound reaches the microphone, the case the
 * other cells never cover (no cell played a reply: review P0-1). One call is: the owner's opening and two utterances (so the lock has
 * learned the voice), then a run of EPISODES. Each episode asks the machine to speak one reply (about 17 s of Kokoro, `REPLY`), and
 * puts something into the microphone while it plays:
 *
 *   owner      : three phrases of the owner's own voice over the reply ("yes do it", "no the other one", and the like);
 *   other      : the same from a second person in the room;
 *   tv         : a TV talking continuously over the whole reply (a podcast-like run of other voices);
 *   tv-phrases : the TV's short phrases, a few seconds apart;
 *   both       : the TV talking continuously AND the owner's phrases over it;
 *   owner-stop : the owner's bare stop word (when the voice has one);
 *   other-stop : a second person's bare stop word;
 *   tv-stop    : the TV's bare stop word.
 *
 * The microphone carries no echo of the reply here (see `ReplyPlan`). Phrases are placed from the NOMINAL start of the reply (the first
 * sound comes about 1.4 s after the line is asked for); what is scored as "over the reply" is read from the sound that really went down.
 */
import { REPLY_LINES } from './reply-lines.ts';
import type { ReplyPlan } from './call-run.ts';
import { type Clip, type Library, seconds } from './clips.ts';
import { RATE, addInto, atLevel, bandLimit, convolve, guardClip, rng, roomImpulse, roomNoise } from './mix.ts';
import type { Phrase } from './phrases.ts';
import { ROOMS, type Scenario, type Segment, between, cutAtValley, pick, tvRun } from './scenario.ts';

export type EpisodeKind = 'owner' | 'other' | 'tv' | 'tv-phrases' | 'both' | 'owner-stop' | 'other-stop' | 'tv-stop';

interface Episode {
  readonly kind: EpisodeKind;
  /** The line frames go down at `fromS`; the reply's first sound is expected at `replyAtS`; the next episode begins at `toS`. */
  readonly fromS: number;
  readonly replyAtS: number;
  readonly toS: number;
}

export interface ReplyScenario extends Scenario {
  readonly episodes: readonly Episode[];
  readonly lines: ReplyPlan['lines'];
}

/** How long after the line is asked for the reply's first sound is expected (the barge cells measure about 1.3 s). */
const FIRST_SOUND_S = 1.4;
/** One episode: the reply's 17 s, then a pause long enough for its echo tail and the end of any turn. */
const EPISODE_S = 27;
/** When, seconds after the reply's first sound, the phrases of an episode land. */
const PHRASE_AT = [3.5, 8, 12.5] as const;
const STOP_AT = 5;
/** How far below the person the TV plays. */
const TV_BELOW_DB = 12;

export interface ReplyCallOptions {
  readonly owner: string;
  readonly seed: number;
  readonly ownerBank: readonly Phrase[];
  /** The second people's banks, by speaker (never the owner). */
  readonly othersBank: ReadonlyMap<string, readonly Phrase[]>;
  readonly episodes: readonly EpisodeKind[];
  /** The owner's own recordings, when the owner is not one of the clip folder's voices (the synthetic owner: see `kokoroOwner`). */
  readonly ownerClips?: readonly Clip[];
  /** A bare stop word in another voice (a second person's, a TV's): the clip folder has none, so they are made (see `otherStopsOf`). */
  readonly otherStops?: readonly Phrase[];
}

const pickPhrase = (
  bank: readonly Phrase[],
  random: () => number,
  ...classes: readonly Phrase['cls'][]
): Phrase | undefined => {
  const pool = bank.filter(phrase => classes.includes(phrase.cls));
  return pool.length === 0 ? undefined : pick(pool, random);
};

/** The episodes a voice can make with what it says: a bank with no stop phrase has no stop episode. */
export function episodesFor(ownerBank: readonly Phrase[], otherStops: readonly Phrase[]): EpisodeKind[] {
  const kinds: EpisodeKind[] = ['owner', 'other', 'tv', 'tv-phrases', 'both'];
  if (ownerBank.some(phrase => phrase.cls === 'stop')) kinds.push('owner-stop');
  if (otherStops.length > 0) kinds.push('other-stop', 'tv-stop');
  return kinds;
}

export function buildReplyCall(library: Library, options: ReplyCallOptions): ReplyScenario {
  const random = rng(options.seed);
  const owner = options.ownerClips ?? library.speakers.get(options.owner);
  if (owner === undefined) throw new Error(`no speaker ${options.owner} in the clip folder`);
  const otherIds = [...options.othersBank.keys()].filter(id => id !== options.owner);
  const otherSpeakers = otherIds.slice(0, 2);
  const tvSpeakers = [...library.speakers.keys()]
    .filter(id => id !== options.owner && !otherSpeakers.includes(id))
    .sort(() => random() - 0.5)
    .slice(0, 3);
  const tvPhraseBank = tvSpeakers.flatMap(id => options.othersBank.get(id) ?? []);
  const personBank = otherSpeakers.flatMap(id => options.othersBank.get(id) ?? []);
  const anyOtherBank = [...options.othersBank.values()].flat();

  const segments: Segment[] = [];
  const placed: { kind: 'owner' | 'other' | 'tv'; samples: Float32Array; startS: number; db: number }[] = [];
  const add = (
    kind: 'owner' | 'other' | 'tv',
    role: Segment['role'],
    clip: Clip,
    samples: Float32Array,
    startS: number,
    episode: string,
    text?: string,
  ): void => {
    placed.push({ kind, samples, startS, db: kind === 'owner' ? -23 : kind === 'other' ? -24 : -23 - TV_BELOW_DB });
    segments.push({
      kind,
      role,
      speaker: clip.speaker,
      clipId: clip.id,
      startS,
      endS: startS + samples.length / RATE,
      episode,
      ...(text === undefined ? {} : { text }),
    });
  };

  // The opening and two utterances: the voiceprint is learned before the first reply.
  const pool = [...owner].sort(() => random() - 0.5);
  const opening = pool.find(clip => seconds(clip) >= 6) ?? (pool[0] as Clip);
  const first = cutAtValley(opening.samples, 9);
  let at = 1.5;
  add('owner', 'enrol', opening, first, at, 'opening');
  at += first.length / RATE;
  for (const clip of pool.filter(each => each !== opening).slice(0, 2)) {
    at += between(random, 1.6, 2.6);
    const samples = cutAtValley(clip.samples, between(random, 3, 5));
    add('owner', 'long', clip, samples, at, 'opening');
    at += samples.length / RATE;
  }

  const episodes: Episode[] = [];
  const lines: { atS: number; id: number; text: string }[] = [];
  let lineId = 0;
  for (const kind of options.episodes) {
    const fromS = Math.ceil(at + 2);
    const replyAtS = fromS + FIRST_SOUND_S;
    const episode = `${kind}@${String(Math.round(fromS))}`;
    episodes.push({ kind, fromS, replyAtS, toS: fromS + EPISODE_S });
    for (const text of REPLY_LINES) lines.push({ atS: fromS, id: lineId++, text });
    const phrases = (
      bank: readonly Phrase[],
      who: 'owner' | 'other' | 'tv',
      times: readonly number[],
      ...cls: Phrase['cls'][]
    ): void => {
      for (const offset of times) {
        const phrase = pickPhrase(bank, random, ...cls) ?? pickPhrase(bank, random, 'short', 'answer');
        if (phrase === undefined) continue;
        add(who, 'short', phrase.clip, phrase.clip.samples, replyAtS + offset, episode, phrase.text);
      }
    };
    const tvRunOver = (): void => {
      const run = tvRun(library, tvSpeakers, 16, random, [0.15, 0.7]);
      for (const part of run.parts) add('tv', 'bed', part.clip, part.samples, replyAtS + 0.5 + part.at, episode);
    };
    switch (kind) {
      case 'owner':
        phrases(options.ownerBank, 'owner', PHRASE_AT, 'answer', 'short');
        break;
      case 'other':
        phrases(personBank.length > 0 ? personBank : anyOtherBank, 'other', PHRASE_AT, 'answer', 'short');
        break;
      case 'tv':
        tvRunOver();
        break;
      case 'tv-phrases':
        phrases(tvPhraseBank.length > 0 ? tvPhraseBank : anyOtherBank, 'tv', PHRASE_AT, 'answer', 'short');
        break;
      case 'both':
        tvRunOver();
        phrases(options.ownerBank, 'owner', [4, 9.5, 13.5], 'answer', 'short');
        break;
      case 'owner-stop':
        phrases(options.ownerBank, 'owner', [STOP_AT], 'stop');
        break;
      case 'other-stop':
        phrases(options.otherStops ?? personBank, 'other', [STOP_AT], 'stop');
        break;
      case 'tv-stop':
        phrases(options.otherStops ?? tvPhraseBank, 'tv', [STOP_AT], 'stop');
        break;
    }
    at = fromS + EPISODE_S - 2;
  }

  const durationS = at + 8;
  const length = Math.ceil(durationS * RATE);
  const mix = new Float32Array(length);
  for (const kind of ['owner', 'other', 'tv'] as const) {
    const track = new Float32Array(length);
    for (const item of placed.filter(each => each.kind === kind))
      addInto(track, atLevel(item.samples, item.db), Math.round(item.startS * RATE));
    const room = { ...ROOMS[kind], seed: options.seed + (kind === 'owner' ? 1 : kind === 'other' ? 2 : 3) };
    const heard = convolve(kind === 'tv' ? bandLimit(track, 160, 7_000) : track, roomImpulse(room));
    addInto(mix, heard, 0);
  }
  addInto(mix, roomNoise(mix.length, -52, options.seed + 4), 0);
  return {
    name: `${options.owner}#${String(options.seed)}-reply`,
    seed: options.seed,
    owner: options.owner,
    track: guardClip(mix),
    segments: segments.sort((a, b) => a.startS - b.startS),
    durationS,
    episodes,
    lines,
  };
}

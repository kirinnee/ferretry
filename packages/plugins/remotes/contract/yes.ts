import { z } from 'zod';

/**
 * THE OWNER'S YES TO COMMANDS ON A WORKER, AS THE WORKER ITSELF CHECKS IT (docs/remotes.md, "Commands").
 *
 * The page makes a passkey for this alone and its public half travels to the worker in the line the owner runs there. From then on the
 * worker lets a ferret's commands in only on a signature by that passkey over the words below. The daemon carries it and can make none,
 * so neither a paired device somebody added, nor the host's own token, nor a file written by hand opens a worker.
 *
 * WHAT IS SIGNED is a WebAuthn assertion whose challenge is {@link SIGNED_FIRST_WORDS} and then the SHA-256 of a JSON list. It is
 * longer than the 32 bytes every other passkey prompt of the app signs, and that prompt refuses any other length before it opens: no
 * daemon can have one of these signed as an "unlock". A list in JSON, never fields put one behind the other, so no field can end inside
 * another. The worker counts it from ITS OWN name, user, line of words and number; the page counts it from what it SHOWS.
 */

/** Begins every signed challenge. */
export const SIGNED_FIRST_WORDS = 'ferretry-worker-yes:1:';
/** How long a number the worker gave out may be used. */
export const YES_NUMBER_LIVES_MS = 5 * 60_000;
/** The most a yes may allow. */
export const YES_MAX_MINUTES = 24 * 60;
/** The owner's line about what a worker reaches. */
export const REACHES_MAX = 160;
/** No control sign, no sign that is not seen, no second line: what a hello may hold. */
export const SEEN_SIGNS_ONLY = /^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u;
/** THE ONE SHAPE OF THAT LINE, for the page, the worker that keeps it and the hello that carries it: a line a hello refuses would keep the worker out. */
export const isReachesLine = (text: string): boolean =>
  text === '' || (text.length <= REACHES_MAX && SEEN_SIGNS_ONLY.test(text));
export const REACHES_REFUSED = `Write it in one line of ${REACHES_MAX} signs at most, without signs that can not be seen. Some emoji hold one.`;
export const WHY_MAX = 300;
/** How many keys may say yes to one worker (a person's phones). */
export const YES_KEYS_MAX = 8;

/** What stands on the card and is the worker's own: it puts its own copy in when it checks. */
export interface WorkerSaysOfItself {
  /** The device id its session proved. */
  readonly worker: string;
  readonly name: string;
  readonly user: string;
  readonly reaches: string;
  /** The worker's random number for this one press. */
  readonly number: string;
}

/** What a yes can let a ferret do on a worker, in the order a card names it. A name is added with the thing it names, never before. */
export const YES_ALLOWS = ['run', 'terminal', 'page'] as const;
export type YesAllows = (typeof YES_ALLOWS)[number];
/** The names known here, each once and in one order, so that two ends write one list the same way. */
export const allowsKnown = (names: readonly string[]): readonly YesAllows[] =>
  YES_ALLOWS.filter(name => names.includes(name));

/**
 * What a worker says beside them when web pages do not open there, so that nobody gives a yes for them: this word and its own word for why
 * (`nopageroot`). An end that does not know it reads over it.
 */
export const NO_PAGE = 'nopage';

/** What a ferret asked for, as the card shows it. */
export interface YesAsked {
  readonly ferret: string;
  readonly minutes: number;
  readonly why: string;
  /** What the card said a yes allows. Absent: commands and nothing else, the one thing a yes was for before there was a list. */
  readonly allows?: readonly YesAllows[];
}

export type SignedWords =
  /** Lets one ferret run commands for so many minutes. */
  | (WorkerSaysOfItself & {
      readonly for: 'run';
      readonly ferret: string;
      readonly minutes: number;
      readonly why: string;
    })
  /**
   * Lets one ferret do what `allows` names, for so many minutes. The list is signed as it was shown, so a yes never grows: what a later
   * version of either end can do as well is not in it.
   */
  | (WorkerSaysOfItself & {
      readonly for: 'use';
      readonly ferret: string;
      readonly minutes: number;
      readonly why: string;
      readonly allows: readonly YesAllows[];
    })
  /** Changes the line of what the worker reaches; `reaches` is the line until now. */
  | (WorkerSaysOfItself & { readonly for: 'reaches'; readonly next: string });

/** The list as it is hashed. The first field names what the yes is for, so a yes for one thing never does another. */
export function signedList(words: SignedWords): string {
  const own = [words.worker, words.number, words.name, words.user, words.reaches];
  if (words.for === 'reaches') return JSON.stringify(['reaches', ...own, words.next]);
  const asked = [words.ferret, words.minutes, words.why];
  return JSON.stringify(words.for === 'run' ? ['run', ...own, ...asked] : ['use', ...own, ...asked, words.allows]);
}

/** The words of one yes. The page and the worker both write them here. */
export const yesWords = (own: WorkerSaysOfItself, { allows, ...asked }: YesAsked): SignedWords =>
  allows === undefined ? { for: 'run', ...own, ...asked } : { for: 'use', ...own, ...asked, allows };

const sha256 = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice()));

/** The challenge the passkey signs for these words. */
export async function signedChallenge(words: SignedWords): Promise<Uint8Array> {
  const first = new TextEncoder().encode(SIGNED_FIRST_WORDS);
  const hash = await sha256(new TextEncoder().encode(signedList(words)));
  const challenge = new Uint8Array(first.length + hash.length);
  challenge.set(first);
  challenge.set(hash, first.length);
  return challenge;
}

/** The public half of the passkey, and the one page address it may sign at. */
export interface YesKey {
  /** COSE: ES256, EdDSA or RS256. */
  readonly algorithm: -7 | -8 | -257;
  /** SubjectPublicKeyInfo, base64url. */
  readonly spki: string;
  readonly origin: string;
}

const YesKeyShape = z.strictObject({
  a: z.union([z.literal(-7), z.literal(-8), z.literal(-257)]),
  k: z
    .string()
    .min(40)
    .max(800)
    .regex(/^[A-Za-z0-9_-]+$/u),
  o: z
    .url()
    .max(253)
    .refine(text => URL.canParse(text) && new URL(text).origin === text, 'an origin, nothing behind it'),
});

const YES_KEY_START = 'fyk1_';
const base64Url = (text: string): string => btoa(text).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

/** The key as one word for a command line. Nothing in it is secret; that it is the RIGHT one is what {@link yesKeyMark} is for. */
export const yesKeyText = (key: YesKey): string =>
  `${YES_KEY_START}${base64Url(JSON.stringify({ a: key.algorithm, k: key.spki, o: key.origin }))}`;

export function readYesKey(text: string): YesKey | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith(YES_KEY_START) || trimmed.length > 2_048) return undefined;
  try {
    const parsed = YesKeyShape.safeParse(
      JSON.parse(atob(trimmed.slice(YES_KEY_START.length).replaceAll('-', '+').replaceAll('_', '/'))),
    );
    return parsed.success ? { algorithm: parsed.data.a, spki: parsed.data.k, origin: parsed.data.o } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The key's short form, sixteen signs in four groups, shown by the page AND by the worker: the line goes through a clipboard, and the
 * one look that compares the two is what makes the key the owner's and nobody else's.
 */
export async function yesKeyMark(key: YesKey): Promise<string> {
  const hash = await sha256(new TextEncoder().encode(yesKeyText(key)));
  const hex = [...hash.subarray(0, 8)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return (hex.toUpperCase().match(/.{4}/gu) ?? []).join(' ');
}

/** What the page sends with a yes: the browser's answer, without the passkey's id, which never leaves the page. */
export interface YesProof {
  readonly clientDataJSON: string;
  readonly authenticatorData: string;
  readonly signature: string;
}

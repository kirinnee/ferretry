import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  isReachesLine,
  REACHES_REFUSED,
  readYesKey,
  allowsKnown,
  type SignedWords,
  signedChallenge,
  type WorkerSaysOfItself,
  type YesAllows,
  type YesAsked,
  YES_KEYS_MAX,
  YES_MAX_MINUTES,
  YES_NUMBER_LIVES_MS,
  type YesKey,
  type YesProof,
  yesKeyText,
  yesWords,
} from '../../contract/index.ts';
import { KeyFileError, WORKER_BIN } from '../key-file.ts';

/**
 * WHOSE YES THIS WORKER TAKES, and the check of it. The worker asks nobody for this: it has the public half of the owner's passkey, from
 * the line the owner ran here, and lets commands in on nothing else.
 *
 * ROOT'S FILE in {@link SYSTEM_DIRECTORY}, ONCE IT IS THERE, COUNTS ALONE, ALSO WHEN IT IS EMPTY: what root closed is closed. Without one it is
 * the user's own file, which a command this worker once ran could rewrite; docs/remotes.md says so, and what ends it (a second user).
 */

const SYSTEM_DIRECTORY = `/etc/${WORKER_BIN}`;
const KEYS_FILE = 'yes-from';
const REACHES_FILE = 'reaches.json';

const ProofShape = z.strictObject({
  clientDataJSON: z.string(),
  authenticatorData: z.string(),
  signature: z.string(),
});

/** The owner's line with the signature it came with: it is checked again each time it is said, so a line written by hand says nothing. */
const KeptReachesShape = z.strictObject({
  version: z.literal(1),
  worker: z.string(),
  number: z.string(),
  name: z.string(),
  user: z.string(),
  before: z.string(),
  reaches: z.string().refine(isReachesLine),
  proof: ProofShape,
});

/** Lines of keys from a file only its owner can write, or `undefined` when there is none. */
function keysIn(path: string, uid: number | undefined): readonly YesKey[] | undefined {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch (reason) {
    if ((reason as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new KeyFileError(`Cannot read ${path}: ${(reason as Error).message}`);
  }
  if (!stat.isFile() || (uid !== undefined && stat.uid !== uid) || (stat.mode & 0o022) !== 0)
    throw new KeyFileError(`${path} could have been written by somebody else, so whose yes to take is not known.`);
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap(line => readYesKey(line) ?? []);
}

export interface KeyPlaces {
  /** The worker's own directory. */
  readonly directory: string;
  readonly system?: string;
  /** Who runs this. */
  readonly uid?: number | undefined;
  /** Whose file in the system's place counts. */
  readonly root?: number;
}

/** Root's file, when it is there. */
const rootsKeys = ({ system = SYSTEM_DIRECTORY, root = 0 }: KeyPlaces): readonly YesKey[] | undefined =>
  keysIn(join(system, KEYS_FILE), root);

/** The keys whose yes counts here, read afresh: one taken away counts no more from that moment. */
export function yesKeys(places: KeyPlaces): readonly YesKey[] {
  const { directory, uid = process.getuid?.() } = places;
  return rootsKeys(places) ?? keysIn(join(directory, KEYS_FILE), uid) ?? [];
}

/** The file this user changes. Refused beside root's file: a change of the user's own would be said to count, and would not. */
export function keysToChange(places: KeyPlaces, line: string): { readonly path: string; readonly asRoot: boolean } {
  const { directory, system = SYSTEM_DIRECTORY, uid = process.getuid?.(), root = 0 } = places;
  const roots = join(system, KEYS_FILE);
  if (uid === root) return { path: roots, asRoot: true };
  if (rootsKeys(places) !== undefined)
    throw new KeyFileError(
      `Only root says whose yes counts on this computer (${roots}). Nothing was changed. Run it with sudo: sudo ${WORKER_BIN} yes-from ${line}`,
    );
  return { path: join(directory, KEYS_FILE), asRoot: false };
}

/** The keys are public; only who may WRITE them matters, and the system's file must be readable by the worker's user. */
function writeKeys(path: string, keys: readonly YesKey[], asRoot: boolean): void {
  mkdirSync(dirname(path), { recursive: true, mode: asRoot ? 0o755 : 0o700 });
  writeWhole(path, keys.map(one => `${yesKeyText(one)}\n`).join(''), asRoot ? 0o644 : 0o600);
}

function writeWhole(path: string, text: string, mode: number): void {
  const temporary = `${path}.${process.pid}.tmp`;
  rmSync(temporary, { force: true });
  writeFileSync(temporary, text, { mode, flag: 'wx' });
  chmodSync(temporary, mode);
  renameSync(temporary, path);
}

/** Adds a key. Run by root it goes to the system's place, where no command of this worker can reach it. Answers the file. */
export function addYesKey(key: YesKey, places: KeyPlaces): string {
  const text = yesKeyText(key);
  const { path, asRoot } = keysToChange(places, text);
  const known = keysIn(path, places.uid ?? process.getuid?.()) ?? [];
  if (known.some(one => yesKeyText(one) === text)) return path;
  if (known.length >= YES_KEYS_MAX)
    throw new KeyFileError(
      `${YES_KEYS_MAX} passkeys can say yes here already. Take them away first: ${WORKER_BIN} yes-from --remove.`,
    );
  writeKeys(path, [...known, key], asRoot);
  return path;
}

/** Takes every key away: nobody's yes counts here until a new line is run. Answers what a person is told. Root's file stays, empty, and so decides. */
export function removeYesKeys(places: KeyPlaces): string {
  const { path, asRoot } = keysToChange(places, '--remove');
  if (asRoot) {
    writeKeys(path, [], true);
    return [
      "Nobody's yes counts on this computer now, and what ran on one ends.",
      `${path} stays, empty: from now on only a line that is run with sudo counts here.`,
      `To let each user's own file count again: sudo rm ${path}`,
    ].join('\n');
  }
  if (keysIn(path, places.uid ?? process.getuid?.()) === undefined) return 'Nobody could say yes here.';
  rmSync(path, { force: true });
  return `Taken back: ${path} is gone, and what ran on such a yes ends now.`;
}

export interface OwnersYesPorts {
  /** This worker as it says itself, without its line of words and the number. */
  readonly self: Pick<WorkerSaysOfItself, 'worker' | 'name' | 'user'>;
  readonly keys: () => readonly YesKey[];
  /** What this worker was started for, as its hello says it. */
  readonly can: readonly YesAllows[];
  /** Checks one assertion against one key: the product's one reading of WebAuthn (`@ferretry/plugin-access/passkey-check`). */
  readonly check: (key: YesKey, proof: YesProof, challenge: Uint8Array) => Promise<boolean>;
  readonly random: () => string;
  /** A clock that only runs forward. */
  readonly forward: () => number;
  readonly readReaches: () => string | undefined;
  readonly writeReaches: (text: string) => void;
}

/** The worker's own place for the owner's line. */
export const reachesFile = (directory: string) => ({
  readReaches: (): string | undefined => {
    try {
      return readFileSync(join(directory, REACHES_FILE), 'utf8');
    } catch {
      return undefined;
    }
  },
  writeReaches: (text: string): void => writeWhole(join(directory, REACHES_FILE), text, 0o600),
});

type Verdict<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly sentence: string };

const NUMBER_GONE = 'That took longer than five minutes, or it was answered already.';
const NOT_A_LIST = 'What that yes allows was not written the way this computer reads it.';
const MORE_THAN_HERE =
  'That yes allows something the worker on that computer was not started for. Look at the request again.';
/** Its name, for the person holds another computer in the hand. Why stands in this worker's own log. */
const notSigned = (name: string): string => `${name} did not accept that passkey.`;
/** Numbers held at once: more presses than this are not one owner's. */
const NUMBERS_MAX = 16;

/** The numbers, the line of words and the verdicts of one running worker. */
export class OwnersYes {
  /** press -> its number. Memory only: a worker started again has given out none. */
  readonly #numbers = new Map<string, { readonly number: string; readonly until: number }>();

  constructor(private readonly ports: OwnersYesPorts) {}

  /** A number for one press. An older one of the same press is struck out. */
  async number(press: string): Promise<Omit<WorkerSaysOfItself, 'worker'>> {
    this.#numbers.delete(press);
    const now = this.ports.forward();
    for (const [name, held] of this.#numbers)
      if (held.until <= now || this.#numbers.size >= NUMBERS_MAX) this.#numbers.delete(name);
    const number = this.ports.random();
    this.#numbers.set(press, { number, until: now + YES_NUMBER_LIVES_MS });
    return { number, name: this.ports.self.name, user: this.ports.self.user, reaches: await this.reaches() };
  }

  /** The owner's line, or nothing: one that no known key signed for THIS worker under its name of today is not said. */
  async reaches(): Promise<string> {
    const text = this.ports.readReaches();
    if (text === undefined) return '';
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return '';
    }
    const kept = KeptReachesShape.safeParse(raw);
    if (!kept.success) return '';
    const { worker, number, name, user, before, reaches, proof } = kept.data;
    const { self } = this.ports;
    if (worker !== self.worker || name !== self.name || user !== self.user) return '';
    const signed = await this.#signer(
      { for: 'reaches', worker, number, name, user, reaches: before, next: reaches },
      proof,
    );
    return signed === undefined ? '' : reaches;
  }

  /** Whether this yes holds, and for what. The number is struck out before the answer, so no yes is ever taken twice. */
  async run(
    press: string,
    yes: Omit<YesAsked, 'allows'> & { readonly allows?: readonly string[] },
    proof: YesProof,
  ): Promise<Verdict<{ readonly key: YesKey; readonly allows: readonly YesAllows[] }>> {
    if (!Number.isInteger(yes.minutes) || yes.minutes < 1 || yes.minutes > YES_MAX_MINUTES)
      return { ok: false, sentence: 'A yes lasts at most 24 hours.' };
    // All of the list or none of it: an unknown name, one twice, another order or an empty list is no yes, so what the card said and what
    // is granted can not differ.
    const { allows: asked, ...rest } = yes;
    const allows = allowsKnown(asked ?? ['run']);
    if (asked !== undefined && (allows.length === 0 || JSON.stringify(asked) !== JSON.stringify(allows)))
      return { ok: false, sentence: NOT_A_LIST };
    if (!allows.every(each => this.ports.can.includes(each))) return { ok: false, sentence: MORE_THAN_HERE };
    const number = this.#take(press);
    if (number === undefined) return { ok: false, sentence: NUMBER_GONE };
    const own = { ...this.ports.self, number, reaches: await this.reaches() };
    const key = await this.#signer(yesWords(own, asked === undefined ? rest : { ...rest, allows }), proof);
    return key === undefined ? { ok: false, sentence: notSigned(this.ports.self.name) } : { ok: true, key, allows };
  }

  /** Keeps a new line of words, with its signature. */
  async change(press: string, next: string, proof: YesProof): Promise<Verdict<object>> {
    if (!isReachesLine(next)) return { ok: false, sentence: REACHES_REFUSED };
    const number = this.#take(press);
    if (number === undefined) return { ok: false, sentence: NUMBER_GONE };
    const before = await this.reaches();
    const { self } = this.ports;
    const key = await this.#signer({ for: 'reaches', ...self, number, reaches: before, next }, proof);
    if (key === undefined) return { ok: false, sentence: notSigned(this.ports.self.name) };
    this.ports.writeReaches(
      `${JSON.stringify({ version: 1, ...self, number, before, reaches: next, proof } satisfies z.infer<typeof KeptReachesShape>)}\n`,
    );
    return { ok: true };
  }

  /** Whether a key still counts: a grant ends with the key that gave it. */
  stillKnown(key: YesKey): boolean {
    const text = yesKeyText(key);
    try {
      return this.ports.keys().some(one => yesKeyText(one) === text);
    } catch {
      return false;
    }
  }

  #take(press: string): string | undefined {
    const held = this.#numbers.get(press);
    this.#numbers.delete(press);
    return held === undefined || held.until <= this.ports.forward() ? undefined : held.number;
  }

  /** The known key that signed exactly these words, or none. */
  async #signer(words: SignedWords, proof: YesProof): Promise<YesKey | undefined> {
    const challenge = await signedChallenge(words);
    for (const key of this.ports.keys()) if (await this.ports.check(key, proof, challenge)) return key;
    return undefined;
  }
}

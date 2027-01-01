import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  REACHES_MAX,
  readYesKey,
  type SignedWords,
  signedChallenge,
  type WorkerSaysOfItself,
  YES_KEYS_MAX,
  YES_MAX_MINUTES,
  YES_NUMBER_LIVES_MS,
  type YesKey,
  type YesProof,
  yesKeyText,
} from '../../contract/index.ts';
import { KeyFileError, WORKER_BIN } from '../key-file.ts';

/**
 * WHOSE YES THIS WORKER TAKES, and the check of it. The worker asks nobody for this: it has the public half of the owner's passkey, from
 * the line the owner ran here, and lets commands in on nothing else.
 *
 * Keys that root put in {@link SYSTEM_DIRECTORY} are the only ones that count when there are any. Otherwise they are the user's own
 * file, which a command this worker once ran could rewrite; docs/remotes.md says so, and what ends it (a second user).
 */

export const SYSTEM_DIRECTORY = `/etc/${WORKER_BIN}`;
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
  reaches: z.string().max(REACHES_MAX),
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
  readonly uid?: number | undefined;
}

/** The keys whose yes counts here, read afresh: one taken away counts no more from that moment. */
export function yesKeys({
  directory,
  system = SYSTEM_DIRECTORY,
  uid = process.getuid?.(),
}: KeyPlaces): readonly YesKey[] {
  const fromRoot = keysIn(join(system, KEYS_FILE), 0);
  return fromRoot !== undefined && fromRoot.length > 0 ? fromRoot : (keysIn(join(directory, KEYS_FILE), uid) ?? []);
}

function writeWhole(path: string, text: string, mode: number): void {
  const temporary = `${path}.${process.pid}.tmp`;
  rmSync(temporary, { force: true });
  writeFileSync(temporary, text, { mode, flag: 'wx' });
  chmodSync(temporary, mode);
  renameSync(temporary, path);
}

/** Adds a key. Run by root it goes to the system's place, where no command of this worker can reach it. Answers the file. */
export function addYesKey(
  key: YesKey,
  { directory, system = SYSTEM_DIRECTORY, uid = process.getuid?.() }: KeyPlaces,
): string {
  const place = uid === 0 ? system : directory;
  const path = join(place, KEYS_FILE);
  const known = keysIn(path, uid) ?? [];
  const text = yesKeyText(key);
  if (known.some(one => yesKeyText(one) === text)) return path;
  if (known.length >= YES_KEYS_MAX)
    throw new KeyFileError(
      `${YES_KEYS_MAX} passkeys can say yes here already. Take them away first: ${WORKER_BIN} yes-from --remove.`,
    );
  // The keys are public; only who may WRITE them matters, and the system's file must be readable by the worker's user.
  mkdirSync(place, { recursive: true, mode: uid === 0 ? 0o755 : 0o700 });
  writeWhole(path, [...known, key].map(one => `${yesKeyText(one)}\n`).join(''), uid === 0 ? 0o644 : 0o600);
  return path;
}

/** Takes every key away: nobody's yes counts here until a new line is run. Answers the file, or `undefined` when there was none. */
export function removeYesKeys({
  directory,
  system = SYSTEM_DIRECTORY,
  uid = process.getuid?.(),
}: KeyPlaces): string | undefined {
  const path = join(uid === 0 ? system : directory, KEYS_FILE);
  if (keysIn(path, uid) === undefined) return undefined;
  rmSync(path, { force: true });
  return path;
}

export interface OwnersYesPorts {
  /** This worker as it says itself, without its line of words and the number. */
  readonly self: Pick<WorkerSaysOfItself, 'worker' | 'name' | 'user'>;
  readonly keys: () => readonly YesKey[];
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

const NUMBER_GONE = 'That took longer than five minutes, or it was answered already. Press it again.';
const NOT_SIGNED =
  'This computer did not take that yes. Either the passkey is not one it knows, or something on the card is not what it says of itself. Look at the card again, then press it again.';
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

  /** Whether this yes holds. The number is struck out before the answer, so no yes is ever taken twice. */
  async run(
    press: string,
    yes: { readonly ferret: string; readonly minutes: number; readonly why: string },
    proof: YesProof,
  ): Promise<Verdict<{ readonly key: YesKey }>> {
    if (!Number.isInteger(yes.minutes) || yes.minutes < 1 || yes.minutes > YES_MAX_MINUTES)
      return { ok: false, sentence: 'A yes lasts at most 24 hours.' };
    const number = this.#take(press);
    if (number === undefined) return { ok: false, sentence: NUMBER_GONE };
    const key = await this.#signer(
      { for: 'run', ...this.ports.self, number, reaches: await this.reaches(), ...yes },
      proof,
    );
    return key === undefined ? { ok: false, sentence: NOT_SIGNED } : { ok: true, key };
  }

  /** Keeps a new line of words, with its signature. */
  async change(press: string, next: string, proof: YesProof): Promise<Verdict<object>> {
    const number = this.#take(press);
    if (number === undefined) return { ok: false, sentence: NUMBER_GONE };
    const before = await this.reaches();
    const { self } = this.ports;
    const key = await this.#signer({ for: 'reaches', ...self, number, reaches: before, next }, proof);
    if (key === undefined) return { ok: false, sentence: NOT_SIGNED };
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

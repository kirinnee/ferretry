/**
 * FERRETRY'S OWN RULES THAT WERE REWORDED SINCE A RUNNING FERRET READ THEM (docs/launch-settings.md, "Instructions that changed since the
 * launch"). A harness reads its instructions once, at launch, and cannot read them again in the middle of a conversation. So the ferret is told ONCE for
 * each change: one fixed line stands under the next message it gets anyway (Conversation leaves it; no turn, nobody is woken), and
 * `fy instructions --text changed` prints the new words.
 *
 * Which sections a ferret HAS is its launch record, and only those are compared, so a ferret without Pack mode hears nothing of Pack mode. Which words it read
 * is a fingerprint per section, kept beside that record since its launch (`rules-read.json`); a launch from before fingerprints were kept is compared by size. They move
 * on only when the ferret has read the new words with the command, never when the line was left: a second change before that gives one line and one reading of both.
 */
import type { Instant } from '@ferretry/std';
import type { InstructionEntry } from '@ferretry/kernel/contract';
import type { FerretId, LaunchPart, LaunchRecord, RuleRead, RulesRead } from '../../../contract/index.ts';
import { LAUNCH_RECORD_NAME_MAX } from '../../../contract/index.ts';
import { instructionDigest } from '../session/peers/fleet.ts';

/** One of Ferretry's own sections as a launch would say it now. */
export interface RuleWords {
  readonly name: string;
  readonly text: string;
}

/** Sections by the name they have in the launch record. */
const readAs = ({ name, text }: RuleWords): RuleRead => ({
  name: name.slice(0, LAUNCH_RECORD_NAME_MAX),
  digest: instructionDigest(text),
});

/** What a launch writes down: a fingerprint of each of Ferretry's own rules it gave. A person's words, and what was added for one ferret, have none. */
export function rulesReadOf(input: {
  readonly at: Instant;
  readonly instructions: readonly InstructionEntry[];
  readonly parts: readonly LaunchPart[];
}): RulesRead {
  const rules = new Map<string, RuleRead>();
  const add = (words: RuleWords): void => {
    const read = readAs(words);
    if (!rules.has(read.name)) rules.set(read.name, read);
  };
  for (const { id, text } of input.instructions) add({ name: id, text });
  for (const part of input.parts)
    if (part.kind === 'instruction' && part.rule !== undefined) add({ name: part.id, text: part.rule });
  return { at: input.at, rules: [...rules.values()].slice(0, 200) };
}

/** The sections the ferret has whose words are others than it read, in the order a launch says them. */
function changedSince(
  launched: LaunchRecord,
  read: readonly RuleRead[],
  now: readonly RuleWords[],
): readonly RuleWords[] {
  const sizes = new Map(launched.entries.filter(({ kind }) => kind === 'instruction').map(e => [e.name, e.bytes]));
  const digests = new Map(read.map(rule => [rule.name, rule.digest]));
  return now.filter(words => {
    const { name, digest } = readAs(words);
    if (!sizes.has(name)) return false;
    const before = digests.get(name);
    return before === undefined ? sizes.get(name) !== Buffer.byteLength(words.text, 'utf8') : before !== digest;
  });
}

/** What the ferret has read, once it has read `later` too. */
const withLater = (rules: readonly RuleRead[], later: readonly RuleRead[]): readonly RuleRead[] => [
  ...new Map([...rules, ...later].map(rule => [rule.name, rule])).values(),
];

const same = (left: readonly RuleRead[], right: readonly RuleRead[]): boolean =>
  JSON.stringify(left.map(({ name, digest }) => [name, digest])) ===
  JSON.stringify(right.map(({ name, digest }) => [name, digest]));

const NOTHING_CHANGED = 'None of Ferretry’s rules changed since you read them. Go on with your work.';

/** A section as the ferret reads it named: `ferretry-pack` is Pack's own, `tasks-agenda` a plugin's. */
const titleOf = (name: string): string => name.replace(/^ferretry-/u, '').replaceAll('-', ' ');

/** What the command prints: the new words whole, and last that they are the ones that count. */
const changedText = (changed: readonly RuleWords[]): string =>
  [
    'Ferretry changed these of its own rules since you read them. Each stands in place of the same part of your instructions.',
    ...changed.map(
      ({ name, text }) => `New words of the section "${titleOf(name)}". They replace its old ones:\n\n${text.trim()}`,
    ),
    'These words count from now on. They replace the same parts of your instructions: what only the old ones name, you do not use any more. What the owner told you, and the work already done, stay as they are. What was added for you alone (a Routing line) stays, and a part that is switched off for you stays off. Go on with the message you were given.',
  ].join('\n\n---\n\n');

interface ChangedRulesPorts {
  /** What the ferret's launch loaded: which sections it has. */
  readonly launched: (ferret: FerretId) => Promise<LaunchRecord | undefined>;
  readonly read: (ferret: FerretId) => Promise<RulesRead | undefined>;
  /** Writes what the ferret read, in the file's own lane and only while it still is what `read` answered: a launch in between has the last word. */
  readonly write: (ferret: FerretId, before: RulesRead | undefined, next: RulesRead) => Promise<void>;
  /** What a launch of this ferret would say of Ferretry's own rules now. */
  readonly words: (ferret: FerretId) => Promise<readonly RuleWords[]>;
}

export class ChangedRules {
  constructor(private readonly ports: ChangedRulesPorts) {}

  /** The launch, the file as it stands, and what of it belongs to that launch. */
  async #known(
    ferret: FerretId,
  ): Promise<{ launched: LaunchRecord; file: RulesRead | undefined; own: RulesRead } | undefined> {
    const launched = await this.ports.launched(ferret);
    if (launched === undefined) return undefined;
    const file = await this.ports.read(ferret);
    return { launched, file, own: file?.at === launched.at ? file : { at: launched.at, rules: [] } };
  }

  /**
   * Leaves the one line for a ferret whose rules are others now; nothing when it was left for the same words already. `leave` gets an id that is the
   * same for the same change, and answers whether the line is kept: only then is it written down, so one that could not be left is left at the next start.
   */
  async tell(ferret: FerretId, leave: (id: string) => Promise<boolean>): Promise<void> {
    const known = await this.#known(ferret);
    if (known === undefined) return;
    const { launched, file, own } = known;
    const rules = own.told?.read === true ? withLater(own.rules, own.told.rules) : own.rules;
    const changed = changedSince(launched, rules, await this.ports.words(ferret)).map(readAs);
    if (changed.length === 0 || (own.told?.read === false && same(own.told.rules, changed))) return;
    // The line before this one is part of the id: words that go and come back are a new change.
    const note = instructionDigest(JSON.stringify([own.at, own.told?.note ?? '', changed]));
    if (!(await leave(note))) return;
    await this.ports.write(ferret, file, {
      at: own.at,
      rules: [...rules],
      told: { note, rules: changed, read: false },
    });
  }

  /**
   * The words that changed for this ferret, and that it has read them. Asked again it prints the same ones, until the next change. They are printed also when that
   * cannot be written down: then the same words are told once more, which is less bad than an error in their place.
   */
  async read(ferret: FerretId): Promise<string> {
    const known = await this.#known(ferret);
    if (known === undefined)
      return 'It is not known what this ferret was told when it started, so nothing can be compared. A restart (Restart CLI) gives it the rules as they are now.';
    const { launched, file, own } = known;
    const changed = changedSince(launched, own.rules, await this.ports.words(ferret));
    if (changed.length === 0) return NOTHING_CHANGED;
    const rules = changed.map(readAs);
    if (own.told?.read !== true || !same(own.told.rules, rules))
      await this.ports
        .write(ferret, file, { ...own, told: { note: own.told?.note ?? '', rules, read: true } })
        .catch(() => undefined);
    return changedText(changed);
  }
}

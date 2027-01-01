/**
 * FERRETRY'S OWN RULES THAT WERE REWORDED SINCE A RUNNING FERRET READ THEM (docs/launch-settings.md, "Instructions that changed since the
 * launch"). A harness reads its instructions once, at launch, and cannot read them again in the middle of a conversation. So the ferret is told ONCE for
 * each change: one fixed line stands under the next message it gets anyway (Conversation leaves it; no turn, nobody is woken), and
 * `fy instructions --text changed` prints the new words.
 *
 * What a ferret was told is its launch record: a fingerprint per section, or its size alone when the launch was before fingerprints were kept. Only a
 * section the ferret HAS is compared, so a ferret without Pack mode hears nothing of Pack mode. The record moves on only when the ferret has read the new words
 * with the command, never when the line was left: a second change before that gives one line and one reading of both.
 */
import type { FerretId, LaunchRecord, LaunchRecordEntry } from '../../../contract/index.ts';
import { instructionDigest } from '../session/peers/fleet.ts';
import { LAUNCH_RECORD_NAME_MAX } from '../../../contract/index.ts';

/** One of Ferretry's own sections as a launch would say it now. */
export interface RuleWords {
  readonly name: string;
  readonly text: string;
}

type ToldSection = NonNullable<LaunchRecord['told']>['sections'][number];

const utf8 = (text: string): number => Buffer.byteLength(text, 'utf8');
const toldAs = ({ name, text }: RuleWords): ToldSection => ({
  name: name.slice(0, LAUNCH_RECORD_NAME_MAX),
  bytes: utf8(text),
  digest: instructionDigest(text),
});

/** The sections the ferret has whose words are others now, in the order a launch says them. */
function changedSince(entries: readonly LaunchRecordEntry[], now: readonly RuleWords[]): readonly RuleWords[] {
  const had = new Map(entries.filter(entry => entry.kind === 'instruction').map(entry => [entry.name, entry]));
  return now.filter(words => {
    const section = toldAs(words);
    const entry = had.get(section.name);
    if (entry === undefined) return false;
    return entry.digest === undefined ? entry.bytes !== section.bytes : entry.digest !== section.digest;
  });
}

/** The record's sections once the ferret has read `sections`. */
const withRead = (
  entries: readonly LaunchRecordEntry[],
  sections: readonly ToldSection[],
): readonly LaunchRecordEntry[] =>
  entries.map(entry => {
    const read = entry.kind === 'instruction' ? sections.find(section => section.name === entry.name) : undefined;
    return read === undefined ? entry : { ...entry, bytes: read.bytes, digest: read.digest };
  });

const same = (left: readonly ToldSection[], right: readonly ToldSection[]): boolean =>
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
  readonly record: (ferret: FerretId) => Promise<LaunchRecord | undefined>;
  /** Rewrites the record in its own lane; `change` answers what it was handed to leave it alone. */
  readonly update: (
    ferret: FerretId,
    change: (current: LaunchRecord | undefined) => LaunchRecord | undefined,
  ) => Promise<void>;
  /** What a launch of this ferret would say of Ferretry's own rules now. */
  readonly words: (ferret: FerretId) => Promise<readonly RuleWords[]>;
}

export class ChangedRules {
  constructor(private readonly ports: ChangedRulesPorts) {}

  /**
   * Leaves the one line for a ferret whose rules are others now; nothing when it was left for the same words already. `leave` gets an id that is the
   * same for the same change, and answers whether the line is kept: only then is it written down, so one that could not be left is left at the next start.
   */
  async tell(ferret: FerretId, leave: (id: string) => Promise<boolean>): Promise<void> {
    const record = await this.ports.record(ferret);
    if (record === undefined) return;
    const { told } = record;
    const entries = told?.read === true ? withRead(record.entries, told.sections) : record.entries;
    const sections = changedSince(entries, await this.ports.words(ferret)).map(toldAs);
    if (sections.length === 0 || (told?.read === false && same(told.sections, sections))) return;
    // The line before this one is part of the id: words that go and come back are a new change.
    const note = instructionDigest(JSON.stringify([record.at, told?.note ?? '', sections]));
    if (!(await leave(note))) return;
    await this.ports.update(ferret, current =>
      current?.at === record.at
        ? { ...current, entries: [...entries], told: { note, sections, read: false } }
        : current,
    );
  }

  /** The words that changed for this ferret, and that it has read them. Asked again it prints the same ones, until the next change. */
  async read(ferret: FerretId): Promise<string> {
    const record = await this.ports.record(ferret);
    if (record === undefined)
      return 'It is not known what this ferret was told when it started, so nothing can be compared. A restart (Restart CLI) gives it the rules as they are now.';
    const changed = changedSince(record.entries, await this.ports.words(ferret));
    if (changed.length === 0) return NOTHING_CHANGED;
    const sections = changed.map(toldAs);
    await this.ports.update(ferret, current =>
      current?.at === record.at && !(current.told?.read === true && same(current.told.sections, sections))
        ? { ...current, told: { note: current.told?.note ?? '', sections, read: true } }
        : current,
    );
    return changedText(changed);
  }
}

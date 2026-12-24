/**
 * SETTINGS A PERSON CAN ASK A FERRET FOR IN PLAIN WORDS ("my voice is too fast"), declared ONCE, as data.
 *
 * A plugin lists them in its manifest (`ui.settables`), and both readers read that one list:
 *
 *   - `fy setting` in a terminal, from the generated facts (`packages/cli/src/lib/facts.ts`): it can say which settings
 *     exist and which values they take without asking a daemon, because a device's settings live in the app.
 *   - the app, from the compiled manifest: it draws the card a ferret's `fy setting set …` asks for, and checks every
 *     name and value AGAIN here. What a ferret wrote is a request, never an instruction and never the app's own words.
 *
 * How a device's setting is read and written is not here: the plugin's app half binds each name to its own store
 * (`shell.settings`, `provideToShell` of `@ferretry/app`), so the store keeps its one owner. A computer's setting is one
 * key of a configuration file ({@link SettingFile}); the daemon checks every write and holds what loosens.
 *
 * NOT PART OF ANY CONTRACT: no zod schema, no route, nothing a daemon answers, so nothing here may be exported from a
 * `contract/`: a schema there would change the contract hash of every package that reads it (`scripts/gen/lib/hashes.ts`).
 */

/** What a setting may be set to. Every value travels as one plain word or line; `parseSettable` reads it. */
export type SettableValue =
  /** A number in a range, moved by `step`. `less` and `more` are the words a person uses for one step (`slower`). */
  | {
      readonly kind: 'number';
      readonly min: number;
      readonly max: number;
      readonly step: number;
      readonly less?: string;
      readonly more?: string;
      /** What stands after the number on screen (`x`). */
      readonly unit?: string;
    }
  /** `on` or `off`. */
  | { readonly kind: 'switch' }
  /** One of a short list. A list in order (`small` to `large`) may name its steps too: `smaller`, `bigger`. */
  | {
      readonly kind: 'choice';
      readonly options: readonly SettableOption[];
      readonly less?: string;
      readonly more?: string;
    }
  /** A name only the device can check (a voice installed there): `fy` checks its length alone. */
  | { readonly kind: 'named'; readonly maxLength: number }
  /** A paragraph in the owner's words (which model helpers use). It may have several lines. */
  | { readonly kind: 'text'; readonly maxLength: number };

export interface SettableOption {
  readonly id: string;
  readonly label: string;
}

/** The one key of a configuration file a computer's setting is. */
export interface SettingFile {
  /** Under `config/`: `packs.yaml`. Only a file an agent may name (`host/config/agent-reach.ts`). */
  readonly file: string;
  readonly key: readonly string[];
  /** The value a file without the key means, as a word of this setting; left out when that is no fixed value. */
  readonly unset?: string;
  /** Keys that say something about the old value alone, and go with it. */
  readonly clears?: readonly (readonly string[])[];
}

/**
 * One setting. `where: 'device'`: kept in the app on each device, so a ferret can neither read nor write it; `fy setting
 * set` changes nothing, and the person's press on the card does, on the device that pressed and on no other.
 * `where: 'computer'`: a key of a configuration file, which `fy setting set` writes through the agent's own door.
 */
export interface SettableDecl<Name extends string = string> {
  /** `<area>.<setting>` (`voice.speed`), unique over every plugin. */
  readonly name: Name;
  readonly where: 'device' | 'computer';
  /** Where a computer's setting is; a device's has none. */
  readonly stored?: SettingFile;
  /** What a person reads: `Reading speed`. */
  readonly title: string;
  /** Words a person says for it, for `fy setting find`. */
  readonly says: readonly string[];
  readonly value: SettableValue;
  /** What the setting does NOT reach, in one or two plain sentences: `fy` tells the ferret and the card tells the person. */
  readonly note?: string;
  /** The Settings page that holds it, for "Open in Settings". */
  readonly page?: { readonly tab: string; readonly setting?: string };
}

/** The declaration's builder: `settable('voice.speed', { … })`. */
export function settable<const Name extends string>(
  name: Name,
  options: Omit<SettableDecl, 'name'>,
): SettableDecl<Name> {
  return Object.freeze({ ...options, name });
}

const NAME = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/u;
/** One word as it is typed in a shell and read back from the command: no space, no quote, no `=`. */
const WORD = /^[a-z0-9][a-z0-9-]*$/u;

const stepProblem = (value: { readonly less?: string; readonly more?: string }): string | undefined => {
  const words = [value.less, value.more].filter(word => word !== undefined);
  return words.some(word => !WORD.test(word)) || (words.length === 2 && words[0] === words[1])
    ? 'its words for less and more must be two different words'
    : undefined;
};

const valueProblem = (value: SettableValue): string | undefined => {
  if (value.kind === 'number') {
    if (!(value.step > 0) || !(value.min < value.max)) return 'its range is empty';
    return stepProblem(value);
  }
  if (value.kind === 'choice') {
    const ids = value.options.map(option => option.id);
    if (ids.length < 2 || new Set(ids).size !== ids.length || ids.some(id => !WORD.test(id)))
      return 'its options must be two or more different words';
    return stepProblem(value);
  }
  if ((value.kind === 'named' || value.kind === 'text') && !(value.maxLength > 0))
    return 'its longest value has no length';
  return undefined;
};

/** What is wrong with a plugin's declared settings, as sentences (`definePlugin` refuses the manifest). */
export function settableProblems(manifest: {
  readonly id: string;
  readonly ui?: { readonly settables?: readonly SettableDecl[] };
}): readonly string[] {
  const seen = new Set<string>();
  return (manifest.ui?.settables ?? []).flatMap(decl => {
    const say = (what: string): string => `plugin ${manifest.id}: setting "${decl.name}": ${what}`;
    const found: string[] = [];
    if (!NAME.test(decl.name)) found.push(say('a name is <area>.<setting>'));
    if (seen.has(decl.name)) found.push(say('declared twice'));
    seen.add(decl.name);
    if ((decl.where === 'computer') !== (decl.stored !== undefined))
      found.push(say('a setting of the computer names its file and key, and one of a device names none'));
    if (decl.stored?.key.length === 0) found.push(say('its key is empty'));
    const problem = valueProblem(decl.value);
    if (problem !== undefined) found.push(say(problem));
    return found;
  });
}

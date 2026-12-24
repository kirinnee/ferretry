/**
 * WHAT `fy setting set …` ASKS FOR, read from its words and a list of declared settings (`settables.ts`). One reader for
 * both sides: `fy` answers a mistake with the sentence made here, and the app reads the same words again off the command
 * a ferret ran, so a card can never show what `fy` would have refused. Pure.
 *
 * The grammar, one line each:
 *
 *   voice.speed 1.2                      one setting and its value
 *   voice.speed slower                   one step, in the setting's own word (a device's value is unknown to a ferret)
 *   voice.speed --by -0.3                its own amount
 *   look.mode=dark look.text-size=large  several at once (a signed number, `voice.speed=-0.3`, is an amount)
 */
import type { SettableDecl, SettableValue } from './settables.ts';

/** How much of a refused value is said back: a refused text of a thousand characters would bury the reason. */
const SAID_BACK = 60;

/** The value to set, or how far to move from the one in force (an amount of a number, places in a list of choices). */
export type SettingChange =
  | { readonly kind: 'value'; readonly value: string }
  | { readonly kind: 'step'; readonly by: number };

export interface SettingRequest {
  readonly decl: SettableDecl;
  readonly change: SettingChange;
}

export type SettingRequests =
  | { readonly ok: true; readonly requests: readonly SettingRequest[] }
  | { readonly ok: false; readonly problem: string };

type NumberValue = Extract<SettableValue, { kind: 'number' }>;
type ChoiceValue = Extract<SettableValue, { kind: 'choice' }>;

const NUMBER = /^([+-]?)(\d+(?:\.\d+)?)$/u;
const PAIR = /^([a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)=(.*)$/su;

/** A value as it is stored and compared: with as many decimals as one step has (`1` at a step of 0.1 is `1.0`). */
const numberText = (value: NumberValue, amount: number): string =>
  amount.toFixed((String(value.step).split('.')[1] ?? '').length);

/** What a setting takes, for a sentence: `0.8 to 2.0, slower, faster`. */
export function allowedValues(decl: SettableDecl): string {
  const { value } = decl;
  if (value.kind === 'switch') return 'on, off';
  if (value.kind === 'named') return `a name of at most ${String(value.maxLength)} characters`;
  if (value.kind === 'text') return `the whole text, at most ${String(value.maxLength)} characters`;
  const values =
    value.kind === 'choice'
      ? value.options.map(option => option.id)
      : [`${numberText(value, value.min)} to ${numberText(value, value.max)}`];
  return [...values, value.less, value.more].filter(word => word !== undefined).join(', ');
}

/** A value as a person reads it: `1.0x`, `On`, `Dark`. A name is itself; a value of no known option is shown as written. */
export function valueLabel(decl: SettableDecl, text: string): string {
  const { value } = decl;
  if (value.kind === 'number') return `${text}${value.unit ?? ''}`;
  if (value.kind === 'switch') return text === 'on' ? 'On' : 'Off';
  if (value.kind === 'choice') return value.options.find(option => option.id === text)?.label ?? text;
  return text;
}

const readNumber = (value: NumberValue, word: string): SettingChange | undefined => {
  if (word === value.less) return { kind: 'step', by: -value.step };
  if (word === value.more) return { kind: 'step', by: value.step };
  const read = NUMBER.exec(
    value.unit !== undefined && word.endsWith(value.unit) ? word.slice(0, -value.unit.length) : word,
  );
  if (read === null) return undefined;
  const amount = Number(read[2]);
  if (read[1] !== '') return amount === 0 ? undefined : { kind: 'step', by: read[1] === '-' ? -amount : amount };
  return amount < value.min || amount > value.max ? undefined : { kind: 'value', value: numberText(value, amount) };
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: a name with a control character is what is refused here
const CONTROL = /[\u0000-\u001f\u007f]/u;
/** A text may have lines and tabs, and no other control character. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the same, for a text of several lines
const CONTROL_BUT_LINES = /[\u0000-\u0008\u000b-\u001f\u007f]/u;

/** One word or line as a change of `decl`, or `undefined` when the setting does not take it. */
const readChange = (decl: SettableDecl, word: string): SettingChange | undefined => {
  const { value } = decl;
  if (value.kind === 'number') return readNumber(value, word);
  const lower = word.toLowerCase();
  if (value.kind === 'switch') return lower === 'on' || lower === 'off' ? { kind: 'value', value: lower } : undefined;
  if (value.kind === 'choice') {
    if (lower === value.less) return { kind: 'step', by: -1 };
    if (lower === value.more) return { kind: 'step', by: 1 };
    const option = value.options.find(each => each.id === lower || each.label.toLowerCase() === lower);
    return option === undefined ? undefined : { kind: 'value', value: option.id };
  }
  const text = word.trim();
  const refused = value.kind === 'text' ? CONTROL_BUT_LINES : CONTROL;
  return text === '' || text.length > value.maxLength || refused.test(text)
    ? undefined
    : { kind: 'value', value: text };
};

/** Where a step from `current` ends: inside the range or the list. `current` is what the device holds. */
export function steppedValue(value: NumberValue | ChoiceValue, current: string, by: number): string {
  if (value.kind === 'choice') {
    const at = value.options.findIndex(option => option.id === current) + by;
    return value.options[Math.min(value.options.length - 1, Math.max(0, at))]?.id ?? current;
  }
  const from = Number(current);
  const moved = (Number.isFinite(from) ? from : value.min) + by;
  return numberText(value, Math.min(value.max, Math.max(value.min, moved)));
}

/** The settings whose name starts like what was typed, for "did you mean". */
const near = (settables: readonly SettableDecl[], name: string): string => {
  const area = name.split('.')[0] ?? '';
  const close = settables.filter(decl => decl.name.startsWith(`${area}.`));
  return (close.length === 0 ? settables : close).map(decl => decl.name).join(', ');
};

/** The words split into name and value pairs, in either of the two spellings; a name with no value has none. */
const pairsOf = (words: readonly string[]): readonly (readonly [string, string | undefined])[] => {
  const pairs: (readonly [string, string | undefined])[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] as string;
    const pair = PAIR.exec(word);
    if (pair !== null) pairs.push([pair[1] as string, pair[2]]);
    else {
      pairs.push([word, words[index + 1]]);
      index += 1;
    }
  }
  return pairs;
};

/** `--by N` or `--by=N` taken out of the words, wherever they stand. */
const optionsOf = (words: readonly string[]): { readonly rest: readonly string[]; readonly by?: string } => {
  const rest: string[] = [];
  let by: string | undefined;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] as string;
    if (word === '--by') {
      by = words[index + 1] ?? '';
      index += 1;
    } else if (word.startsWith('--by=')) by = word.slice('--by='.length);
    else rest.push(word);
  }
  return by === undefined ? { rest } : { rest, by };
};

const byAmount = (settables: readonly SettableDecl[], rest: readonly string[], by: string): SettingRequests => {
  const name = rest[0] ?? '';
  const decl = settables.find(each => each.name === name);
  if (rest.length !== 1 || decl === undefined)
    return { ok: false, problem: '--by goes with one setting: voice.speed --by -0.3' };
  const amount = Number(by);
  if (decl.value.kind !== 'number' || by.trim() === '' || !Number.isFinite(amount) || amount === 0)
    return { ok: false, problem: `${name} cannot move by "${by}"; it takes ${allowedValues(decl)}` };
  return { ok: true, requests: [{ decl, change: { kind: 'step', by: amount } }] };
};

/**
 * What the words after `setting set` ask for, or the one sentence that says why not. All or nothing: a request with one
 * wrong value changes nothing. A setting named twice keeps its last value.
 */
export function readSettingRequests(words: readonly string[], settables: readonly SettableDecl[]): SettingRequests {
  const { rest, by } = optionsOf(words);
  if (rest.length === 0) return { ok: false, problem: 'name a setting and its value: voice.speed slower' };
  if (by !== undefined) return byAmount(settables, rest, by);
  const requests = new Map<string, SettingRequest>();
  for (const [name, word] of pairsOf(rest)) {
    const decl = settables.find(each => each.name === name);
    if (decl === undefined)
      return { ok: false, problem: `there is no setting "${name}"; the nearest are ${near(settables, name)}` };
    const change = word === undefined ? undefined : readChange(decl, word);
    if (change === undefined)
      return {
        ok: false,
        problem:
          word === undefined
            ? `${name} needs a value: ${allowedValues(decl)}`
            : `${name} does not take "${word.length > SAID_BACK ? `${word.slice(0, SAID_BACK)}…` : word}"; it takes ${allowedValues(decl)}`,
      };
    requests.delete(name);
    requests.set(name, { decl, change });
  }
  return { ok: true, requests: [...requests.values()] };
}

/** The change in a person's words: `Reading speed: slower`, `Mode: Dark`. */
export function changeLabel({ decl, change }: SettingRequest): string {
  if (change.kind === 'value') return `${decl.title}: ${valueLabel(decl, change.value)}`;
  const value = decl.value as NumberValue | ChoiceValue;
  const word = change.by < 0 ? value.less : value.more;
  if (value.kind === 'choice') return `${decl.title}: ${word ?? ''}`;
  const amount = `${change.by < 0 ? '−' : '+'}${numberText(value, Math.abs(change.by))}`;
  return `${decl.title}: ${word === undefined ? amount : `${word} (${amount})`}`;
}

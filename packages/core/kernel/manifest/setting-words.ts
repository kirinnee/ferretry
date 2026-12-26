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

const TIMES = /^(\d{1,2}):(\d{2})\s*(?:-|–|to)\s*(\d{1,2}):(\d{2})$/iu;

const minuteOf = (hours: string, minutes: string): number | undefined => {
  const at = Number(hours) * 60 + Number(minutes);
  return Number(hours) > 23 || Number(minutes) > 59 ? undefined : at;
};

const clock = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/**
 * A window of the day as the one text it is kept and compared as: `22:00-07:00` (24 hours, two digits each), or `off`.
 * `undefined` for anything else, and for two equal times, which no one means as "a window".
 */
export function readTimes(word: string): string | undefined {
  const text = word.trim().toLowerCase();
  if (text === 'off') return 'off';
  const read = TIMES.exec(text);
  const start = read === null ? undefined : minuteOf(read[1] as string, read[2] as string);
  const end = read === null ? undefined : minuteOf(read[3] as string, read[4] as string);
  return start === undefined || end === undefined || start === end ? undefined : `${clock(start)}-${clock(end)}`;
}

/** The two ends of a window text made by {@link readTimes}, in minutes after midnight; `undefined` for `off` or any other text. */
export function minutesOfTimes(text: string): { readonly start: number; readonly end: number } | undefined {
  const read = TIMES.exec(text);
  const start = read === null ? undefined : minuteOf(read[1] as string, read[2] as string);
  const end = read === null ? undefined : minuteOf(read[3] as string, read[4] as string);
  return start === undefined || end === undefined ? undefined : { start, end };
}

/** Minutes after midnight as the text a window is made of (`07:00`). */
export const clockOfMinute = (minute: number): string => clock(((Math.trunc(minute) % 1_440) + 1_440) % 1_440);

/** What a setting takes, for a sentence: `0.8 to 2.0, slower, faster`. */
export function allowedValues(decl: SettableDecl): string {
  const { value } = decl;
  if (value.kind === 'switch') return 'on, off';
  if (value.kind === 'times')
    return 'a window of the day on the device’s own clock, 24-hour, such as 22:00-07:00 (it may pass midnight), or off';
  if (value.kind === 'named') return `a name of at most ${String(value.maxLength)} characters`;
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
  if (value.kind === 'times') {
    const window = minutesOfTimes(text);
    return window === undefined ? 'Off' : `${clock(window.start)} to ${clock(window.end)}`;
  }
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
  if (value.kind === 'times') {
    const times = readTimes(word);
    return times === undefined ? undefined : { kind: 'value', value: times };
  }
  const name = word.trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a name with a control character is what is refused here
  return name === '' || name.length > value.maxLength || /[\u0000-\u001f\u007f]/u.test(name)
    ? undefined
    : { kind: 'value', value: name };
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
            : `${name} does not take "${word}"; it takes ${allowedValues(decl)}`,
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

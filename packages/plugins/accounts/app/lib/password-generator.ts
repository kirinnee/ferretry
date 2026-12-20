/**
 * THE WORDS OF THE PASSWORD GENERATOR AND THE HISTORY SECTION (W4-1a). Pure: the daemon makes the password, so nothing
 * here can know one; the owner is told a length and a count.
 */
import {
  GENERATOR_DEFAULTS,
  GENERATOR_LIMITS,
  type AccountHistoryView,
  type GeneratedPassword,
  type GeneratePasswordRequest,
  type PasswordHistorySummary,
  type PASSWORD_STYLES,
} from '../../contract/routes/index.ts';

export type GeneratorStyle = (typeof PASSWORD_STYLES)[number];

export const STYLE_OPTIONS: readonly { readonly value: GeneratorStyle; readonly label: string }[] = [
  { value: 'random', label: 'Random characters' },
  { value: 'words', label: 'Words' },
  { value: 'pin', label: 'PIN' },
];

export const SEPARATOR_OPTIONS = [
  { value: '-', label: 'Hyphen -' },
  { value: '.', label: 'Dot .' },
  { value: '_', label: 'Underscore _' },
  { value: ' ', label: 'Space' },
  { value: '', label: 'None' },
] as const;

export const REPLACE_WORDS = 'Replace the current password? The old one stays in history.';

/** What a style's length counts. */
export const LENGTH_UNIT: Readonly<Record<GeneratorStyle, string>> = {
  random: 'characters',
  words: 'words',
  pin: 'digits',
};

export const lengthDefault = (style: GeneratorStyle): number => GENERATOR_DEFAULTS[style];
export const lengthRange = (style: GeneratorStyle): { readonly min: number; readonly max: number } =>
  GENERATOR_LIMITS[style];

/** The request the sheet sends: only what the owner changed from the style's defaults. */
export function generatorBody(style: GeneratorStyle, length: number, separator: string): GeneratePasswordRequest {
  const range = lengthRange(style);
  const bounded = Math.min(range.max, Math.max(range.min, Math.trunc(length)));
  return {
    style,
    ...(bounded === lengthDefault(style) ? {} : { length: bounded }),
    ...(style === 'words' && separator !== '-' ? { separator: separator as '.' | '_' | ' ' | '' } : {}),
  };
}

/** "New password made and saved (24 characters)": the length is all the owner is told. */
export function madeWords(made: GeneratedPassword): string {
  const unit = made.length === 1 ? LENGTH_UNIT[made.style].replace(/s$/u, '') : LENGTH_UNIT[made.style];
  return `New password made and saved (${String(made.length)} ${unit}).`;
}

export const RULES_NOTE = 'The site’s own rules for this field shaped it.';
export const OLD_KEPT_NOTE = 'The old one is kept in history.';

/** "10 kept, last changed …", or the plain fact that nothing was replaced yet. */
export function historyWords(history: PasswordHistorySummary | undefined, when: (instant: string) => string): string {
  if (history === undefined) return 'No old passwords kept yet.';
  return `${String(history.kept)} kept${history.lastChangedAt === undefined ? '' : `, last changed ${when(history.lastChangedAt)}`}`;
}

/** One use as a sentence: who, where, when. `you` is the owner; anything else is a ferret session. */
export function usedWords(use: AccountHistoryView['uses'][number], when: (instant: string) => string): string {
  return `${use.by === 'you' ? 'You' : `Ferret ${use.by}`} at ${use.where}, ${when(use.at)}`;
}

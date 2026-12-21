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
  type SignInSummary,
  RECIPE_LIMIT_CLASSES,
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
export function generatorBody(
  style: GeneratorStyle,
  length: number,
  separator: string,
  site: { readonly maxlength?: string; readonly rules?: string } = {},
): GeneratePasswordRequest {
  const range = lengthRange(style);
  const bounded = Math.min(range.max, Math.max(range.min, Math.trunc(length)));
  const maxlength = siteMaxlength(site.maxlength);
  const rules = site.rules?.trim() ?? '';
  return {
    style,
    ...(bounded === lengthDefault(style) ? {} : { length: bounded }),
    ...(style === 'words' && separator !== '-' ? { separator: separator as '.' | '_' | ' ' | '' } : {}),
    ...(maxlength === undefined ? {} : { maxlength }),
    ...(rules === '' ? {} : { rules: rules.slice(0, SITE_RULES_MAX) }),
  };
}

export const RULES_UNREADABLE = 'The site’s password rules could not be read in full, so no password was replaced.';

/**
 * What this account's recipes saw the password box allow, as the sheet's two site fields: the tightest maximum, the
 * largest minimum, and only the character classes every step allowed. The owner types nothing for it.
 */
export function observedSiteRules(signIns: readonly SignInSummary[]): {
  readonly maxlength: string;
  readonly rules: string;
  readonly refusal?: string;
} {
  const limits = signIns.flatMap(signIn =>
    (signIn.recipeSteps ?? []).flatMap(step =>
      (step.kind === 'password' || step.kind === 'login') && step.limits !== undefined ? [step.limits] : [],
    ),
  );
  if (limits.some(each => each.unreadable === true)) return { maxlength: '', rules: '', refusal: RULES_UNREADABLE };
  const maxes = limits.flatMap(each => each.maxLength ?? []);
  const mins = limits.flatMap(each => each.minLength ?? []);
  const withClasses = limits.filter(each => each.classes !== undefined);
  const classes =
    withClasses.length === 0
      ? []
      : RECIPE_LIMIT_CLASSES.filter(name => withClasses.every(each => each.classes?.includes(name)));
  const parts = [
    mins.length === 0 ? '' : `minlength: ${String(Math.max(...mins))}`,
    classes.length === 0 ? '' : `allowed: ${classes.join(', ')}`,
  ].filter(part => part !== '');
  return {
    maxlength: maxes.length === 0 ? '' : String(Math.min(...maxes)),
    rules: parts.join('; '),
    ...(withClasses.length > 0 && classes.length === 0
      ? { refusal: 'The sites allow no password character classes in common, so no password was replaced.' }
      : {}),
  };
}

/** What the site's own field says (its `maxlength` and `passwordrules`), as the owner can type or paste it from the page. */
const SITE_RULES_MAX = 500;
const siteMaxlength = (text: string | undefined): number | undefined => {
  const trimmed = text?.trim() ?? '';
  return /^\d{1,4}$/u.test(trimmed) ? Math.min(1024, Math.max(4, Number(trimmed))) : undefined;
};

/** "New password made and saved (24 characters)": the length is all the owner is told. */
export function madeWords(made: GeneratedPassword): string {
  // The daemon answers the length in characters (a passphrase's too), so the unit is characters, or digits for a PIN.
  const unit =
    made.style === 'pin' ? (made.length === 1 ? 'digit' : 'digits') : made.length === 1 ? 'character' : 'characters';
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

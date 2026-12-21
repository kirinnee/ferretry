/**
 * WHICH SIGN-IN A CARD OFFERS FIRST, AND WHAT A FERRET IS TOLD OF A SITE (`account.hint`): pure functions over the
 * records, split out of `accounts.ts` so that file holds the records and the owner's wire. Never a value.
 */
import { z } from 'zod';
import { type AccountId, namesSignIn, type SignInId, SignInIdSchema } from './account-ids.ts';
import {
  type AccountDefaultsFile,
  type AccountList,
  AccountRefSchema,
  type AccountSummary,
  hasDotSegment,
  MAX_FACTORS_PER_ACCOUNT,
  MAX_SIGN_INS,
  type Place,
  type PlaceKey,
  PlaceSchema,
  placeHosts,
  placeWords,
  signInMatches,
  SignInViaSchema,
  type SignInSummary,
  TwoFactorKeyHintSchema,
  twoFactorKeyHintOf,
} from './accounts.ts';
import { type IdentityAnswer, IdentityAnswerSchema } from './identity-links.ts';
import {
  LOGIN_HINT_PASSKEYS_OFF,
  LOGIN_USERNAME_MAX_LENGTH,
  LoginMatchSchema,
  LoginMethodSchema,
  loginMethodSentence,
  oneLine,
  SIGN_IN_PROJECT_MAX_LENGTH,
  type SignInChoiceReason,
} from './login-entries.ts';
import {
  ferretObserved,
  LOGIN_OBSERVED_MAX,
  LoginObservedHintSchema,
  LoginRecipeAuthorSchema,
  LoginRecipeSchema,
  observedWords,
  RECIPE_FENCE_CLOSE,
  RECIPE_FENCE_OPEN,
  recipeReferences,
} from './login-recipes.ts';

/** What {@link chosenSignIn} needs of a sign-in. */
export interface SignInCandidate {
  readonly id: SignInId;
  /** The account's HANDLE (what a defaults line and a hint name). */
  readonly account: AccountId;
  readonly place: Place;
}

/** Who is asking, and what the owner set: the inputs {@link chosenSignIn} orders by. */
export interface SignInChoiceContext {
  /** The ferret's `secretHint`: an account handle or a `si_…`. */
  readonly hint?: string | undefined;
  /** The calling session's board project. `nameIsUnique`: no other registered project has this name. */
  readonly project?: { readonly id: string; readonly name: string; readonly nameIsUnique: boolean } | undefined;
  /** The working directory of a session on the Unfiled board (absolute, real). Ignored when `project` is given. */
  readonly folder?: string | undefined;
  /** The home directory a `~/…` folder line expands against. */
  readonly home?: string | undefined;
  readonly defaults?: AccountDefaultsFile | undefined;
}

/** The sign-in a card offers first and why. `project` is the project a "Default for ferretry" names. */
export interface SignInChoice {
  readonly signIn: SignInId;
  readonly why: SignInChoiceReason;
  readonly project?: string;
}

/** The sign-ins the daemon matched to the target key: EXACT, as {@link signInMatches}. */
export function matchedSignIns<T extends SignInCandidate>(
  key: string | undefined,
  candidates: readonly T[],
): readonly T[] {
  return candidates.filter(candidate => signInMatches(candidate.place, key));
}

const lineOf = (map: Readonly<Record<string, string>> | undefined, key: string): string | undefined =>
  map !== undefined && Object.hasOwn(map, key) ? map[key] : undefined;

/** The one candidate of several, or `undefined` when there is none or more than one: never "the first". */
const onlyOne = <T>(found: readonly T[]): T | undefined => (found.length === 1 ? found[0] : undefined);

/**
 * The matched sign-in a defaults map names: the target key's line first, then a line for a site's `match` host. Each
 * chooses only when EXACTLY ONE matched sign-in qualifies (two lines naming two matched accounts choose neither), so
 * the answer never depends on the order the caller listed the sign-ins in.
 */
function pickedBy(
  map: Readonly<Record<string, string>> | undefined,
  key: string,
  matched: readonly SignInCandidate[],
): SignInCandidate | undefined {
  if (map === undefined) return undefined;
  const account = lineOf(map, key);
  const direct =
    account === undefined ? undefined : onlyOne(matched.filter(candidate => candidate.account === account));
  if (direct !== undefined) return direct;
  return onlyOne(
    matched.filter(
      candidate =>
        candidate.place.kind === 'site' && candidate.place.match.some(host => lineOf(map, host) === candidate.account),
    ),
  );
}

/** A folder line as a path to compare: `~` expanded, no trailing slash (but the root). `undefined`: it cannot be. */
function folderPath(line: string, home: string | undefined): string | undefined {
  const expanded =
    line === '~' || line.startsWith('~/') ? (home === undefined ? undefined : home + line.slice(1)) : line;
  if (expanded === undefined || !expanded.startsWith('/') || hasDotSegment(expanded)) return undefined;
  return expanded.replaceAll(/\/{2,}/gu, '/').replace(/(?<=.)\/$/u, '');
}

/** The folders map of the longest folder line `folder` is inside, on a path-segment boundary. */
function folderMap(context: SignInChoiceContext): Readonly<Record<string, string>> | undefined {
  const folder = context.folder === undefined ? undefined : folderPath(context.folder, undefined);
  if (folder === undefined || context.defaults?.folders === undefined) return undefined;
  let best: { readonly length: number; readonly map: Readonly<Record<string, string>> } | undefined;
  for (const [line, map] of Object.entries(context.defaults.folders)) {
    const path = folderPath(line, context.home);
    if (path === undefined) continue;
    const inside = path === '/' || folder === path || folder.startsWith(`${path}/`);
    if (inside && (best === undefined || path.length > best.length)) best = { length: path.length, map };
  }
  return best?.map;
}

/**
 * WHICH SIGN-IN A CARD OFFERS FIRST, decided ONLY among the sign-ins the daemon matched to the target key: the
 * ferret's hint, then the session's project default, then (an Unfiled session) its folder default, then the site
 * default, then the only matched sign-in. Two or more matched and nothing chosen: no primary, and the owner picks.
 *
 * Every rule can only pick from {@link matchedSignIns}: a hint, a project or a site line that names an account with
 * no sign-in matched here is ignored, never promoted, and nothing here types anything. A hint answer's `default`
 * and a card's `why` both come from this function, so they cannot disagree.
 */
export function chosenSignIn(
  key: string | undefined,
  candidates: readonly SignInCandidate[],
  context: SignInChoiceContext = {},
): SignInChoice | undefined {
  if (key === undefined) return undefined;
  const matched = matchedSignIns(key, candidates);
  if (matched.length === 0) return undefined;
  const hint = context.hint;
  const named =
    hint === undefined
      ? undefined
      : onlyOne(matched.filter(candidate => (namesSignIn(hint) ? candidate.id === hint : candidate.account === hint)));
  if (named !== undefined) return { signIn: named.id, why: 'ferret' };
  const defaults = context.defaults;
  const project = context.project;
  if (project !== undefined) {
    const byProject =
      pickedBy(lineOfProject(defaults, project.id), key, matched) ??
      (project.nameIsUnique ? pickedBy(lineOfProject(defaults, project.name), key, matched) : undefined);
    if (byProject !== undefined) return { signIn: byProject.id, why: 'project', project: project.name };
  } else {
    const byFolder = pickedBy(folderMap(context), key, matched);
    if (byFolder !== undefined) return { signIn: byFolder.id, why: 'folder' };
  }
  const bySite = pickedBy(defaults?.sites, key, matched);
  if (bySite !== undefined) return { signIn: bySite.id, why: 'site' };
  const [only] = matched;
  return matched.length === 1 && only !== undefined ? { signIn: only.id, why: 'only' } : undefined;
}

function lineOfProject(
  defaults: AccountDefaultsFile | undefined,
  project: string,
): Readonly<Record<string, string>> | undefined {
  const projects = defaults?.projects;
  return projects !== undefined && Object.hasOwn(projects, project) ? projects[project] : undefined;
}

/** The few words a card says under its primary: "Ferret chose this", "Default for ferretry", "Only account here". */
export function signInChoiceWords(choice: Pick<SignInChoice, 'why' | 'project'>, key: string): string {
  switch (choice.why) {
    case 'ferret':
      return 'Ferret chose this';
    case 'project':
      return `Default for ${choice.project ?? 'this project'}`;
    case 'folder':
      return 'Default for this folder';
    case 'site':
      return `Default for ${key}`;
    case 'only':
      return 'Only account here';
  }
}

/** What a card says when two or more accounts sign in here and nothing chose one. */
export const pickOneWords = (count: number): string => `Pick one: ${String(count)} accounts sign in here`;

// ── `account.hint` ──────────────────────────────────────────────────────────────────────────────

/** Why a hint's sign-in would be first on the calling session's card. Never `ferret`: a hint is asked before one. */
const AccountHintDefaultSchema = z.strictObject({
  by: z.enum(['project', 'folder', 'site', 'only']),
  project: oneLine(SIGN_IN_PROJECT_MAX_LENGTH).optional(),
});
type AccountHintDefault = z.infer<typeof AccountHintDefaultSchema>;

/**
 * WHAT A FERRET MAY LEARN ABOUT SIGNING IN TO A SITE (`account_hint`), one entry per sign-in: the account's label and
 * PLAIN username, the place, the method and the provider it goes via, the recipe, what the daemon observed, and why
 * it would be first, and the account's 2FA keys by kind and label. Never a password, a seed, a code, which secret
 * fields exist, the TOTP parameters (they say a seed exists), whether a 2FA key holds a seed, seal names, "keep
 * apart" pairs, whether a ferret's recipe would auto-apply, proposals or times.
 */
export const AccountHintSchema = z.strictObject({
  signIn: SignInIdSchema,
  account: AccountRefSchema,
  username: oneLine(LOGIN_USERNAME_MAX_LENGTH).optional(),
  role: z.enum(['site', 'provider']),
  place: PlaceSchema,
  method: LoginMethodSchema,
  via: SignInViaSchema.optional(),
  recipe: LoginRecipeSchema.optional(),
  recipeVersion: z.number().int().min(1).optional(),
  recipeBy: LoginRecipeAuthorSchema.optional(),
  /** What the daemon saw, as a ferret may read it: never the owner-tap count (`ferretObserved`). */
  observed: z.array(LoginObservedHintSchema).max(LOGIN_OBSERVED_MAX).readonly().optional(),
  /**
   * The account's 2FA keys by id, kind and label ONLY, so a ferret knows to expect a code or a push. Never whether
   * Ferretry holds a seed, the code parameters, whether one worked, where a code goes, or times. Absent: none.
   */
  factors: z.array(TwoFactorKeyHintSchema).min(1).max(MAX_FACTORS_PER_ACCOUNT).readonly().optional(),
  default: AccountHintDefaultSchema.optional(),
});
export type AccountHint = z.infer<typeof AccountHintSchema>;

/** `GET /v1/accounts/hint?site=`. `passkeys` is always off: say so wherever a hint is read. */
export const AccountHintListSchema = z.strictObject({
  v: z.literal(1),
  site: LoginMatchSchema,
  hints: z.array(AccountHintSchema).max(MAX_SIGN_INS).readonly(),
  /** Which browser identity holds this site's sign-in (W-124), or several: never a silent pick. Absent: none known. */
  identity: IdentityAnswerSchema.optional(),
  passkeys: z.literal('off'),
});
export type AccountHintList = z.infer<typeof AccountHintListSchema>;

/** A hint's `default` from the calling session's {@link chosenSignIn} (asked with no ferret hint). */
function accountHintDefault(choice: SignInChoice | undefined, signIn: SignInId): AccountHintDefault | undefined {
  if (choice === undefined || choice.signIn !== signIn || choice.why === 'ferret') return undefined;
  return { by: choice.why, ...(choice.project === undefined ? {} : { project: choice.project }) };
}

/** One sign-in as a hint: the non-secret projection, nothing else. */
function hintOf(
  signIn: SignInSummary,
  role: AccountHint['role'],
  account: AccountSummary,
  choice: SignInChoice | undefined,
): AccountHint {
  const preferred = accountHintDefault(choice, signIn.id);
  return {
    signIn: signIn.id,
    account: { id: account.id, label: account.label },
    ...(account.username === undefined ? {} : { username: account.username }),
    role,
    place: signIn.place,
    method: signIn.method,
    ...(signIn.via === undefined ? {} : { via: signIn.via }),
    ...(signIn.recipe === undefined ? {} : { recipe: signIn.recipe }),
    ...(signIn.recipe === undefined || signIn.recipeVersion === undefined
      ? {}
      : { recipeVersion: signIn.recipeVersion }),
    ...(signIn.recipe === undefined || signIn.recipeBy === undefined ? {} : { recipeBy: signIn.recipeBy }),
    ...(signIn.observed === undefined || signIn.observed.length === 0
      ? {}
      : { observed: ferretObserved(signIn.observed) }),
    ...(account.factors.length === 0 ? {} : { factors: account.factors.map(twoFactorKeyHintOf) }),
    ...(preferred === undefined ? {} : { default: preferred }),
  };
}

/**
 * The sign-ins for a site: those that name it EXACTLY (a login domain, what a site is for, or a terminal key), then
 * the provider ones they lead to — the via account's site sign-ins and every sign-in of an account a recipe names as
 * `[[ID]]`. Each is listed once, a site one before a provider one.
 *
 * `context` is the calling session's (its project, folder and the defaults file; a ferret hint is never read). The
 * `default` is {@link chosenSignIn} over EVERY sign-in, not only those whose account holds a field: a card's
 * choice is narrowed to the accounts that can fill it, and that narrowing would tell a ferret, through "only", which
 * accounts have no password.
 */
export function accountHintsFor(
  site: PlaceKey,
  list: Pick<AccountList, 'accounts' | 'signIns'>,
  context: Omit<SignInChoiceContext, 'hint'> = {},
): readonly AccountHint[] {
  const choice = chosenSignIn(site, list.signIns, { ...context, hint: undefined });
  const accounts = new Map(list.accounts.map(account => [account.id, account]));
  const forSite = list.signIns.filter(signIn => placeHosts(signIn.place).includes(site));
  const listed = new Set(forSite.map(signIn => signIn.id));
  const providers: SignInSummary[] = [];
  const add = (signIn: SignInSummary): void => {
    if (listed.has(signIn.id)) return;
    listed.add(signIn.id);
    providers.push(signIn);
  };
  for (const signIn of forSite) {
    const via = signIn.method.via;
    for (const other of list.signIns)
      if (via !== undefined && other.account === via && other.place.kind === 'site') add(other);
    for (const named of recipeReferences(signIn.recipe))
      for (const other of list.signIns) if (other.account === named) add(other);
  }
  const hints: AccountHint[] = [];
  for (const [signIn, role] of [
    ...forSite.map(signIn => [signIn, 'site'] as const),
    ...providers.map(signIn => [signIn, 'provider'] as const),
  ]) {
    const account = accounts.get(signIn.account);
    if (account !== undefined) hints.push(hintOf(signIn, role, account, choice));
  }
  return hints;
}

/** One hint as a line a ferret reads: who, which sign-in, how, where, why first, what was seen, and the recipe. */
export function accountHintLine(hint: AccountHint, site: string): string {
  const as = hint.username === undefined ? '' : ` as ${hint.username}`;
  const how =
    hint.method.kind === 'password'
      ? 'password'
      : `${loginMethodSentence(hint.method, hint.via?.account.label)}: click that button, then request input on the provider's page`;
  const first =
    hint.default === undefined
      ? ''
      : ` ${signInChoiceWords({ why: hint.default.by, ...(hint.default.project === undefined ? {} : { project: hint.default.project }) }, site)}.`;
  const seen =
    hint.observed === undefined || hint.observed.length === 0
      ? ''
      : ` Seen: ${hint.observed.map(observedWords).join('; ')}.`;
  const author =
    hint.recipeBy === 'ferret' ? "a ferret's unreviewed steps, NOT the owner's; follow with care" : "the owner's steps";
  const recipe =
    hint.recipe === undefined
      ? ''
      : ` Recipe (${author}), between the markers:\n${RECIPE_FENCE_OPEN}\n${hint.recipe}\n${RECIPE_FENCE_CLOSE}\n`;
  const role = hint.role === 'provider' ? ', provider' : '';
  const keys =
    hint.factors === undefined
      ? ''
      : ` 2FA: ${hint.factors.map(key => `'${key.label}' (${key.kind}) [${key.id}]`).join(', ')}.`;
  return `'${hint.account.label}' (${hint.account.id}${role})${as} [${hint.signIn}]: ${how} ${placeWords(hint.place)}.${first}${keys}${seen}${recipe}`;
}

/**
 * How a ferret uses a 2FA key a hint listed. NOT YET SERVED: a hint says it only once the request tools take `factor`
 * and `push` (the code-card and approve-on-phone changes), as the `account_propose` tool is named in {@link ACCOUNT_HINT_NEXT}.
 */
export const ACCOUNT_HINT_FACTOR_NEXT =
  "For a code, request input with the key's id (factor); for a push, request approval (push: true) and wait.";

/** The sentence a hint that listed a sign-in ends with: how a ferret names one and suggests a better recipe. */
const ACCOUNT_HINT_NEXT = 'Name the account when you request input (secretHint) if your brief says which.';

/**
 * The phone-approval sentence every hint ends with, whether or not the account holds a push 2FA key: a sign-in page that
 * says check your phone, tap Yes or tap the number is answered by a `push: true` request (docs/input-requests.md,
 * "Approve on your phone"), which shows the owner the number at once, not by polling the page or `ask_owner`.
 */
export const ACCOUNT_HINT_PHONE =
  'Phone prompt (check your phone, tap Yes, a number): request input with push: true, which raises "Approve on your phone" with the number at once, then input_wait; never poll the page or ask_owner.';

/** What `account_hint` says: each sign-in's line, or that none is saved, and the passkey rule. */
export function accountHintSummary(site: string, hints: readonly AccountHint[], identity?: IdentityAnswer): string {
  return hints.length === 0
    ? `No account for ${site}; request the values as usual and the owner can save them. ${ACCOUNT_HINT_PHONE} ${LOGIN_HINT_PASSKEYS_OFF}`
    : `Accounts for ${site}: ${hints.map(hint => accountHintLine(hint, site)).join(' ')}${identity === undefined ? '' : ` ${identityWords(identity)}`} ${ACCOUNT_HINT_NEXT} ${ACCOUNT_HINT_PHONE} ${LOGIN_HINT_PASSKEYS_OFF}`;
}

/** Which browser identity holds the site's sign-in, in words: one (and the accounts it goes through), or several. */
export function identityWords(answer: IdentityAnswer): string {
  if ('ambiguous' in answer)
    return `Browser identity: held in more than one (${answer.ambiguous.join(', ')}); ask the owner which, never guess.`;
  if ('ambiguousAccounts' in answer)
    return `Browser identity: '${answer.identity}' holds more than one account's sign-in here (${answer.ambiguousAccounts.join(', ')}); ask the owner which to sign in as, never guess.`;
  const through = answer.via.length === 0 ? '' : `, through ${answer.via.join(' → ')}`;
  return `Browser identity: '${answer.identity}'${through}.`;
}

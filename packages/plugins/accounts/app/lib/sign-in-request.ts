/**
 * THE SIGN-IN CARDS OF THE REQUESTS MODAL, as pure decisions: which waiting asks are Accounts' own cards, what each card
 * is called, and the one header line that says WHICH FERRET wants WHICH ACCOUNT, on which site and profile ("a yes is never
 * blind", owner ruling 17 Dec). Nothing here reads a daemon or draws a thing.
 *
 * Every word of a header is a fact the daemon told this app (an approval's account, a recipe's place), never the ask's text:
 * agenda text is every ferret's to read, and a ferret may not choose what the owner reads before a yes. A part nothing
 * names is left out, never guessed.
 */
import { z } from 'zod';
import { signInApprovalRefOfKey } from '../../contract/sign-in-approval-keys.ts';
import type { SignInApprovalRef } from '../../contract/wire.ts';
import type { DeviceCode, PhoneApproval } from '../../contract/routes/index.ts';
import { deviceCodeCardModel } from './device-code-card.ts';

/** The ask list the cards are found in: the Agenda's machine-wide read (one call; `raiser` says whose each row is). */
export const REQUEST_LIST_ROUTE = 'GET /v1/agenda/asks';
/** One whole ask, for its raise key (which names the card). */
export const REQUEST_ONE_ROUTE = 'GET /v1/agenda/asks/:ask';
/** The live ferrets (id and spoken name), a core route every paired caller reads. */
export const FERRETS_ROUTE = 'GET /v1/ferrets';

/** The open asks Accounts may have raised: its three card kinds are a notice, a permission and a task. */
export const REQUEST_LIST_QUERY = {
  state: 'open',
  in: 'machine',
  type: 'notice,permission,task',
  limit: '200',
} as const;

/** The plugin that raised every ask this half draws (the Agenda draws by the raiser, never by a key's look). */
const RAISER = 'accounts';

/** What one listed ask must say for this half to read it: an id, whose it is, who it is about, when it was raised. */
const RowSchema = z.looseObject({
  id: z.string().regex(/^A[1-9][0-9]*$/u),
  raiser: z.string().optional(),
  type: z.string().optional(),
  from: z.string().optional(),
  about: z.looseObject({ ref: z.string().optional() }).optional(),
  at: z.string(),
});
export type RequestRow = z.infer<typeof RowSchema> & { readonly ask: string };

/** The rows of a listed page that Accounts raised; a row this build cannot read is skipped, never fatal. */
export function accountsRows(page: unknown): readonly RequestRow[] {
  const rows = z.looseObject({ rows: z.array(z.unknown()) }).parse(page).rows;
  return rows.flatMap(each => {
    const row = RowSchema.safeParse(each);
    return row.success && row.data.raiser === RAISER ? [{ ...row.data, ask: row.data.id }] : [];
  });
}

/** The raise key of one whole ask, or `undefined`. */
export const raiseKeyOf = (answer: unknown): string | undefined => {
  const parsed = z.looseObject({ raiseKey: z.string().optional() }).safeParse(answer);
  return parsed.success ? parsed.data.raiseKey : undefined;
};

/** The cards the modal draws; every other Accounts ask stays on the ask page. */
export type RequestCardRef = Extract<
  SignInApprovalRef,
  { kind: 'phone-approval' | 'device-code' | 'recipe-proposal' | 'two-factor-seed' | 'copy-save' }
>;

/** The card a raise key names, when it is one the modal draws. */
export function requestCardOf(key: string | undefined): RequestCardRef | undefined {
  const ref = signInApprovalRefOfKey(key);
  return ref?.kind === 'phone-approval' ||
    ref?.kind === 'device-code' ||
    ref?.kind === 'recipe-proposal' ||
    ref?.kind === 'two-factor-seed' ||
    ref?.kind === 'copy-save'
    ? ref
    : undefined;
}

/** The heading each card carries. */
export const REQUEST_TITLE: Readonly<Record<RequestCardRef['kind'], string>> = {
  'phone-approval': 'Approve on your phone',
  'device-code': 'Sign-in code',
  'recipe-proposal': 'Sign-in recipe suggestion',
  'two-factor-seed': 'Save a 2FA key',
  'copy-save': 'Save a copy on an account',
};

/** The heading of a device code: the service it signs in to, when the daemon knows one ("Code for GitHub sign-in"). */
export const deviceCodeTitle = (request: DeviceCode | undefined): string =>
  request === undefined || request.service === 'other'
    ? REQUEST_TITLE['device-code']
    : `Code for ${deviceCodeCardModel(request).title}`;

/** A phone approval and a device code run out within minutes, like a typed code: they come first. A recipe or a seed can wait. */
export const requestRank = (kind: RequestCardRef['kind']): number =>
  kind === 'phone-approval' || kind === 'device-code' ? 0 : 1;

/** What a header may name. Each part is absent when no fact names it. */
export interface RequestFacts {
  readonly ferret: string;
  readonly account?: string | undefined;
  readonly site?: string | undefined;
  readonly profile?: string | undefined;
}

/** `ferret · account · site · profile`, parts nothing names left out. */
export const headerLine = (facts: RequestFacts): string =>
  [facts.ferret, facts.account, facts.site, facts.profile]
    .filter(part => part !== undefined && part !== '')
    .join(' · ');

const hostOf = (origin: string | undefined): string | undefined => {
  if (origin === undefined) return undefined;
  try {
    return new URL(origin).host;
  } catch {
    return undefined;
  }
};

/** An approval's facts: its ferret (the callsign the daemon knows), the account it matched, and the page or terminal. */
export const phoneFacts = (approval: PhoneApproval): RequestFacts => ({
  ferret: approval.agentName,
  account:
    approval.account === undefined
      ? "an account Ferretry doesn't know"
      : approval.username === undefined
        ? approval.account.label
        : `${approval.account.label} · ${approval.username}`,
  site: approval.surface === 'terminal' ? 'in a terminal' : hostOf(approval.origin),
});

/** The name a ferret is shown by: its spoken name when the machine lists one, else the id the ask names. */
export const ferretLabel = (names: ReadonlyMap<string, string>, id: string | undefined): string =>
  id === undefined ? 'A ferret' : (names.get(id) ?? id);

/** The ferret names a `GET /v1/ferrets` answer lists (id → name); a row that does not read is skipped. */
export function ferretNames(answer: unknown): ReadonlyMap<string, string> {
  const rows = z.array(z.unknown()).safeParse(answer);
  const names = new Map<string, string>();
  for (const each of rows.success ? rows.data : []) {
    const row = z.looseObject({ id: z.string().min(1), name: z.string().optional() }).safeParse(each);
    if (row.success && row.data.name !== undefined && row.data.name !== '') names.set(row.data.id, row.data.name);
  }
  return names;
}

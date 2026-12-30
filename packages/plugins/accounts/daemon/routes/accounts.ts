/**
 * The account store's HTTP surface (today's `runtime/mounts/secrets.ts`, the `/v1/accounts` half, copied; the
 * `/v1/secrets/logins` routes are gone with S84). Nothing here answers a value: the directory a route holds seals and
 * never opens, and the look-alike route holds only the vault's `lookAlike` (handles, never what matched). A damaged
 * store is part of the listing, never an empty one.
 *
 * EVERY WRITE IS THE OWNER'S: a ferret is refused before the body is read (S77, I176).
 */
import { SignInOriginSchema } from '@ferretry/core-vault/contract';
import type { AccountsHealth } from '../../contract/routes/health.ts';
import {
  CAPABILITIES,
  type CallerGovernance,
  claimEveryCallerProof,
  grantRefusalCode,
  isFerretCall,
  ferretOf,
  openLooseningAct,
  OWNER_ONLY_CODE,
  ownerOnlyWords,
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
} from '@ferretry/core-gate/contract';
import {
  ApiError,
  type ApiResponse,
  type CallContext,
  type CapabilityDemand,
  decodeParameter,
  jsonResponse,
} from '@ferretry/kernel/contract';
import {
  type AccountHintList,
  type ForgottenIdentityLink,
  type ForgottenEdge,
  type IdentityAnswer,
  type IdentityLink,
  type IdentityLinksView,
  type SignInTreesView,
  type ForgottenSignInWay,
  type SignInWaysView,
  IdentityKeySchema,
  LinkAgainRequestSchema,
  type AccountId,
  AccountIdSchema,
  LoginRecipeProposalIdSchema,
  LoginRecipeDecisionSchema,
  type SignInSummary,
  type AccountList,
  type AccountLookAlike,
  AccountPairRequestSchema,
  AddSignInRequestSchema,
  AddTwoFactorKeyRequestSchema,
  accountHintsFor,
  ConfirmTwoFactorSeedRequestSchema,
  loginHintSite,
  PatchTwoFactorKeyRequestSchema,
  PutAccountDefaultRequestSchema,
  PutAccountSwitchRequestSchema,
  type AccountSwitchesView,
  type PutAccountDefaultRequest,
  type PutAccountDefaultResult,
  PutAccountRequestSchema,
  PutSignInRequestSchema,
  RemovedTwoFactorKeySchema,
  GeneratePasswordRequestSchema,
  RenameAccountRequestSchema,
  type RecipeStep,
  type SignInId,
  SignInIdSchema,
  StageTwoFactorSeedRequestSchema,
  TWO_FACTOR_ERROR_CODES,
  type TwoFactorId,
  TwoFactorIdSchema,
  TwoFactorSeedConfirmingSchema,
  searchAccounts,
  TwoFactorSeedSavedSchema,
  TwoFactorSeedStagedSchema,
  TwoFactorSeedStageViewSchema,
  type TwoFactorStageId,
  TwoFactorStageIdSchema,
} from '../../contract/routes/index.ts';
import { type GitAccountsView, GitAccountsViewSchema } from '../../contract/git-view.ts';
import { type DockerSignInView, PutDockerSignInRequestSchema } from '../../contract/docker-sign-in.ts';
import { AccountDefaultsNotWritten } from '../adapters/kernel-defaults-writer.ts';
import {
  AccountDefaultNotUsable,
  type AccountDefaults,
  AccountDefaultsFileBroken,
  DockerSignInUnsupported,
  AccountSwitchNeedsRule,
  AccountSwitchUnknown,
  AccountSwitchArchived,
} from '../lib/account-defaults.ts';
import { accountDefaultSubject } from '../lib/account-default-subject.ts';
import type { AccountVault } from '../lib/account-vault.ts';
import { type AccountDirectory, type AccountListing, LoginEntryError } from '../lib/accounts.ts';
import { parseBody } from '../lib/body.ts';
import { resolveIdentity, signInTrees } from '../lib/identity-graph.ts';
import { IdentityLinkError, identityLinkRows } from '../lib/identity-links.ts';
import { SecretStoreError } from '../lib/seal.ts';
import type { SignInWays } from '../lib/ways/service.ts';
import type { SignInChoicePort } from '../lib/sign-in-context.ts';
import {
  DEVICE_OWNER,
  type SeedSaver,
  type StageCaller,
  TwoFactorSeedError,
  TwoFactorSeedProofMissing,
  type TwoFactorSeedStages,
} from '../lib/two-factor-seeds.ts';

/** A route's call: the request, its params, and Gate's standing. */
type Call = CallContext;
type Handler = (call: Call) => Promise<ApiResponse>;

/**
 * What the recipe half (accounts-b) lends this one: the value check on every recipe text, and the masking of every
 * recipe at READ time. Absent: a recipe is never taken, and none is served (I133).
 */
export interface RecipeMasking {
  assertNoValue(recipe: string): Promise<void>;
  scrubbedAccounts(listing: AccountListing): Promise<AccountListing>;
  /** Files a recipe proposal for the owner (the machine's own, for the order of steps it read: W1-16). */
  propose?(
    sessionId: string,
    target: { readonly signIn: SignInId },
    recipe: string,
    why: string,
    hosts?: readonly string[],
    steps?: readonly RecipeStep[],
  ): Promise<unknown>;
}

/** Everything these routes need, already built. */
export interface AccountRoutesDeps {
  /** What Git accounts answers through `accounts.git-view`, or `undefined` when it is off (W4-5). Public facts only. */
  readonly gitAccounts?: () => Promise<unknown>;
  readonly health?: { read(): Promise<AccountsHealth> };
  /** Management only: it seals and never opens. */
  readonly accounts: AccountDirectory;
  readonly recipes?: RecipeMasking & {
    decideSignIn?(
      id: SignInId,
      proposal: string,
      decision: 'approve' | 'decline',
      pin?: string,
    ): Promise<SignInSummary>;
  };
  /** The vault's one look-alike answer (handles only): the only part of it a route holds. */
  readonly lookAlike?: Pick<AccountVault, 'lookAlike'>;
  readonly defaults?: AccountDefaults;
  readonly choice?: SignInChoicePort;
  /** Staged 2FA seeds, waiting for the passkey bound to each. It never answers a seed. */
  readonly seeds?: TwoFactorSeedStages;
  /** The steps kept for each site: to see, and to forget one by its exact address. Absent: both routes answer 503. */
  readonly ways?: Pick<SignInWays, 'list' | 'remove'>;
  /** The graph's edges, for the browser identity a hint names. Unreadable edges leave the hint without one. */
  readonly links?: {
    links(): Promise<readonly IdentityLink[]>;
    /** Takes one edge out of the graph and nothing else. Absent: the route answers 503. */
    forget?(signIn: SignInId, identity: string): Promise<boolean>;
    forgotten?(): Promise<readonly ForgottenEdge[]>;
    relink?(signIn: SignInId, identity: string, forgottenAt: string): Promise<boolean>;
  };
}

const SECRETS_CONFIGURE: CapabilityDemand = { capability: CAPABILITIES.secrets, axis: 'configure' };

const ACCOUNT_DEFAULTS_FILE = 'accounts.yaml';

/**
 * What a ferret is told when it tries to set a place's default account: only the owner does, and how a ferret asks.
 */
const ACCOUNT_SWITCH_OWNER_ONLY = `${ownerOnlyWords('sets what ferrets may do with an account')}: say which account and why on an agenda item`;
const ACCOUNT_DEFAULT_OWNER_ONLY = `${ownerOnlyWords('chooses the default account for a place')}: say which account and why on an agenda item, or, where "Ferretry settings" is on, write the line with config_write to ${ACCOUNT_DEFAULTS_FILE}, where it waits for them`;

/** A domain failure's HTTP answer. A damaged store is a 500: the caller did nothing wrong. */
const STORE_STATUS: Readonly<Record<SecretStoreError['failure'], number>> = {
  unreadable: 500,
  key_missing: 500,
  undecipherable: 500,
  full: 409,
};

const LOGIN_STATUS: Readonly<Record<LoginEntryError['refusal'], number>> = {
  unknown_login: 404,
  account_archived: 409,
  login_exists: 409,
  label_required: 400,
  no_such_field: 400,
  bad_via: 400,
  unknown_proposal: 404,
  stale_proposal: 409,
  unknown_sign_in: 404,
  place_taken: 409,
  invalid_change: 409,
  account_has_sign_ins: 409,
  account_has_2fa_keys: 409,
  no_sign_in: 409,
  merge_refused: 409,
  unknown_2fa_key: 404,
  add_2fa_key_needs_passkey: 403,
};

/** A recipe text that holds a value (accounts-b's `RecipeValueError`), by name so this half needs no import of it. */
const isRecipeValueError = (error: unknown): error is Error =>
  error instanceof Error && error.name === 'RecipeValueError';

/** Re-raises a domain failure as its HTTP answer, and anything else as itself so a bug is still a 500. */
function reraise(error: unknown): never {
  if (error instanceof IdentityLinkError)
    throw new ApiError(error.code === 'capacity' ? 409 : 503, error.message, error.code);
  if (error instanceof SecretStoreError) throw new ApiError(STORE_STATUS[error.failure], error.message, error.failure);
  if (error instanceof LoginEntryError) throw new ApiError(LOGIN_STATUS[error.refusal], error.message, error.refusal);
  if (isRecipeValueError(error)) throw new ApiError(400, error.message, 'recipe_holds_value');
  throw error;
}

/**
 * THE ACCOUNT STORE IS THE OWNER'S TO WRITE. Every ferret holds the host admin token, so without this a confused or
 * prompt-injected agent could replace a password with one it controls. Refused here, before a body is read.
 */
function ownerOnly(call: Call, act: string): void {
  if (!isFerretCall(call)) return;
  throw new ApiError(
    403,
    `a ferret cannot ${act}; the owner does. To get a value into the store, ask the owner with an input request (they see an input and type it), or paste a sealed copy into the store (secure copy). Both show the owner an input.`,
    'forbidden',
  );
}

/** The account's handle in the path. */
export function pathAccountId(call: Call): AccountId {
  const parsed = AccountIdSchema.safeParse(decodeParameter(call.params.get('id') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(400, 'the account name in the path is not usable', 'invalid_account_id');
  return parsed.data;
}

/** The sign-in id in the path. */
function pathSignInId(call: Call): SignInId {
  const parsed = SignInIdSchema.safeParse(decodeParameter(call.params.get('signIn') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(400, 'the sign-in in the path is not usable', 'invalid_sign_in');
  return parsed.data;
}

/** The browser identity key in the path: a folder-safe short name, or the request names nothing real. */
function pathIdentityKey(call: Call): string {
  const parsed = IdentityKeySchema.safeParse(decodeParameter(call.params.get('identity') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(400, 'the browser identity in the path is not usable', 'invalid_identity');
  return parsed.data;
}

/** The 2FA key id in the path. */
function pathFactorId(call: Call): TwoFactorId {
  const parsed = TwoFactorIdSchema.safeParse(decodeParameter(call.params.get('factor') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(400, 'the 2FA key in the path is not usable', 'invalid_factor');
  return parsed.data;
}

/** The staged seed in the path. One this daemon could never have minted is simply not waiting. */
function pathStageId(call: Call): TwoFactorStageId {
  const parsed = TwoFactorStageIdSchema.safeParse(decodeParameter(call.params.get('stage') ?? '') ?? '');
  if (!parsed.success)
    throw new ApiError(404, 'that 2FA key is not waiting to be saved', TWO_FACTOR_ERROR_CODES.stageGone);
  return parsed.data;
}

/** The listing as a route may answer it: every recipe and proposal masked at READ time, or left out (S78, I133). */
async function servedAccounts(
  accounts: AccountDirectory,
  recipes: RecipeMasking | undefined,
  archived: 'hide' | 'include' = 'hide',
): Promise<AccountListing> {
  const listing = archived === 'include' ? await accounts.listAll() : await accounts.list();
  if (recipes !== undefined) return await recipes.scrubbedAccounts(listing);
  return {
    accounts: listing.accounts,
    signIns: listing.signIns.map(
      ({ recipe: _recipe, recipeBy: _by, recipeVersion: _version, proposals: _proposals, ...signIn }) => signIn,
    ),
  };
}

/** Metadata-only writes are reads too: never answer an unchecked stored recipe when its provider is absent. */
async function servedSignIn(signIn: SignInSummary, recipes: RecipeMasking | undefined): Promise<SignInSummary> {
  if (recipes !== undefined) return (await recipes.scrubbedAccounts({ accounts: [], signIns: [signIn] })).signIns[0]!;
  const { recipe: _recipe, recipeBy: _by, recipeVersion: _version, proposals: _proposals, ...bare } = signIn;
  return bare;
}

async function listAccounts(
  accounts: AccountDirectory,
  recipes: RecipeMasking | undefined,
  show: { readonly archived: 'hide' | 'include' | 'only'; readonly q: string },
): Promise<ApiResponse> {
  try {
    const listing = await servedAccounts(accounts, recipes, show.archived === 'hide' ? 'hide' : 'include');
    const kept = listing.accounts.filter(account => show.archived !== 'only' || account.archived === true);
    const found = searchAccounts({ accounts: kept, signIns: listing.signIns }, show.q);
    const ids = new Set(found.map(account => account.id));
    const signIns = listing.signIns.filter(signIn => ids.has(signIn.account));
    return jsonResponse({ v: 1, health: 'ready', accounts: found, signIns } satisfies AccountList);
  } catch (error) {
    if (!(error instanceof SecretStoreError)) throw error;
    return jsonResponse({
      v: 1,
      health: 'damaged',
      diagnosis: `the accounts cannot be read: ${error.message}`,
      accounts: [],
      signIns: [],
    } satisfies AccountList);
  }
}

/**
 * The session a request is FROM, from the credential, and only for a ferret's call; never from the query or the body,
 * so a ferret cannot ask for another session's project default (I184). The owner's own request has none.
 */
function callingSession(call: Call): string | undefined {
  return isFerretCall(call) ? ferretOf(call) : undefined;
}

/**
 * WHAT A FERRET MAY KNOW ABOUT SIGNING IN TO A SITE, one entry per sign-in (`accountHintsFor`): never a value, which
 * secret fields exist, a seed's existence, seals, "keep apart" pairs, look-alike groups, auto-apply or proposals (S13).
 */
export async function accountHint(
  deps: Pick<AccountRoutesDeps, 'accounts' | 'recipes' | 'choice' | 'links'>,
  siteText: string,
  session: string | undefined,
): Promise<AccountHintList> {
  const site = loginHintSite(siteText);
  if (site === undefined) throw new ApiError(400, 'name a site: a host like github.com, or a URL', 'invalid_site');
  try {
    const order = await deps.choice?.of(session);
    const listing = await servedAccounts(deps.accounts, deps.recipes);
    const hints = accountHintsFor(site, listing, order);
    const identity = hints.length === 0 ? undefined : await identityOf(deps.links, listing, site);
    return { v: 1, site, hints, ...(identity === undefined ? {} : { identity }), passkeys: 'off' };
  } catch (error) {
    return reraise(error);
  }
}

/** The browser identity holding a site's sign-in, or nothing: no reader, no edge, or edges that cannot be read. */
async function identityOf(
  links: AccountRoutesDeps['links'],
  listing: Pick<AccountList, 'accounts' | 'signIns'>,
  site: string,
): Promise<IdentityAnswer | undefined> {
  if (links === undefined) return undefined;
  try {
    const answer = resolveIdentity(await links.links(), listing, site);
    return 'none' in answer ? undefined : answer;
  } catch {
    return undefined;
  }
}

/** A recipe never holds a value: without the checker that proves it, a recipe is not taken at all (I133). */
async function checkedRecipe(recipes: RecipeMasking | undefined, recipe: unknown): Promise<void> {
  if (typeof recipe !== 'string') return;
  if (recipes === undefined) throw new ApiError(503, 'this daemon cannot check recipes for values', 'unavailable');
  await recipes.assertNoValue(recipe);
}

/** A step-up demand body (today's `StepUpRequiredBody`). */
const stepUpRequired = (error: string, demand: StepUpRequiredBody['demand']): ApiResponse =>
  jsonResponse({ error, code: STEP_UP_REQUIRED_CODE, demand } satisfies StepUpRequiredBody, 403);

/**
 * The widen a narrowing route judges inside (`CapabilityDemand.narrowing`): `secrets.configure` as the boundary would
 * have asked it, step-up and all. Answers the refusal, or `undefined` when allowed or ungoverned.
 */
function widenRefusal(governance: CallerGovernance | undefined): ApiResponse | undefined {
  const decision = governance?.decide(SECRETS_CONFIGURE);
  if (decision === undefined || decision.allowed) return undefined;
  return decision.refusal === 'step-up-required'
    ? stepUpRequired('choosing a default account from this device needs a passkey confirmation', {
        capability: 'secrets',
        axis: 'configure',
      })
    : jsonResponse(
        { error: 'this device may not choose default accounts', code: grantRefusalCode(decision.refusal) },
        403,
      );
}

/**
 * Adding or changing a default ("Use automatically") is a lasting act and asks a fresh passkey from EVERY caller
 * (owner ruling 2026-12-17), whatever the unlock or `stepUpOnActions` say: the proof is bound to this one default, the
 * machine's admin token included. Removing a line never gets here.
 *
 * THE PROOF IS CLAIMED HERE, before the write, never read off the admission snapshot and spent after: of two requests
 * admitted on one proof exactly one writes. No restore — a write that then fails has used the proof up. Gate's
 * `claimEveryCallerProof` takes it and marks it, so the write's own loosening (Gate's config judge) rides on this claim.
 * The admin token at the machine holds no passkey, so it is refused in words that say to do it from the app; the
 * generic `PUT /v1/config/file` holds such a line the same way.
 */
function defaultProofRefusal(call: Call, change: PutAccountDefaultRequest): ApiResponse | undefined {
  return proofRefusal(call, accountDefaultSubject(change), 'choosing a default account');
}

function proofRefusal(call: Call, subject: `ad_${string}`, what: string): ApiResponse | undefined {
  if (claimEveryCallerProof(call, STEP_UP_ACTS.approveAccountDefault, subject)) return undefined;
  if (call.governance?.governed !== true)
    return jsonResponse(
      {
        error: `${what} needs a passkey, which this machine cannot prove: do it from the app on a paired device (the "Use automatically" button), where you confirm it with your passkey`,
        code: 'forbidden',
      },
      403,
    );
  return stepUpRequired('using this account automatically needs a passkey confirmation for this one choice', {
    capability: 'secrets',
    axis: 'configure',
    act: 'approve-account-default',
    subject,
  });
}

/**
 * Who is asking about a stage, from the boundary: a paired device by its holder, anything else by its actor (S96).
 * NO FERRET IS EVER ONE OF THEM: every stage route is `caller: 'person'`, and `ownerOnly` refuses again.
 */
function stageCaller(call: Call): StageCaller {
  const principal = call.request.principal;
  return principal?.kind === 'device'
    ? { key: `${DEVICE_OWNER}${principal.holder}`, device: true }
    : { key: call.actor ?? 'unknown', device: false };
}

/** Who saved a seed, as an input card's deliver names the owner ("use it now"): a paired device, or the machine. */
function seedSaver(call: Call): SeedSaver {
  const credential = call.credential;
  return credential?.tokenClass === 'device'
    ? { kind: 'device', deviceId: credential.principal.holder }
    : { kind: 'host' };
}

/** Who asked for a save, in the card's words: the owner's shell, the app at the machine, or a paired device. */
function askedByWords(call: Call): string {
  if (call.request.principal?.kind === 'device') return 'a paired device';
  if ((call.actor ?? '').startsWith('admin-cli')) return 'fy';
  return 'the app on this machine';
}

/**
 * The commit's refusal without a proof: the ordinary step-up demand, naming `add-2fa-key`, so the app runs the
 * ceremony for this stage and sends the commit again. The machine's own token gets it too: it proves nothing (S91).
 */
const seedProofDemand = (): ApiResponse =>
  stepUpRequired('saving a 2FA key needs a passkey confirmation for this one save, from a paired device', {
    capability: 'secrets',
    axis: 'configure',
    act: 'add-2fa-key',
  });

/** An owner-only handler: a ferret is refused before the body is read, and a domain refusal is its HTTP answer. */
export const owned =
  (act: string, run: (call: Call) => Promise<unknown>, status = 200): Handler =>
  async call => {
    try {
      ownerOnly(call, act);
      const answer = await run(call);
      return jsonResponse(answer, status);
    } catch (error) {
      const mapped = ownedFailure(error);
      throw mapped;
    }
  };

/** A failure of an owner-only handler as the error the caller is answered with. */
function ownedFailure(error: unknown): unknown {
  try {
    if (error instanceof TwoFactorSeedError) return new ApiError(error.status, error.message, error.code);
    if (error instanceof LoginEntryError && error.refusal === 'unknown_2fa_key')
      return new ApiError(404, error.message, TWO_FACTOR_ERROR_CODES.unknownFactor);
    return reraise(error);
  } catch (mapped) {
    return mapped;
  }
}

/**
 * The steps file cannot be used: ONE sentence that says so (never an empty list), and nothing was written. No part of the
 * file, and none of the store's own words, reaches the answer.
 */
function waysUnreadable(error: unknown): unknown {
  if (!(error instanceof SecretStoreError)) return error;
  return new ApiError(
    500,
    'The steps Ferretry keeps for sites cannot be read right now, so nothing was shown or changed.',
    'sign_in_ways_unreadable',
  );
}

/** A route this daemon cannot answer because a part it needs is not built (`503 unavailable`). */
const unavailable =
  (what: string): Handler =>
  async () => {
    throw new ApiError(503, `this daemon ${what}`, 'unavailable');
  };

/** The `/v1/accounts` routes of half a, keyed as the manifest declares them. */
export function accountRoutes(deps: AccountRoutesDeps) {
  const { accounts, lookAlike, defaults, seeds } = deps;
  return {
    // The OWNER's view: which fields each account holds, which 2FA keys Ferretry makes codes for and whether they
    // worked, every username and place. A ferret reads `/v1/accounts/hint` instead.
    'GET /v1/accounts': async (call: Call) => {
      ownerOnly(call, 'list the accounts');
      // The owner's list: `?archived=include|only` shows archived accounts (the default hides them), `?q=` searches
      // names, labels, tags, kinds and hosts and never a value.
      const archived = call.request.query.get('archived')?.[0];
      return await listAccounts(accounts, deps.recipes, {
        archived: archived === 'include' || archived === 'only' ? archived : 'hide',
        q: call.request.query.get('q')?.[0] ?? '',
      });
    },
    'GET /v1/accounts/health': owned('see account health', async () => {
      if (deps.health === undefined) throw new ApiError(503, 'Account health is unavailable.', 'health_unavailable');
      return await deps.health.read();
    }),
    'GET /v1/accounts/hint': async (call: Call) =>
      jsonResponse(await accountHint(deps, call.request.query.get('site')?.[0] ?? '', callingSession(call))),
    // WHERE EACH ACCOUNT LIVES (W-124 U8): the graph's edges joined to their sign-ins. The owner's view, like the listing it
    // is joined to; a ferret reads the one identity `account_hint` names. Keys, names, places and times: no value.
    'GET /v1/accounts/identity-links': owned('see where accounts live', async () => {
      const links = deps.links;
      if (links === undefined) throw new ApiError(503, 'this daemon does not keep the identity graph', 'unavailable');
      const list = await servedAccounts(accounts, deps.recipes);
      return {
        v: 1,
        links: identityLinkRows(await links.links(), list),
        forgotten: (await links.forgotten?.()) ?? [],
      } satisfies IdentityLinksView;
    }),
    // THE SIGN-IN TREE OF EACH PROFILE (W1-7): the same edges, read as Google → GitHub → another site, one tree per
    // browser profile. The owner's view, read-only. Ids, names, places and times: no value.
    'GET /v1/accounts/sign-in-trees': owned('see the sign-in trees', async () => {
      const links = deps.links;
      if (links === undefined) throw new ApiError(503, 'this daemon does not keep the identity graph', 'unavailable');
      const list = await servedAccounts(accounts, deps.recipes);
      return { v: 1, trees: signInTrees(await links.links(), list) } satisfies SignInTreesView;
    }),
    // THE STEPS KEPT FOR EACH SITE: the exact start address, its steps as addresses and kinds, and when a sign-in along
    // them last worked, the newest first. The owner's view. It holds no name and no password, so there is none to answer.
    'GET /v1/accounts/sign-in-ways': owned('see the steps kept for sites', async () => {
      const ways = deps.ways;
      if (ways === undefined) throw new ApiError(503, 'this daemon does not keep the steps of sites', 'unavailable');
      try {
        const rows = await ways.list();
        return {
          v: 1,
          ways: rows.map(way => ({ start: way.start, steps: way.steps, workedAt: way.workedAt })),
        } satisfies SignInWaysView;
      } catch (error) {
        throw waysUnreadable(error);
      }
    }),
    // FORGET THE STEPS OF ONE SITE: one exact start address in `?start=`, never a path, a pattern or a sibling subdomain. It
    // takes the steps and nothing else (no account, no saved login). A site with none answers calmly, with nothing changed.
    'DELETE /v1/accounts/sign-in-ways': owned('forget the steps kept for a site', async call => {
      const ways = deps.ways;
      if (ways === undefined) throw new ApiError(503, 'this daemon does not keep the steps of sites', 'unavailable');
      const start = SignInOriginSchema.safeParse(call.request.query.get('start')?.[0] ?? '');
      if (!start.success)
        throw new ApiError(400, 'Name the exact web address, like https://example.com, in start.', 'bad_request');
      try {
        return { start: start.data, forgotten: await ways.remove(start.data) } satisfies ForgottenSignInWay;
      } catch (error) {
        throw waysUnreadable(error);
      }
    }),
    // "FORGET THIS LINK": takes the edge and ONLY the edge. The account, its sign-in and the login inside the browser
    // identity stay. A later sign-in there asks; only Link again below can restore this edge.
    'DELETE /v1/accounts/sign-ins/:signIn/identity-links/:identity': owned(
      'forget where a sign-in lives',
      async call => {
        const forget = deps.links?.forget;
        if (forget === undefined)
          throw new ApiError(503, 'this daemon does not keep the identity graph', 'unavailable');
        const signIn = pathSignInId(call);
        const identity = pathIdentityKey(call);
        return {
          signIn,
          identity,
          forgotten: await forget.call(deps.links, signIn, identity),
        } satisfies ForgottenIdentityLink;
      },
    ),
    'POST /v1/accounts/sign-ins/:signIn/identity-links/:identity/link-again': owned(
      'link a forgotten sign-in again',
      async call => {
        const links = deps.links;
        if (links?.relink === undefined)
          throw new ApiError(503, 'this daemon does not keep the identity graph', 'unavailable');
        const signIn = pathSignInId(call);
        const identity = pathIdentityKey(call);
        const { forgottenAt } = await parseBody(call.request, LinkAgainRequestSchema);
        if (!(await links.relink(signIn, identity, forgottenAt)))
          throw new ApiError(
            409,
            'This forgetting is no longer current. Refresh Accounts before linking again.',
            'stale_forgetting',
          );
        return { signIn, identity, linked: true };
      },
    ),
    // "THESE LOOK LIKE ONE ACCOUNT" is derived from passwords, so it is the owner's alone even though it only reads:
    // a ferret is refused, and the answer is handles only (S82).
    // THE GIT ACCOUNTS (W4-5): what Git accounts says of each connected account, parsed here by a strict schema so nothing
    // but public facts can pass. Git accounts off: `available: false`, which the screen never reads as "no accounts".
    'GET /v1/accounts/git-accounts': owned('see the Git accounts', async () => {
      const view = await deps.gitAccounts?.();
      if (view === undefined) return { available: false, accounts: [] } satisfies GitAccountsView;
      return GitAccountsViewSchema.parse(view);
    }),
    'GET /v1/accounts/look-alike':
      lookAlike === undefined
        ? unavailable('cannot compare saved values yet')
        : owned(
            'see which accounts look like one',
            async () => ({ v: 1, groups: await lookAlike.lookAlike() }) satisfies AccountLookAlike,
          ),
    'PUT /v1/accounts/sign-ins/:signIn': owned('change a sign-in', async call => {
      const signIn = pathSignInId(call);
      const change = await parseBody(call.request, PutSignInRequestSchema);
      await checkedRecipe(deps.recipes, change.recipe);
      const changed = await accounts.putSignIn(signIn, change);
      return await servedSignIn(changed, deps.recipes);
    }),
    'POST /v1/accounts/sign-ins/:signIn/recipe/proposals/:proposalId': owned(
      'approve or decline a recipe proposal',
      async call => {
        const signIn = pathSignInId(call);
        const proposal = LoginRecipeProposalIdSchema.safeParse(
          decodeParameter(call.params.get('proposalId') ?? '') ?? '',
        );
        if (!proposal.success) throw new ApiError(400, 'the proposal in the path is not usable', 'invalid_proposal');
        const { decision, pin } = await parseBody(call.request, LoginRecipeDecisionSchema);
        const recipes = deps.recipes;
        if (recipes?.decideSignIn === undefined)
          throw new ApiError(503, 'this daemon cannot answer recipes yet', 'unavailable');
        return await recipes.decideSignIn(signIn, proposal.data, decision, pin);
      },
    ),
    'DELETE /v1/accounts/sign-ins/:signIn': owned('remove a sign-in', async call => {
      const signIn = pathSignInId(call);
      if (!(await accounts.removeSignIn(signIn)))
        throw new ApiError(404, `there is no sign-in ${signIn}`, 'unknown_sign_in');
      return { id: signIn, removed: true };
    }),
    // THE DEFAULT ACCOUNT FOR A PLACE (S79, S80). A ferret is refused before the body is read. From a paired device,
    // ADDING OR CHANGING a line needs a fresh `approve-account-default` passkey bound to that line,
    // from EVERY caller (the machine's admin token is refused, in words saying to use the app); REMOVING one
    // (`account: null`) only takes away and asks the grant alone, never a passkey. So the boundary admits the route as
    // a narrowing and the handler judges a widen inside.
    'PUT /v1/accounts/defaults':
      defaults === undefined
        ? unavailable('cannot write account defaults yet')
        : ((async (call: Call) => {
            if (isFerretCall(call)) throw new ApiError(403, ACCOUNT_DEFAULT_OWNER_ONLY, OWNER_ONLY_CODE);
            const change = await parseBody(call.request, PutAccountDefaultRequestSchema);
            const removes = change.account === null;
            const refused = removes ? undefined : (widenRefusal(call.governance) ?? defaultProofRefusal(call, change));
            if (refused !== undefined) return refused;
            try {
              const written = await defaults.set(change, change.account);
              return jsonResponse({ defaults: written } satisfies PutAccountDefaultResult);
            } catch (error) {
              if (error instanceof AccountDefaultsFileBroken)
                throw new ApiError(409, error.message, 'defaults_file_invalid');
              if (error instanceof AccountDefaultNotUsable) throw new ApiError(409, error.message, 'no_sign_in_here');
              if (error instanceof AccountDefaultsNotWritten)
                throw new ApiError(409, error.message, error.outcome === 'held' ? 'held_for_owner' : 'conflict');
              return reraise(error);
            }
          }) satisfies Handler),
    // THE ACCOUNT SWITCH (W1-10): what ferrets may do with each account. Reading it is the owner's. Use automatically
    // is NOT written here (W1-12): it is the account's standing rule, staged and approved with its one passkey
    // (`POST /v1/accounts/:id/switch/stage`), so this route refuses it. Ask first and Never only narrow: they end the
    // account's rule at once and ask no passkey.
    'GET /v1/accounts/switches':
      defaults === undefined
        ? unavailable('cannot read account switches yet')
        : owned('see what ferrets may do with each account', async () => await defaults.switches()),
    // DOCKER SIGN-IN (W3-3a2): one machine-wide switch, off by default. Reading it is the owner's; turning it OFF writes at once and
    // asks no passkey; turning it ON is the loosening: a paired device is asked for its passkey before anything is written, and
    // that ONE proof covers the write (Gate's judge takes a line of `accounts.yaml` only on a proof its route claimed). At the
    // machine, which has no passkey, it waits for the owner (`held_for_owner`); off Linux it is refused (`linux_only`). A ferret is refused before the body.
    'GET /v1/accounts/docker-sign-in':
      defaults === undefined
        ? unavailable('cannot read docker sign-in yet')
        : owned(
            'see whether docker sign-in is on',
            async () => (await defaults.dockerSignInView()) satisfies DockerSignInView,
          ),
    'PUT /v1/accounts/docker-sign-in':
      defaults === undefined
        ? unavailable('cannot write docker sign-in yet')
        : ((async (call: Call) => {
            ownerOnly(call, 'turn docker sign-in on or off');
            const { enabled } = await parseBody(call.request, PutDockerSignInRequestSchema);
            const now = await defaults.dockerSignInView();
            const loosens = enabled && !now.enabled && now.supported;
            const act = loosens ? openLooseningAct(call, 'turn docker sign-in on') : undefined;
            if (act !== undefined && 'refused' in act) return act.refused;
            try {
              return jsonResponse((await defaults.setDockerSignIn(enabled)) satisfies DockerSignInView);
            } catch (error) {
              if (error instanceof DockerSignInUnsupported) throw new ApiError(409, error.message, 'linux_only');
              if (error instanceof AccountDefaultsFileBroken)
                throw new ApiError(409, error.message, 'defaults_file_invalid');
              if (error instanceof AccountDefaultsNotWritten)
                throw new ApiError(409, error.message, error.outcome === 'held' ? 'held_for_owner' : 'conflict');
              return reraise(error);
            } finally {
              act?.end();
            }
          }) satisfies Handler),
    'PUT /v1/accounts/:id/switch':
      defaults === undefined
        ? unavailable('cannot write account switches yet')
        : ((async (call: Call) => {
            if (isFerretCall(call)) throw new ApiError(403, ACCOUNT_SWITCH_OWNER_ONLY, OWNER_ONLY_CODE);
            const id = pathAccountId(call);
            const { switch: value } = await parseBody(call.request, PutAccountSwitchRequestSchema);
            const now = await defaults.switches();
            // Already in effect (an account the owner marked "always use" before the switch existed): nothing changes, so no passkey.
            if (value === 'auto' && value === now.switches[id]) return jsonResponse(now satisfies AccountSwitchesView);
            try {
              // Ask first or Never that already reads so (a PAUSED rule reads Ask first) still ends the leftover rule.
              if (value === now.switches[id]) {
                await defaults.endRule(id);
                return jsonResponse((await defaults.switches()) satisfies AccountSwitchesView);
              }
              return jsonResponse((await defaults.setSwitch(id, value)) satisfies AccountSwitchesView);
            } catch (error) {
              if (error instanceof AccountSwitchUnknown) throw new ApiError(404, error.message, 'unknown_login');
              if (error instanceof AccountSwitchArchived) throw new ApiError(409, error.message, 'account_archived');
              if (error instanceof AccountSwitchNeedsRule) throw new ApiError(409, error.message, 'rule_required');
              if (error instanceof AccountDefaultsFileBroken)
                throw new ApiError(409, error.message, 'defaults_file_invalid');
              if (error instanceof AccountDefaultsNotWritten)
                throw new ApiError(409, error.message, error.outcome === 'held' ? 'held_for_owner' : 'conflict');
              return reraise(error);
            }
          }) satisfies Handler),
    'PUT /v1/accounts/:id': owned('change an account', async call => {
      const id = pathAccountId(call);
      return await accounts.putAccount(id, await parseBody(call.request, PutAccountRequestSchema));
    }),
    // A PASSWORD MADE IN THIS DAEMON (W4-1a): sealed as the account's current one, the old one kept in history. The answer is its
    // length and whether a site rule shaped it: the value never leaves the vault. A ferret is refused before the body is read.
    'POST /v1/accounts/:id/password/generate': owned('make a new password', async call => {
      const id = pathAccountId(call);
      return await accounts.generatePassword(id, await parseBody(call.request, GeneratePasswordRequestSchema));
    }),
    // WHEN EACH OLD PASSWORD WAS REPLACED and who used this one, where and when: names and times, never a value.
    'GET /v1/accounts/:id/history': owned(
      'see the history of an account',
      async call => await accounts.historyOf(pathAccountId(call)),
    ),
    // ARCHIVE (W3-1): hides the account from ferrets and the default list. Only ever narrows, so no passkey; the switch is
    // stepped down first so no path leaves it Use automatically. Unarchive returns it to Ask first and refuses if that
    // step-down cannot be written: it must never come back automatic.
    'POST /v1/accounts/:id/archive': owned('archive an account', async call => {
      const id = pathAccountId(call);
      await deps.defaults?.stepDown(id).catch(() => undefined);
      return await accounts.archive(id);
    }),
    'POST /v1/accounts/:id/unarchive': owned('unarchive an account', async call => {
      const id = pathAccountId(call);
      try {
        await deps.defaults?.stepDown(id);
      } catch (error) {
        if (error instanceof AccountDefaultsFileBroken) throw new ApiError(409, error.message, 'defaults_file_invalid');
        if (error instanceof AccountDefaultsNotWritten)
          throw new ApiError(409, error.message, error.outcome === 'held' ? 'held_for_owner' : 'conflict');
        throw error;
      }
      return await accounts.unarchive(id);
    }),
    'POST /v1/accounts/:id/rename': owned('rename an account', async call => {
      const id = pathAccountId(call);
      const { to } = await parseBody(call.request, RenameAccountRequestSchema);
      return await accounts.renameAccount(id, to);
    }),
    'DELETE /v1/accounts/:id': owned('delete an account', async call => {
      const id = pathAccountId(call);
      if (!(await accounts.removeAccount(id))) throw new ApiError(404, `there is no account ${id}`, 'unknown_login');
      return { id, removed: true };
    }),
    'POST /v1/accounts/:id/sign-ins': owned('add a sign-in', async call => {
      const id = pathAccountId(call);
      const add = await parseBody(call.request, AddSignInRequestSchema);
      await checkedRecipe(deps.recipes, add.recipe);
      const added = await accounts.addSignIn(id, add);
      return await servedSignIn(added, deps.recipes);
    }),
    'POST /v1/accounts/:id/merge': owned('merge accounts', async call => {
      const id = pathAccountId(call);
      const { from } = await parseBody(call.request, AccountPairRequestSchema);
      return await accounts.merge(id, from);
    }),
    'POST /v1/accounts/:id/apart': owned('keep accounts apart', async call => {
      const id = pathAccountId(call);
      const { from } = await parseBody(call.request, AccountPairRequestSchema);
      return await accounts.apart(id, from);
    }),
    ...factorRoutes(accounts, seeds),
  } satisfies Readonly<Record<string, Handler>>;
}

/**
 * The 2FA key routes. Every one is the OWNER's. Adding a key with no value, relabelling and removing never ask for a
 * passkey (S99); saving a SEED is staged here and committed only with a fresh `add-2fa-key` proof bound to that stage —
 * asked of every caller, the machine included: the commit never reads `governance`, an unlock or `stepUpOnActions`
 * (S88, S90, S91).
 */
function factorRoutes(accounts: AccountDirectory, seeds: TwoFactorSeedStages | undefined) {
  const noSeeds = unavailable('cannot save 2FA seeds yet');
  return {
    'POST /v1/accounts/:id/factors/seed':
      seeds === undefined
        ? noSeeds
        : owned(
            'stage a 2FA key',
            async call =>
              TwoFactorSeedStagedSchema.parse(
                await seeds.stage(
                  pathAccountId(call),
                  await parseBody(call.request, StageTwoFactorSeedRequestSchema),
                  stageCaller(call),
                ),
              ),
            201,
          ),
    // The card names no account: the app reads its stage, and the account it is for, by the stage id alone (S101).
    'GET /v1/accounts/seed-stages/:stage':
      seeds === undefined
        ? noSeeds
        : owned('read a staged 2FA key', async call =>
            TwoFactorSeedStageViewSchema.parse(await seeds.viewStage(pathStageId(call), stageCaller(call))),
          ),
    'GET /v1/accounts/:id/factors/seed/:stage':
      seeds === undefined
        ? noSeeds
        : owned('read a staged 2FA key', async call =>
            TwoFactorSeedStageViewSchema.parse(
              await seeds.view(pathAccountId(call), pathStageId(call), stageCaller(call)),
            ),
          ),
    'POST /v1/accounts/:id/factors/seed/:stage/commit':
      seeds === undefined
        ? noSeeds
        : ((async (call: Call) => {
            try {
              ownerOnly(call, 'save a 2FA key');
              const id = pathAccountId(call);
              const stage = pathStageId(call);
              // EVERY CALLER proves it: no `governance` read here, so the machine's token skips nothing. The subject
              // is today's `sha256("ferretry.add-2fa-key.v1\0" + account key + "\0" + stage)` (S90), which binds the
              // proof to the account as well as the stage; Gate's claim is typed by the stage id alone.
              const saved = await seeds.commit(
                id,
                stage,
                subject => call.claimFreshStepUp?.(STEP_UP_ACTS.addTwoFactorKey, subject as `st_${string}`) === true,
                seedSaver(call),
              );
              const answer = TwoFactorSeedSavedSchema.parse(saved);
              return jsonResponse(answer);
            } catch (error) {
              if (error instanceof TwoFactorSeedProofMissing) {
                return seedProofDemand();
              }
              const mapped = ownedFailure(error);
              throw mapped;
            }
          }) satisfies Handler),
    'POST /v1/accounts/:id/factors/seed/:stage/confirm-in-app':
      seeds === undefined
        ? noSeeds
        : owned(
            'ask the owner to save a 2FA key',
            async call => {
              const id = pathAccountId(call);
              const stage = pathStageId(call);
              const { session } = await parseBody(call.request, ConfirmTwoFactorSeedRequestSchema);
              const { agendaItemId, sessionId } = await seeds.confirmInApp(
                id,
                stage,
                session,
                askedByWords(call),
                stageCaller(call),
              );
              return TwoFactorSeedConfirmingSchema.parse({ stage, session: sessionId, agendaItemId });
            },
            201,
          ),
    'DELETE /v1/accounts/:id/factors/seed/:stage':
      seeds === undefined
        ? noSeeds
        : owned(
            'drop a staged 2FA key',
            async call => {
              const stage = pathStageId(call);
              await seeds.drop(pathAccountId(call), stage, stageCaller(call));
              return { stage, dropped: true };
            },
            200,
          ),
    'POST /v1/accounts/:id/factors': owned(
      'add a 2FA key',
      async call =>
        await accounts.addFactor(pathAccountId(call), await parseBody(call.request, AddTwoFactorKeyRequestSchema)),
      201,
    ),
    'PATCH /v1/accounts/:id/factors/:factor': owned(
      'change a 2FA key',
      async call => {
        const id = pathAccountId(call);
        const factor = pathFactorId(call);
        return await accounts.patchFactor(id, factor, await parseBody(call.request, PatchTwoFactorKeyRequestSchema));
      },
      200,
    ),
    // NEVER a passkey: removing a key only narrows what this machine can do. Its seed is swept with it (S99).
    'DELETE /v1/accounts/:id/factors/:factor': owned(
      'remove a 2FA key',
      async call => {
        const id = pathAccountId(call);
        const factor = pathFactorId(call);
        if (!(await accounts.removeFactor(id, factor)))
          throw new ApiError(404, `${id} has no 2FA key ${factor}`, TWO_FACTOR_ERROR_CODES.unknownFactor);
        return RemovedTwoFactorKeySchema.parse({ account: id, factor, removed: true });
      },
      200,
    ),
  } satisfies Readonly<Record<string, Handler>>;
}

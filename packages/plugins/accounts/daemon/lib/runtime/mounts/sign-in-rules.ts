import {
  type AccountId,
  AccountIdSchema,
  SIGN_IN_RULE_ERROR_CODES,
  SIGN_IN_RULE_INELIGIBLE_CODES,
  SIGN_IN_RULE_INELIGIBLE_WORDS,
  SIGN_IN_RULE_REFUSAL_WORDS,
  type SignInId,
  SignInIdSchema,
  SignInRuleAccountRevokedSchema,
  SignInRuleDraftSchema,
  SignInRuleEligibilitySchema,
  type SignInRuleId,
  SignInRuleIdSchema,
  SignInRuleListSchema,
  SignInRuleNarrowSchema,
  SignInRuleRevokedSchema,
  SignInRuleStageDroppedSchema,
  SignInRuleStagedSchema,
  type SignInRuleStageId,
  SignInRuleStageIdSchema,
  SignInRuleStageViewSchema,
  SignInRuleViewSchema,
} from '../../../../contract/routes/index.ts';
import type { z } from 'zod';
import { parseBody } from '../../http/body.ts';
import { ApiError, type ApiResponse, decodeParameter, jsonResponse } from '@ferretry/kernel/contract';
import type { RouteContext } from '../../http/grants.ts';
import type { MountedRoute } from '../../http/routes.ts';
import type { PasteRuleCaller } from '../../secure-copy/rules.ts';
import { AccountSwitchIsNever } from '../../account-defaults.ts';
import { SignInRuleError, SignInRuleProofMissing, type SignInRuleService } from '../../sign-in-rules/service.ts';
import { ownerActorOf } from '../../http/grants.ts';
import { refusedAccountNames, refusedPageInput } from '../../http/grants.ts';
import { refusedSecretWrite } from '../../http/grants.ts';
import {
  type StoredStepUpProof as GateStoredProof,
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
} from '@ferretry/core-gate/contract';
import { StageAccountSwitchRequestSchema, type StoredStepUpProof } from '../../../../contract/routes/index.ts';

/**
 * THE OWNER'S STANDING SIGN-IN RULE ROUTES (docs/secrets.md, "Standing sign-in rules"): read the rules, stage one,
 * approve it with a passkey, narrow it, revoke it. Since W1-12b a website sign-in's only rule is the account switch's:
 * these routes make, narrow and revoke sudo, su and doas rules (see {@link USE_THE_SWITCH}); the switch's own stage, bind and
 * commit ride the same stage routes.
 *
 * ## A FERRET NEVER MAKES, WIDENS OR READS A RULE: THREE WALLS
 *
 * 1. Every route here is `caller: 'person'`: a ferret's session credential (or the admin token naming a ferret's
 *    session, or a warden) is refused `owner_only` by the route spine before a body is read.
 * 2. The service refuses `{ kind: 'agent' }` again, on the credential class, never a header.
 * 3. A rule is committed only with the KEPT `approve-sign-in-rule` assertion whose challenge was derived from exactly
 *    the staged body (`claimStoredProof`), from every caller. The commit never reads `governance`, an unlock or
 *    `stepUpOnActions`, so the machine's own token, which holds no passkey, can never commit one.
 *
 * A rule names the owner's accounts (labels, usernames, places) and says whether the owner's own taps qualify a
 * sign-in, so every route needs `secrets.use`, as `GET /v1/accounts` does. Staging, confirming and committing LOOSEN
 * what any ferret may do unasked (Ferretry types a password into a page), so they need `secrets.configure` and
 * `browser.use` too. Those are decided BEFORE the proof is claimed, so a refusal never spends it. Dropping a stage,
 * narrowing and revoking only take away and need `secrets.use`.
 */

/** A refusal of the service, in the person's words and a code to branch on. */
function answered(error: unknown): never {
  if (error instanceof SignInRuleError) throw new ApiError(error.status, error.message, error.code);
  throw error;
}

/** A synchronous service call, its refusal answered in the person's words. */
function owned<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    return answered(error);
  }
}

const owner = (context: RouteContext): PasteRuleCaller => ({
  kind: 'owner',
  actor: ownerActorOf(context, 'makes, changes or reads standing rules'),
});

/** The stage in the path. One this daemon could never have minted is simply not waiting. */
function stageOf(context: RouteContext): SignInRuleStageId {
  const parsed = SignInRuleStageIdSchema.safeParse(context.params.get('stage') ?? '');
  if (!parsed.success)
    throw new ApiError(404, SIGN_IN_RULE_REFUSAL_WORDS.stage_not_found, SIGN_IN_RULE_ERROR_CODES.stageNotFound);
  return parsed.data;
}

function ruleOf(context: RouteContext): SignInRuleId {
  const parsed = SignInRuleIdSchema.safeParse(context.params.get('id') ?? '');
  if (!parsed.success) throw new ApiError(400, 'the rule in the path is not usable', 'bad_request');
  return parsed.data;
}

function accountOf(context: RouteContext): AccountId {
  const parsed = AccountIdSchema.safeParse(decodeParameter(context.params.get('id') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(400, 'the account name in the path is not usable', 'invalid_account_id');
  return parsed.data;
}

/** `?signIn=`: required for eligibility, optional for the list. */
function signInQuery(context: RouteContext, required: true): SignInId;
function signInQuery(context: RouteContext, required: false): SignInId | undefined;
function signInQuery(context: RouteContext, required: boolean): SignInId | undefined {
  const raw = context.request.query.get('signIn')?.[0];
  if (raw === undefined && !required) return undefined;
  const parsed = SignInIdSchema.safeParse(raw ?? '');
  if (!parsed.success) throw new ApiError(400, 'name a sign-in as ?signIn=si_…', 'bad_request');
  return parsed.data;
}

/** The extra demands of a route that names accounts and loosens what fills a page: `undefined` when allowed. */
const refusedLoosening = (context: RouteContext): ApiResponse | undefined =>
  refusedAccountNames(context, 'read the accounts a standing rule names') ??
  refusedPageInput(context, 'approve a sign-in into a page in advance');

/**
 * A PAGE SIGN-IN HAS NO RULE OF ITS OWN (W1-12b): its one automatic fill is the account switch, which the daemon builds
 * itself on `POST /v1/accounts/:id/switch/stage`. So no route here makes, lists as eligible, narrows or revokes one;
 * only sudo, su and doas rules (7 days at most, root) are made and changed by hand. Fails closed: a sign-in the daemon
 * cannot place is the engine's own refusal, never a page rule.
 */
const USE_THE_SWITCH = new ApiError(
  409,
  SIGN_IN_RULE_INELIGIBLE_WORDS['use-switch'],
  SIGN_IN_RULE_INELIGIBLE_CODES['use-switch'],
);

/** Refuses a page sign-in: the engine answers an unknown one itself (`404`). */
async function refusePageSignIn(rules: SignInRuleService, signIn: SignInId): Promise<void> {
  if ((await rules.surfaceOfSignIn(signIn).catch(answered)) === 'page') throw USE_THE_SWITCH;
}

/** The stage's optional body: no body at all reads as no choice (codes off); anything else must be the schema. */
async function stageChoice(context: RouteContext): Promise<z.output<typeof StageAccountSwitchRequestSchema>> {
  const text = await context.request.text(1_024).catch(() => {
    throw new ApiError(400, 'the request body could not be read', 'unreadable_body');
  });
  const parsed = StageAccountSwitchRequestSchema.safeParse(text.trim() === '' ? {} : safeJson(text));
  if (!parsed.success) throw new ApiError(400, 'the request body is invalid', 'invalid_request');
  return parsed.data;
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** A page rule is the switch's: by id it is not found here, as one that was never made. */
function refusePageRule(rules: SignInRuleService, id: SignInRuleId): void {
  if (rules.surfaceOfRule(id) === 'page') throw new ApiError(404, `there is no standing rule ${id}`, 'not_found');
}

/**
 * The commit's refusal without a proof: the ordinary step-up demand, naming `approve-sign-in-rule`, so the app runs the
 * ceremony for this stage and sends the commit again. The machine's own token gets it too: it proves nothing.
 */
const proofDemand = (): ApiResponse =>
  jsonResponse(
    {
      error: 'approving a standing sign-in rule needs a passkey confirmation for this one rule, from a paired device',
      code: STEP_UP_REQUIRED_CODE,
      demand: { capability: 'secrets', axis: 'configure', act: STEP_UP_ACTS.approveSignInRule },
    } satisfies StepUpRequiredBody,
    403,
  );

export function signInRuleRoutes(
  rules: SignInRuleService,
  /** Before an account's rule is staged: refuses Never, changes nothing (the Ask first entry goes at the commit, after the proof, W1-12). */
  prepareAuto: (account: AccountId) => Promise<void>,
): readonly MountedRoute[] {
  return [
    {
      // THE ACCOUNT SWITCH, TURNED ON (W1-12): the daemon builds the account's one page rule itself (nothing ticked by the
      // caller) and holds it for its one passkey, then the ordinary bind/commit below take it. Approves nothing here.
      method: 'POST',
      path: '/v1/accounts/:id/switch/stage',
      handle: async context => {
        const caller = owner(context);
        const refused = refusedLoosening(context);
        if (refused !== undefined) return refused;
        const account = accountOf(context);
        // The owner's choice of "codes made here" is part of what the one passkey covers (W1-19); none reads as off.
        const { codes } = await stageChoice(context);
        await prepareAuto(account).catch(error => {
          if (error instanceof AccountSwitchIsNever) throw new ApiError(409, error.message, 'switch_is_never');
          throw error;
        });
        return jsonResponse(
          SignInRuleStagedSchema.parse(
            await rules.stageForAccount(caller, account, undefined, codes === true).catch(answered),
          ),
          201,
        );
      },
    },
    {
      // "CODES MADE HERE" TURNED OFF (W1-19): narrows the account's switch rule to no code. No passkey: it only takes away.
      method: 'DELETE',
      path: '/v1/accounts/:id/switch/codes',
      handle: async context => {
        const caller = owner(context);
        const account = accountOf(context);
        await rules.dropSwitchCodes(caller, account).catch(answered);
        return jsonResponse({ account, codes: false });
      },
    },
    {
      method: 'GET',
      path: '/v1/sign-in-rules',
      handle: async context => {
        const names = refusedAccountNames(context, 'read the standing sign-in rules');
        if (names !== undefined) return names;
        const mayApprove = refusedLoosening(context) ?? refusedSecretWrite(context, 'approve project rule fills');
        if (context.request.query.get('projectFillRequests')?.[0] === 'true' && mayApprove !== undefined)
          return mayApprove;
        const signIn = signInQuery(context, false);
        const list = await rules.list(owner(context), signIn).catch(answered);
        return jsonResponse(
          SignInRuleListSchema.parse(
            mayApprove === undefined
              ? list
              : {
                  ...list,
                  rules: list.rules.map(rule =>
                    rule.projectFill === undefined
                      ? rule
                      : {
                          ...rule,
                          projectFill: { project: rule.projectFill.project, declined: rule.projectFill.declined },
                        },
                  ),
                },
          ),
        );
      },
    },
    {
      method: 'GET',
      path: '/v1/sign-in-rules/eligibility',
      handle: async context => {
        const names = refusedAccountNames(context, 'ask whether a sign-in can have a standing rule');
        if (names !== undefined) return names;
        const signIn = signInQuery(context, true);
        // A page sign-in is not eligible for a rule of its own: the switch is its one automatic fill.
        if ((await rules.surfaceOfSignIn(signIn).catch(answered)) === 'page')
          return jsonResponse(SignInRuleEligibilitySchema.parse({ signIn, eligible: false, because: 'use-switch' }));
        return jsonResponse(
          SignInRuleEligibilitySchema.parse(await rules.eligibility(owner(context), signIn).catch(answered)),
        );
      },
    },
    {
      // STAGE: builds the body and holds it for its passkey. Approves nothing.
      method: 'POST',
      path: '/v1/sign-in-rules/stages',
      handle: async context => {
        const caller = owner(context);
        const refused = refusedLoosening(context);
        if (refused !== undefined) return refused;
        const draft = await parseBody(context.request, SignInRuleDraftSchema);
        if (draft.projectFill !== true) await refusePageSignIn(rules, draft.signIn);
        return jsonResponse(SignInRuleStagedSchema.parse(await rules.stage(caller, draft).catch(answered)), 201);
      },
    },
    {
      method: 'GET',
      path: '/v1/sign-in-rules/stages/:stage',
      handle: async context => {
        const caller = owner(context);
        const stage = stageOf(context);
        const names = refusedAccountNames(context, 'read a staged standing rule');
        if (names !== undefined) return names;
        return jsonResponse(SignInRuleStageViewSchema.parse(owned(() => rules.viewStage(caller, stage))));
      },
    },
    {
      // A rule staged at the machine (`fy rules add`) shown in the app, for a paired device's passkey.
      method: 'POST',
      path: '/v1/sign-in-rules/stages/:stage/confirm-in-app',
      handle: async context => {
        const caller = owner(context);
        const stage = stageOf(context);
        const refused = refusedLoosening(context);
        if (refused !== undefined) return refused;
        return jsonResponse(SignInRuleStagedSchema.parse(owned(() => rules.confirmInApp(caller, stage))), 201);
      },
    },
    {
      // A paired device TAKES a machine stage to approve it with its own passkey: gated like the commit, so a device
      // that could not commit can't take the stage from the owner's phone. Asking for passkey options binds nothing.
      method: 'POST',
      path: '/v1/sign-in-rules/stages/:stage/bind',
      handle: async context => {
        const caller = owner(context);
        const stage = stageOf(context);
        const refused = refusedLoosening(context);
        if (refused !== undefined) return refused;
        return jsonResponse(SignInRuleStagedSchema.parse(await rules.bind(caller, stage).catch(answered)), 201);
      },
    },
    {
      // COMMIT: only the KEPT `approve-sign-in-rule` assertion over this stage's bytes, from every caller.
      method: 'POST',
      path: '/v1/sign-in-rules/stages/:stage/commit',
      handle: async context => {
        const caller = owner(context);
        const stage = stageOf(context);
        // Every demand that could refuse is decided first: no proof is spent on a refusal.
        const refused = refusedLoosening(context);
        if (refused !== undefined) return refused;
        try {
          // EVERY CALLER proves it: no `governance` read for the proof, so the machine's token skips nothing.
          const made = await rules.commit(caller, stage, challenge =>
            storedProofOf(context.claimStoredProof?.(STEP_UP_ACTS.approveSignInRule, stage, challenge)),
          );
          return jsonResponse(SignInRuleViewSchema.parse(made), 201);
        } catch (error) {
          if (error instanceof SignInRuleProofMissing) return proofDemand();
          return answered(error);
        }
      },
    },
    {
      method: 'DELETE',
      path: '/v1/sign-in-rules/stages/:stage',
      handle: async context => {
        const caller = owner(context);
        const stage = stageOf(context);
        owned(() => rules.drop(caller, stage));
        return jsonResponse(SignInRuleStageDroppedSchema.parse({ stage, dropped: true }));
      },
    },
    {
      // NARROW: drop the code, end earlier, lower the cap. No passkey: it only takes away.
      method: 'POST',
      path: '/v1/sign-in-rules/:id/narrow',
      handle: async context => {
        const caller = owner(context);
        const id = ruleOf(context);
        const names = refusedAccountNames(context, 'narrow a standing sign-in rule');
        if (names !== undefined) return names;
        refusePageRule(rules, id);
        const narrow = await parseBody(context.request, SignInRuleNarrowSchema);
        return jsonResponse(SignInRuleViewSchema.parse(await rules.narrow(caller, id, narrow).catch(answered)));
      },
    },
    {
      // REVOKE: one tap, no passkey.
      method: 'DELETE',
      path: '/v1/sign-in-rules/:id',
      handle: async context => {
        const caller = owner(context);
        const id = ruleOf(context);
        refusePageRule(rules, id);
        await rules.revoke(caller, id).catch(answered);
        return jsonResponse(SignInRuleRevokedSchema.parse({ id, revoked: true }));
      },
    },
    {
      // REVOKE every rule of one account, one tap, no passkey.
      method: 'POST',
      path: '/v1/accounts/:id/sign-in-rules/revoke',
      handle: async context => {
        const caller = owner(context);
        const account = accountOf(context);
        const { revoked } = await rules.revokeAccount(caller, account, 'terminal').catch(answered);
        return jsonResponse(SignInRuleAccountRevokedSchema.parse({ account, revoked }));
      },
    },
  ];
}

/**
 * Gate's kept proof as a rule stores it: both name the approving device `deviceId` (today's field), so the rule's
 * signed body (`approvedBy.deviceId`) and the bytes a rule was approved over never change.
 */
function storedProofOf(proof: GateStoredProof | undefined): StoredStepUpProof | undefined {
  return proof === undefined ? undefined : { ...proof };
}

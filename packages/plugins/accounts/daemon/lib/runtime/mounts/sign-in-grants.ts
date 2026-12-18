import { STEP_UP_ACTS, STEP_UP_REQUIRED_CODE, type StepUpRequiredBody } from '@ferretry/core-gate/contract';
import { ApiError, type ApiResponse, jsonResponse } from '@ferretry/kernel/contract';
import {
  AnswerSignInGrantRequestSchema,
  type SignInGrantAnswer,
  SignInGrantAnswerSchema,
  type SignInGrantList,
  SignInGrantListSchema,
} from '../../../../contract/routes/index.ts';
import type { SignInApprovalStrength } from '../../../../contract/sign-in-strength.ts';
import { parseBody } from '../../http/body.ts';
import { ownerActorOf, type RouteContext } from '../../http/grants.ts';
import type { MountedRoute } from '../../http/routes.ts';
import type { JustInTimeAnswer, JustInTimeGrants } from '../../just-in-time/service.ts';

/**
 * THE OWNER'S ROUTES FOR THE JUST-IN-TIME GRANT (W1-9, docs/input-requests.md "The just-in-time grant"): read the cards the
 * Requests modal draws, and answer one. Both are `secrets.use` person routes: a ferret's credential is refused `owner_only`
 * before anything is read, and a card names accounts, so a caller without the secrets permission sees none.
 *
 * - THE YES IS BOUND TO THE CARD THE OWNER SAW: the body carries the ask, the revision and the sign-ins it listed, and
 *   {@link JustInTimeGrants.answer} grants only while that same card stands. A moved card answers `changed`.
 * - THE PASSKEY IS CHECKED HERE, NOT THERE. At strength `passkey` a yes from a governed caller claims one fresh
 *   `approve-sign-in-grant` proof, and only once the card is known to be the one the owner saw, so a stale yes spends
 *   nothing. The owner at the machine (the ungoverned admin token) is the check itself, as for `approve-connector`.
 *   A caller that cannot say whether it is governed is treated as governed.
 * - There is no route that grants without the owner: no ferret, tool or CLI verb reaches `answer`.
 */

const stepUpDemand = (): ApiResponse =>
  jsonResponse(
    {
      error: 'giving a ferret this sign-in needs a passkey confirmation for it, from this device',
      code: STEP_UP_REQUIRED_CODE,
      demand: { capability: 'secrets', axis: 'use', act: STEP_UP_ACTS.approveSignInGrant },
    } satisfies StepUpRequiredBody,
    403,
  );

function answerBody(answer: Exclude<JustInTimeAnswer, { kind: 'passkey-needed' }>): SignInGrantAnswer {
  switch (answer.kind) {
    case 'granted':
      return { kind: 'granted', expiresAt: new Date(answer.grant.expiresAt).toISOString() };
    case 'declined':
      return { kind: 'declined' };
    case 'changed':
      return { kind: 'changed' };
    case 'no-card':
      return { kind: 'no-card' };
  }
}

export function signInGrantRoutes(
  grants: JustInTimeGrants,
  strength: () => SignInApprovalStrength,
): readonly MountedRoute[] {
  return [
    {
      method: 'GET',
      path: '/v1/sign-in-grants',
      handle: async (context: RouteContext): Promise<ApiResponse> => {
        ownerActorOf(context, 'sees a sign-in request');
        const way = strength() === 'passkey' ? 'passkey' : 'app';
        const cards = (await grants.cards()).map(card => ({
          ask: card.ask,
          revision: card.revision,
          ferret: card.ferret,
          profile: card.profile,
          root: card.root,
          strength: way,
          raisedAt: card.raisedAt,
          steps: card.nodes.map(node => ({ signIn: node.signIn, account: node.account, place: node.place })),
          forms: [],
        }));
        const body: SignInGrantList = SignInGrantListSchema.parse({ cards });
        return jsonResponse(body);
      },
    },
    {
      method: 'POST',
      path: '/v1/sign-in-grants/:ask/answer',
      handle: async (context: RouteContext): Promise<ApiResponse> => {
        ownerActorOf(context, 'answers a sign-in request');
        const body = await parseBody(context.request, AnswerSignInGrantRequestSchema);
        if (context.params.get('ask') !== body.ask)
          throw new ApiError(400, 'the request in the path is not the one answered', 'bad_request');
        // Claimed lazily: only a yes to the card the owner saw, at passkey strength, spends the proof.
        const proven = (): boolean =>
          context.governance?.governed === false ||
          context.claimFreshStepUp?.(STEP_UP_ACTS.approveSignInGrant) === true;
        const answer = await grants.answer(
          { ferret: body.ferret, profile: body.profile, root: body.root },
          { ask: body.ask, revision: body.revision, covers: body.covers },
          body.yes,
          proven,
        );
        if (answer.kind === 'passkey-needed') return stepUpDemand();
        return jsonResponse(SignInGrantAnswerSchema.parse(answerBody(answer)));
      },
    },
  ];
}

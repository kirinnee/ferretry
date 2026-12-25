import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import type { ToolHandler, ToolResult } from '@ferretry/kernel/manifest';
import { AccountProposeCallSchema, type LoginRecipeProposed, type SignInId } from '../../contract/routes/index.ts';
import { LoginEntryError } from './accounts.ts';
import { type IdentityLinkFiled, IdentityLinkError } from './identity-links.ts';
import { type RecipeOutcome, RecipeRefusedError, RecipeValueError } from './secrets/login-recipes.ts';
import { SecureCopyError } from './secure-copy/errors.ts';
import { ASK_REFERENCE_SIGIL } from '@ferretry/core-asks/contract/v2';
import { type OwnerReachView, ownerReachRefusal } from '@ferretry/core-vault/contract';

/**
 * THE AGENT'S ASKING TOOL: `account_propose` (a recipe for a sign-in and/or the browser identity it lives in). It only ASKS: it
 * raises a card for the owner and changes nothing the owner has not allowed, so a ferret can widen nothing through it. The services behind them own
 * the caps, the value checks and the audit lines; this file is the call's door.
 *
 * A call is a FERRET's own: a call with no ferret behind it (a person's route) is refused, because a card is raised on a
 * ferret's agenda and a person has none. Every refusal is a sentence the agent can act on, and an error that is not one
 * of ours is a fixed sentence, never its message (a thrown error can quote what a page or a program said). Every word
 * that leaves goes through the vault redactor.
 */
export interface ProposalToolDeps {
  /** Files a recipe proposal on one sign-in (the recipe policy: no value, one card, owner approval). */
  readonly recipes: {
    propose(
      sessionId: string,
      target: { readonly signIn: SignInId },
      recipe: string,
      why: string,
      hosts?: readonly string[],
      steps?: undefined,
      beforeFiling?: (outcome: RecipeOutcome) => Promise<void>,
    ): Promise<LoginRecipeProposed & { readonly signIn: SignInId }>;
  };
  /** Holds "S lives in I" for the owner's decision: a pending proposal, never an edge of the graph. */
  readonly links?: {
    propose(ask: {
      readonly signIn: SignInId;
      readonly identity: string;
      readonly why: string;
    }): Promise<IdentityLinkFiled>;
  };
  /**
   * Asks' one rule: may this ferret reach the owner ITSELF? A recipe proposal is a ferret's own ask (it raises a card), so a ferret that
   * works by itself is refused with its lead's command. Required, so no wiring leaves the door open; no answer refuses.
   */
  readonly ownerReach: (ferret: string) => Promise<OwnerReachView | undefined>;
  /** Ferretry's own item for a ferret with nobody above it: the ask in words, never a value. */
  readonly passToOwner?: (ferret: string, question: string) => Promise<unknown>;
  /** The vault redactor, over every sentence on its way out. */
  readonly redact: (text: string) => Promise<string>;
}

const NOT_AN_AGENT = 'Only an agent asks the owner this way: a person can make the change themselves.';
const FAILED = 'The owner could not be asked right now; nothing was changed.';
const RECIPE_FAILED = 'The recipe could not be filed right now; try again later.';

const IDENTITY_FAILED = 'The browser identity could not be proposed right now; try again later.';

/** What a "lives in" proposal says it did: held for the owner, or already known to the graph. */
const identityWords = (signIn: SignInId, identity: string, kept: IdentityLinkFiled): string =>
  kept === 'known'
    ? `[${signIn}] is already known to live in browser identity '${identity}'.`
    : `Proposed that [${signIn}] lives in browser identity '${identity}'; saved for the owner to decide later. You do not need to wait.`;

/** What a recipe proposal says it did, in words: updated at once (the owner's own switch for that sign-in) or waiting. */
const recipeWords = (proposed: LoginRecipeProposed & { readonly signIn: SignInId }): string => {
  const where = `${proposed.login} [${proposed.signIn}]`;
  return proposed.state === 'applied'
    ? `The recipe of ${where} was updated (the owner allows that for this sign-in).`
    : `Proposed a recipe for ${where}${proposed.agendaItemId === undefined ? '' : ` (${ASK_REFERENCE_SIGIL}${proposed.agendaItemId})`}; the owner approves or declines it. You do not need to wait.`;
};

/** One refused sentence, or the fixed one when the error is not one of the services' own. */
const refusalWords = (error: unknown, fallback: string): string => {
  if (
    error instanceof LoginEntryError ||
    error instanceof RecipeValueError ||
    error instanceof RecipeRefusedError ||
    error instanceof IdentityLinkError ||
    error instanceof SecureCopyError
  )
    return error.message;
  return fallback;
};

export function proposalTools(deps: ProposalToolDeps): {
  readonly account_propose: ToolHandler;
} {
  const say = async (text: string, isError: boolean, data?: unknown): Promise<ToolResult> => {
    let words: string;
    try {
      words = await deps.redact(text);
    } catch {
      // Nothing can mask the words, so none of them is said: even a success is told as the fixed refusal.
      return { text: FAILED, isError: true };
    }
    return {
      text: words,
      ...(isError ? { isError: true } : {}),
      ...(data === undefined ? {} : { data: JSON.parse(JSON.stringify(data)) }),
    };
  };

  /** Runs one tool as a ferret's call; every refusal is a sentence, and nothing else leaves as an error. */
  const guarded =
    (work: (ferret: string, input: unknown) => Promise<ToolResult>): ToolHandler =>
    async (call, input) => {
      const ferret = isFerretCall(call) ? ferretOf(call) : undefined;
      if (ferret === undefined) return await say(NOT_AN_AGENT, true);
      try {
        return await work(ferret, input ?? {});
      } catch (error) {
        return await say(refusalWords(error, FAILED), true);
      }
    };

  const account_propose = guarded(async (ferret, input) => {
    const parsed = AccountProposeCallSchema.safeParse({ tool: 'account.propose', ...(input as object) });
    if (!parsed.success) {
      // A failed `safeParse` always carries at least one issue.
      const issue = parsed.error.issues[0] as (typeof parsed.error.issues)[number];
      return await say(`${issue.path.length === 0 ? '' : `${issue.path.join('.')}: `}${issue.message}`, true);
    }
    const call = parsed.data;
    // Only a recipe that ASKS raises a card, so only that is a door: a "lives in" proposal alone is filed with no card, and a recipe the owner's
    // own switch applies is applied as ever. The check runs once the sign-in is known, before anything is filed.
    const askingTheOwner = async (outcome: RecipeOutcome): Promise<void> => {
      if (outcome === 'applies') return;
      const refusal = await ownerReachRefusal(
        await deps.ownerReach(ferret).catch(() => undefined),
        {
          lead: `I propose a new sign-in recipe for ${call.signIn} and need the owner to approve it. Why: ${call.why}`,
        },
        async question => await deps.passToOwner?.(ferret, question),
      );
      if (refusal !== undefined) throw new RecipeRefusedError(refusal);
    };
    let filed: LoginRecipeProposed | undefined;
    let words = '';
    if (call.recipe !== undefined) {
      let proposed: LoginRecipeProposed & { readonly signIn: SignInId };
      try {
        proposed = await deps.recipes.propose(
          ferret,
          { signIn: call.signIn },
          call.recipe,
          call.why,
          call.hosts,
          undefined,
          askingTheOwner,
        );
      } catch (error) {
        return await say(refusalWords(error, RECIPE_FAILED), true);
      }
      const { signIn: _signIn, ...recipe } = proposed;
      filed = recipe;
      words = recipeWords(proposed);
    }
    if (call.identity !== undefined) {
      if (deps.links === undefined) return await say(FAILED, true);
      let kept: IdentityLinkFiled;
      try {
        kept = await deps.links.propose({ signIn: call.signIn, identity: call.identity, why: call.why });
      } catch (error) {
        return await say(refusalWords(error, IDENTITY_FAILED), true);
      }
      words = [words, identityWords(call.signIn, call.identity, kept)].filter(word => word !== '').join(' ');
    }
    return await say(words, false, { recipe: filed });
  });

  return { account_propose };
}

/**
 * THE `accounts` ASKS (AsksApi v2): every question Accounts puts to the owner is an ask raised by the DAEMON only, under a
 * raise key `accounts.<kind>:<ids>` (contract/sign-in-approval-keys.ts) that names an id and never an account or a value.
 *
 * Today these were agenda cards with a daemon-only ref (`taskPlan`, `signInRuleSuggestion`, a recipe proposal's
 * `task`); `packages/daemon/src/lib/{task-plans,sign-in-rules}/agenda-adapter.ts` and `RecipeAgendaAdapter` raised them.
 * Here the same three ports are answered through `AsksApiV2`, so:
 *
 * - a ferret can never raise one: every raise here is `raisedBy: 'daemon'`, and the key namespace is this plugin's;
 * - THE ASK APPROVES NOTHING. Asks' generic answer is owner-only and is never read as an approval here: a plan is
 *   approved on its own routes (ticks and a passkey), a rule suggestion only opens the create sheet with nothing ticked,
 *   and a recipe proposal is approved only by the owner-only proposal route (I140).
 */
import { createHash } from 'node:crypto';
import {
  AskConflictError,
  AskIdSchema,
  type AsksApiV2,
  type CloseReason,
  RaiseKeySchema,
  SweepLine,
  closeRequest,
  oneOffProducerKey,
  openRequests,
} from '@ferretry/core-asks/contract/v2';
import { signInApprovalKey } from '../../../contract/index.ts';
import { LoginRecipeProposalIdSchema, PhoneApprovalIdSchema, SignInIdSchema } from '../../../contract/routes/index.ts';
import type { PhoneApprovalAsksPort, PhoneApprovalCard, PhoneApprovalClose } from '../phone-approval/ports.ts';
import type { RecipeAgendaPort } from '../secrets/login-recipes.ts';
import type { SignInRuleSuggestionAgendaPort, SignInRuleSuggestionCard } from '../sign-in-rules/suggestions.ts';
import { TASK_PLAN_RESTART_NOTE, type TaskPlanAgendaPort, type TaskPlanCard } from '../task-plans/service.ts';

/** One raise: the daemon's words only; the ferret this ask is about, so its sitrep shows it. */
interface Raise {
  /** The ask's raise key (`accounts.<kind>:<ids>`): one ask per key, however often it is raised. */
  readonly key: string;
  readonly kind: 'permission' | 'task' | 'notice';
  readonly subject: string;
  readonly why?: string;
  readonly context: string;
  readonly howToResolve: string;
}

/** Asks' refusals come back as words, never thrown into the service. `ferret` is the one the ask is about (ids are machine-wide, so closing never needs it). */
type Raised = { ok: true; id: string; ferret: string } | { ok: false; message: string };

/** The id of one raise: a retry (a restart, a second look) is the same request, however long its key. */
const raiseRequestId = (key: string): string =>
  `accounts.raise:${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;

/** The raise and close every adapter below shares. */
export class SignInApprovalAsks {
  /** Drawn when this is built, before it raises anything: a restart sweep closes only what existed then, never a request made since. */
  readonly #line: SweepLine;

  constructor(private readonly asks: Pick<AsksApiV2, 'raise' | 'close' | 'find' | 'show' | 'oneOff'>) {
    this.#line = new SweepLine(asks);
  }

  /**
   * Raises the ask. A ONE-OFF request (a sign-in: its approval, its plan) also gets its own small topic and agenda, made once per
   * key, so the owner's Topics hold it like any other work and it is pruned when it ends; the ask itself is unchanged and a failure to
   * make the topic never fails it. `after` is what the agenda says happens next.
   */
  async raise(ferret: string, raise: Raise, oneOff?: { readonly after: string }): Promise<Raised> {
    const raised = await this.#raise(ferret, raise);
    if (raised.ok && oneOff !== undefined)
      await this.asks
        .oneOff?.({
          key: raise.key,
          title: raise.subject,
          premise: raise.why ?? raise.subject,
          context: raise.context,
          after: oneOff.after,
        })
        .catch(() => undefined);
    return raised;
  }

  /**
   * Ends a one-off request wherever it is still open, from either of its ids: the ask and its agenda are each found by the request's
   * own key, so a request whose notice was dismissed, or whose agenda closed first, still finishes closing. Total.
   */
  async closeRequest(id: string, reason: CloseReason, note: string): Promise<void> {
    const parsed = AskIdSchema.safeParse(id);
    const raiseKey = parsed.success ? (await this.asks.show(parsed.data).catch(() => undefined))?.raiseKey : undefined;
    await this.close(id, reason, note);
    const key = oneOffProducerKey(raiseKey) ?? raiseKey;
    if (parsed.success && key !== undefined)
      await closeRequest(this.asks, key, { reason, note }, `accounts.close:${parsed.data}:${reason}`);
  }

  /**
   * The requests of one kind this plugin still has open, found by the start of their keys (an ask or its agenda, one entry each): the
   * ones that existed before this was built. A request raised since is a live one, and is not listed.
   */
  async openRequests(
    prefix: string,
    kinds: Parameters<typeof openRequests>[2],
  ): Promise<readonly { readonly ferret: string; readonly id: string }[]> {
    return (await openRequests(this.asks, prefix, kinds, await this.#line.cutoff())).map(({ ferret, id }) => ({
      ferret,
      id,
    }));
  }

  async #raise(ferret: string, raise: Raise): Promise<Raised> {
    const key = RaiseKeySchema.safeParse(raise.key);
    if (!key.success) return { ok: false, message: 'this approval has no id an ask can name' };
    try {
      const id = await this.asks.raise(
        {
          kind: raise.kind,
          title: raise.subject,
          why: raise.why ?? raise.subject,
          context: raise.context,
          howToResolve: raise.howToResolve,
          about: { kind: 'ferret', ref: ferret },
          from: ferret,
          raisedBy: 'daemon',
        },
        { requestId: raiseRequestId(key.data), raiseKey: key.data },
      );
      return { ok: true, id, ferret };
    } catch (error) {
      // The same key raised again with other words is the same ask: the key names it for life.
      if (error instanceof AskConflictError) {
        const found = await this.asks
          .find({ key: key.data, state: ['open', 'answered', 'dismissed', 'archived'], limit: 1 })
          .catch(() => undefined);
        const row = found?.rows[0];
        if (row !== undefined) return { ok: true, id: row.id, ferret };
      }
      return { ok: false, message: error instanceof Error ? error.message : 'the ask could not be raised' };
    }
  }

  /** Closes one ask with the daemon's closing words as its note. A closed ask closes again as a no-op; a gone one is ignored. */
  async close(id: string, reason: CloseReason, note?: string): Promise<void> {
    const parsed = AskIdSchema.safeParse(id);
    if (!parsed.success) return;
    await this.asks
      .close(
        parsed.data,
        { reason, ...(note === undefined || note === '' ? {} : { note }) },
        { requestId: `accounts.close:${parsed.data}:${reason}` },
      )
      .catch(() => undefined);
  }
}

/** The words a plan's request closes with when the plan ended by time, or did not survive a restart (what picks its close reason). */
const TASK_PLAN_EXPIRED = 'The sign-in plan expired.';
const TASK_PLAN_KEY_PREFIX = 'accounts.task-plan:';

/** A task plan's ask: the daemon words the ask and every line; the ferret's reason rides in the context. */
export class TaskPlanAsksAdapter implements TaskPlanAgendaPort {
  constructor(private readonly asks: SignInApprovalAsks) {}

  async raise(sessionId: string, card: TaskPlanCard): Promise<Raised> {
    // One ask per plan, under the plan's own key: its paste lines are answered on the plan, never a second ask. A sign-in plan is
    // a one-off request: it also gets its own small topic and agenda, closed with the plan.
    return await this.asks.raise(
      sessionId,
      {
        key: signInApprovalKey({ kind: 'task-plan', planId: card.planId }),
        kind: 'permission',
        subject: card.ask,
        context: card.context,
        howToResolve: card.howToResolve,
      },
      { after: 'Nothing happens until you answer the plan; Ferretry closes this when the plan ends.' },
    );
  }

  async close(_sessionId: string, id: string, note: string): Promise<void> {
    await this.asks.closeRequest(
      id,
      note === TASK_PLAN_EXPIRED ? 'expired' : note === TASK_PLAN_RESTART_NOTE ? 'source-gone' : 'withdrawn',
      note,
    );
  }

  /** The plans' requests still open: plans live in memory, so after a restart every one of them has ended. */
  async open(): Promise<readonly { readonly ferret: string; readonly id: string }[]> {
    return await this.asks.openRequests(TASK_PLAN_KEY_PREFIX, ['permission']);
  }
}

/** A ferret's standing-rule suggestion: opens the owner's create sheet with nothing ticked; the daemon closes it. */
export class SignInRuleSuggestionAsksAdapter implements SignInRuleSuggestionAgendaPort {
  constructor(private readonly asks: SignInApprovalAsks) {}

  async raise(sessionId: string, card: SignInRuleSuggestionCard): Promise<Raised> {
    return await this.asks.raise(sessionId, {
      key: signInApprovalKey({ kind: 'rule-suggestion', suggestion: card.suggestionId }),
      kind: 'permission',
      subject: card.ask,
      context: card.context,
      howToResolve: card.howToResolve,
    });
  }

  async close(_sessionId: string, id: string, note: string): Promise<void> {
    await this.asks.close(id, 'expired', note);
  }
}

/** A ferret's recipe proposal: names the place and the sign-in's id, never the account; approving is the owner route. */
export class RecipeAsksAdapter implements RecipeAgendaPort {
  constructor(private readonly asks: SignInApprovalAsks) {}

  async raise(
    sessionId: string,
    card: {
      readonly sourceRef: string;
      readonly signIn: string;
      readonly subject: string;
      readonly context: string;
      readonly howToResolve: string;
    },
  ): Promise<Raised> {
    const signIn = SignInIdSchema.safeParse(card.signIn);
    const proposal = LoginRecipeProposalIdSchema.safeParse(card.sourceRef);
    if (!signIn.success || !proposal.success) return { ok: false, message: 'this proposal has no id an ask can name' };
    return await this.asks.raise(sessionId, {
      key: signInApprovalKey({ kind: 'recipe-proposal', signIn: signIn.data, proposal: proposal.data }),
      kind: 'task',
      subject: card.subject,
      context: card.context,
      howToResolve: card.howToResolve,
    });
  }

  async close(_sessionId: string, id: string, note: string): Promise<void> {
    await this.asks.close(id, note === 'Replaced by a newer recipe proposal.' ? 'superseded' : 'withdrawn', note);
  }
}

/** The words a phone card closes with, by why it closed (v2 takes a reason and a note, not v1's "answered"). */
const PHONE_CLOSE: Readonly<Record<PhoneApprovalClose, { readonly reason: CloseReason; readonly note: string }>> = {
  answered: { reason: 'withdrawn', note: 'The sign-in went through.' },
  expired: { reason: 'expired', note: 'The approval ran out of time.' },
  withdrawn: { reason: 'withdrawn', note: 'The approval ended.' },
  'source-gone': { reason: 'source-gone', note: 'The approval did not survive a restart.' },
};

/** Where the phone cards raised under this plugin's key namespace are found again. */
const PHONE_APPROVAL_KEY_PREFIX = 'accounts.phone-approval:';

/**
 * An approve-on-phone card (docs/input-requests.md, "Approve on your phone"): a notice carrying the approval's key,
 * worded by the daemon from what it observed. THE ASK APPROVES NOTHING and the generic answer is never read as an
 * approval: the owner's only act is "Not me" on the approval's own route, and the sign-in finishes on the phone. Its
 * words name the place only, never the account or the number (agenda text is every ferret's to read; I198).
 */
export class PhoneApprovalAsksAdapter implements PhoneApprovalAsksPort {
  private readonly base: SignInApprovalAsks;

  constructor(asks: Pick<AsksApiV2, 'raise' | 'close' | 'find' | 'show' | 'oneOff'>) {
    this.base = new SignInApprovalAsks(asks);
  }

  async raise(ferret: string, card: PhoneApprovalCard): Promise<Raised> {
    const id = PhoneApprovalIdSchema.safeParse(card.approvalId);
    if (!id.success) return { ok: false, message: 'this approval has no id an ask can name' };
    const key = signInApprovalKey({ kind: 'phone-approval', id: id.data });
    return await this.base.raise(
      ferret,
      {
        key,
        kind: 'notice',
        subject: card.subject,
        why: card.why,
        context: card.context,
        howToResolve: card.howToResolve,
      },
      { after: 'Nothing happens until you approve on your phone; Ferretry closes this when the approval ends.' },
    );
  }

  async close(_ferret: string, id: string, reason: PhoneApprovalClose): Promise<void> {
    const words = PHONE_CLOSE[reason];
    await this.base.closeRequest(id, words.reason, words.note);
  }

  /**
   * The approvals still presented: no approval outlives a restart, so each is closed at start. They are found by the key of the
   * approval (`accounts.phone-approval:`) on the notice AND on its one-off agenda, so one whose notice the owner dismissed, or whose
   * agenda closed first, is still found by the half that is left.
   */
  async open(): Promise<readonly { readonly ferret: string; readonly id: string }[]> {
    return await this.base.openRequests(PHONE_APPROVAL_KEY_PREFIX, ['notice']);
  }
}

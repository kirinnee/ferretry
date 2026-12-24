/**
 * THE `accounts` ASKS (AsksApi v2): every question Accounts puts to the owner is an ask raised by the DAEMON only, under a
 * raise key `accounts.<kind>:<ids>` (contract/sign-in-approval-keys.ts) that names an id and never an account or a value.
 *
 * Today these were agenda cards with a daemon-only ref (a recipe proposal's
 * `task`); `RecipeAgendaAdapter` raised them.
 * Here the same ports are answered through `AsksApiV2`, so:
 *
 * - a ferret can never raise one: every raise here is `raisedBy: 'daemon'`, and the key namespace is this plugin's;
 * - THE ASK APPROVES NOTHING. Asks' generic answer is owner-only and is never read as an approval here: a
 *   recipe proposal is approved only by the owner-only proposal route (I140).
 */
import { createHash } from 'node:crypto';
import {
  AskConflictError,
  AskIdSchema,
  type AsksApiV2,
  type CloseReason,
  RaiseKeySchema,
  RequestLine,
  closeRequest,
  ferretInTitle,
  oneOffProducerKey,
  sweepRequests,
} from '@ferretry/core-asks/contract/v2';
import { signInApprovalKey } from '../../../contract/index.ts';
import {
  LoginRecipeProposalIdSchema,
  type PasswordChangeId,
  PhoneApprovalIdSchema,
  SignInIdSchema,
} from '../../../contract/routes/index.ts';
import { DeviceCodeIdSchema } from '../../../contract/wire.ts';
import type { DeviceCodeAskCard } from '../device-codes/service.ts';
import type { JustInTimeAsksPort, JustInTimeCard } from '../just-in-time/service.ts';
import type { PhoneApprovalAsksPort, PhoneApprovalCard, PhoneApprovalClose } from '../phone-approval/ports.ts';
import type { RecipeAgendaPort } from '../secrets/login-recipes.ts';
import type { SignInStopAskCard, SignInStopAsksPort } from '../sign-in-stop/service.ts';

/**
 * One raise: the daemon's words only; the ferret this ask is about, so its sitrep shows it.
 *
 * THE WORDS, for the owner: the title says who and what (at most 50 characters), `why` is ONE sentence of at most 160 that says
 * what a yes does, and everything else is `context`, one point per line. A site, account or server a yes is about is in `why`
 * (cut at a word when long) AND whole in the first line of `context`, so a cut name is never all the owner has to go on.
 */
interface Raise {
  /** The ask's raise key (`accounts.<kind>:<ids>`): one ask per key, however often it is raised. */
  readonly key: string;
  readonly kind: 'permission' | 'task' | 'notice';
  /** A title of its own, when no ferret does the asking ("Link a saved sign-in again?"). */
  readonly subject?: string;
  /** What the ferret wants, to follow its name in the title ("needs your OK to sign in"): the title is `Willow needs your OK to sign in`. */
  readonly ferretDoes?: string;
  /** The ferret's name when the caller already holds it; otherwise it is looked up. */
  readonly ferretName?: string;
  readonly why: string;
  readonly context: string;
  readonly howToResolve: string;
  /**
   * Keep ONE ask current under the key: while it is open a raise re-words it in place, and once it closed a raise makes a
   * NEW ask (a task, as Asks allows only a notice or a task to stand). Without it the key names its ask for life.
   */
  readonly standing?: true;
  /** When the standing ask was first opened, so a card raised after its predecessor closed is a NEW request, never a replay. */
  readonly episode?: string;
}

/** Asks' refusals come back as words, never thrown into the service. `ferret` is the one the ask is about (ids are machine-wide, so closing never needs it). */
type Raised = { ok: true; id: string; ferret: string } | { ok: false; message: string };

/** The id of one raise: a retry (a restart, a second look) is the same request, however long its key. */
const raiseRequestId = (key: string, wording = ''): string =>
  `accounts.raise:${createHash('sha256').update(key).update('\0').update(wording).digest('hex').slice(0, 24)}`;

/** The raise and close every adapter below shares. */
export class SignInApprovalAsks {
  /**
   * One queue per one-off request key: its raise, its end and a restart's sweep of it run one at a time, and the sweep closes only a key
   * no plan or approval holds (and this process has not raised and left open), asked when its turn comes.
   */
  readonly #line = new RequestLine({ holdsRaises: true });

  constructor(
    private readonly asks: Pick<AsksApiV2, 'raise' | 'close' | 'find' | 'show' | 'oneOff'>,
    /** The ferret's name for a title. Total: none known is `A ferret`. */
    private readonly nameOf: (ferret: string) => Promise<string | undefined> = async () => undefined,
  ) {}

  /** The title of a raise: its own, or the ferret's callsign and what it wants. */
  async #titleOf(ferret: string, raise: Raise): Promise<string> {
    if (raise.subject !== undefined) return raise.subject;
    const name = raise.ferretName ?? (await this.nameOf(ferret).catch(() => undefined));
    return `${ferretInTitle(name)} ${raise.ferretDoes ?? 'needs you'}`;
  }

  /**
   * Raises the ask. A ONE-OFF request (a sign-in: its approval, its plan) also gets its own small topic and agenda, made once per
   * key, so the owner's Topics hold it like any other work and it is pruned when it ends; the ask itself is unchanged and a failure to
   * make the topic never fails it. `after` is what the agenda says happens next; `context` its own words, where the ask's do not fit it.
   */
  async raise(
    ferret: string,
    raise: Raise,
    oneOff?: { readonly after: string; readonly context?: string },
  ): Promise<Raised> {
    if (oneOff === undefined) return await this.#raise(ferret, raise);
    return await this.#line.raise(
      raise.key,
      async () => {
        const title = await this.#titleOf(ferret, raise);
        const raised = await this.#raise(ferret, raise, title);
        if (raised.ok)
          await this.asks
            .oneOff?.({
              key: raise.key,
              title,
              premise: raise.why,
              context: oneOff.context ?? raise.context,
              after: oneOff.after,
            })
            .catch(() => undefined);
        return raised;
      },
      raised => raised.ok,
    );
  }

  /**
   * Ends a one-off request wherever it is still open, from either of its ids: the ask and its agenda are each found by the request's
   * own key, so a request whose notice was dismissed, or whose agenda closed first, still finishes closing. Total.
   */
  async closeRequest(id: string, reason: CloseReason, note: string): Promise<void> {
    const parsed = AskIdSchema.safeParse(id);
    const raiseKey = parsed.success ? (await this.asks.show(parsed.data).catch(() => undefined))?.raiseKey : undefined;
    const key = oneOffProducerKey(raiseKey) ?? raiseKey;
    if (!parsed.success || key === undefined) return await this.close(id, reason, note);
    // The end runs in the request's own queue, so it never overtakes the raise that made the request.
    await this.#line.end(key, async () => {
      await this.close(id, reason, note);
      await closeRequest(this.asks, key, { reason, note }, `accounts.close:${parsed.data}:${reason}`);
    });
  }

  /**
   * A restart's close of the requests of one kind this plugin still has open, found by the start of their keys (an ask or its agenda,
   * one entry each). Each is closed in its own key's queue and only when `live` (what the producer holds, by the id in the key after
   * `prefix`) says it is not live when its turn comes: a request raised or proposed since the listing is never closed.
   */
  async sweep(
    prefix: string,
    kinds: Parameters<typeof sweepRequests>[3],
    live: (id: string) => Promise<boolean> | boolean,
    close: { readonly reason: CloseReason; readonly note: string },
  ): Promise<void> {
    await sweepRequests(
      this.asks,
      this.#line,
      prefix,
      kinds,
      async request => await live(request.key.slice(prefix.length)),
      close,
      request => `accounts.sweep:${request.id}`,
    );
  }

  async #raise(ferret: string, raise: Raise, named?: string): Promise<Raised> {
    const key = RaiseKeySchema.safeParse(raise.key);
    if (!key.success) return { ok: false, message: 'this approval has no id an ask can name' };
    try {
      const title = named ?? (await this.#titleOf(ferret, raise));
      const id = await this.asks.raise(
        {
          kind: raise.kind,
          title,
          why: raise.why,
          context: raise.context,
          howToResolve: raise.howToResolve,
          about: { kind: 'ferret', ref: ferret },
          from: ferret,
          raisedBy: 'daemon',
        },
        {
          // A standing re-raise IS a new request when its words changed, so the wording rides in the id.
          requestId: raiseRequestId(
            key.data,
            raise.standing === true ? `${raise.episode ?? ''}\0${title}\0${raise.why}\0${raise.context}` : '',
          ),
          raiseKey: key.data,
          ...(raise.standing === true ? { mode: 'standing' as const } : {}),
        },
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

/** A just-in-time grant's card (W1-8): the daemon words it from ids and labels, and answering it is the owner route's. */
export class JustInTimeGrantAsksAdapter implements JustInTimeAsksPort {
  constructor(
    private readonly asks: SignInApprovalAsks,
    private readonly reads: Pick<AsksApiV2, 'find' | 'show' | 'closeIfRevision'>,
  ) {}

  async raise(ferret: string, card: JustInTimeCard): Promise<Raised> {
    return await this.asks.raise(ferret, {
      // The generation closes the card's key to the record a stop or a revoke voided: a new generation is a NEW ask.
      key: `${signInApprovalKey({ kind: 'sign-in-grant', ferret, profile: card.profile, root: card.root })}:${String(card.generation)}`,
      kind: 'task',
      standing: true,
      episode: card.episode,
      ferretDoes: card.ferretDoes,
      why: card.why,
      context: card.context,
      howToResolve: card.howToResolve,
    });
  }

  async close(id: string, reason: CloseReason, note: string): Promise<void> {
    await this.asks.close(id, reason, note);
  }

  async closeIfRevision(id: string, revision: number, reason: CloseReason, note: string): Promise<boolean> {
    const parsed = AskIdSchema.safeParse(id);
    if (!parsed.success) return false;
    // Asks decides, atomically, whether THIS call closed the open ask at that revision; any failure is "not consumed".
    return await this.reads
      .closeIfRevision(
        parsed.data,
        revision,
        { reason, note },
        { requestId: `accounts.close-if:${parsed.data}:${String(revision)}:${reason}` },
      )
      .then(
        result => result.consumed,
        () => false,
      );
  }

  async read(id: string): Promise<{ readonly revision: number; readonly raisedAt: string } | undefined> {
    const parsed = AskIdSchema.safeParse(id);
    if (!parsed.success) return undefined;
    const full = await this.reads.show(parsed.data).catch(() => undefined);
    return full?.state === 'open' ? { revision: full.version, raisedAt: full.at } : undefined;
  }

  async isOpen(id: string): Promise<boolean> {
    const parsed = AskIdSchema.safeParse(id);
    if (!parsed.success) return false;
    return (await this.reads.show(parsed.data).catch(() => undefined))?.state === 'open';
  }

  /** The open grant cards (tasks under this namespace's key), paged like the phone cards: only this key prefix is read. */
  async openCards(): Promise<readonly { readonly id: string }[]> {
    const found: { id: string }[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < MAX_OPEN_NOTICE_PAGES; pages += 1) {
      const page = await this.reads.find({
        type: ['task'],
        state: ['open'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const full = await this.reads.show(row.id);
        if (full?.raiseKey?.startsWith(JUST_IN_TIME_KEY_PREFIX) === true) found.push({ id: full.id });
      }
      if (page.next === null) break;
      cursor = page.next;
    }
    return found;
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
      readonly ferretDoes: string;
      readonly why: string;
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
      ferretDoes: card.ferretDoes,
      why: card.why,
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

/** A restart sweep reads at most this many pages of open notices (≤ 200 each): the owner's open notices are far fewer. */
const MAX_OPEN_NOTICE_PAGES = 25;
/** Where the just-in-time grant cards raised under this plugin's key namespace are found again. */
const JUST_IN_TIME_KEY_PREFIX = 'accounts.sign-in-grant:';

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
        ferretDoes: card.ferretDoes,
        ferretName: card.agentName,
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
   * Closes the approvals still presented that no approval holds: none outlives a restart. They are found by the key of the approval
   * (`accounts.phone-approval:`) on the notice AND on its one-off agenda, so one whose notice the owner dismissed, or whose agenda
   * closed first, is still found by the half that is left.
   */
  async sweep(held: (approvalId: string) => boolean): Promise<void> {
    await this.base.sweep(PHONE_APPROVAL_KEY_PREFIX, ['notice'], held, PHONE_CLOSE['source-gone']);
  }
}

/** The key every stopped-sign-in ask is raised under (W1-17), so a restart can find the ones nobody can answer any more. */
const STOP_KEY_PREFIX = 'accounts.sign-in-stop:';

/** A stopped sign-in's ask (W1-17): one task per stop; the daemon's own words, never the page's. */
export class SignInStopAsksAdapter implements SignInStopAsksPort {
  constructor(
    private readonly asks: SignInApprovalAsks,
    private readonly reads: Pick<AsksApiV2, 'find' | 'show'>,
  ) {}

  async raise(ferret: string, card: SignInStopAskCard): Promise<Raised> {
    return await this.asks.raise(ferret, {
      key: signInApprovalKey({ kind: 'sign-in-stop', stop: card.id }),
      kind: 'task',
      ferretDoes: card.ferretDoes,
      why: card.why,
      context: card.context,
      howToResolve: card.howToResolve,
    });
  }

  async close(id: string, reason: CloseReason, note: string): Promise<void> {
    await this.asks.close(id, reason, note);
  }

  async openStops(): Promise<readonly { readonly id: string }[]> {
    const found: { id: string }[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < MAX_OPEN_NOTICE_PAGES; pages += 1) {
      const page = await this.reads.find({
        type: ['task'],
        state: ['open'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const full = await this.reads.show(row.id);
        if (full?.raiseKey?.startsWith(STOP_KEY_PREFIX) === true) found.push({ id: full.id });
      }
      if (page.next === null) break;
      cursor = page.next;
    }
    return found;
  }
}

/** Where the device-code asks raised under this plugin's key namespace are found again. */
const DEVICE_CODE_KEY_PREFIX = 'accounts.device-code:';

/**
 * A device-code request's ask (W3-2): a notice carrying the request's key, worded by the daemon from what it observed. It names
 * the ferret, the terminal, the proved program and the service; never the code, the address or the account (agenda text is
 * every ferret's to read). Like a phone approval it is a one-off request, so it also stands under "Needs an answer": a notice alone is
 * only an update there, and a code runs out within minutes. THE ASK APPROVES NOTHING: the owner approves on their phone, at the service.
 */
export class DeviceCodeAsksAdapter {
  private readonly base: SignInApprovalAsks;

  constructor(asks: Pick<AsksApiV2, 'raise' | 'close' | 'find' | 'show' | 'oneOff'>) {
    this.base = new SignInApprovalAsks(asks);
  }

  async raise(ferret: string, card: DeviceCodeAskCard): Promise<Raised> {
    return await this.base.raise(
      ferret,
      {
        key: signInApprovalKey({ kind: 'device-code', id: DeviceCodeIdSchema.parse(card.id) }),
        kind: 'notice',
        ferretDoes: card.ferretDoes,
        ferretName: card.agentName,
        why: card.why,
        context: card.context,
        howToResolve: card.howToResolve,
      },
      {
        context: card.agendaContext,
        after:
          'Nothing happens until you approve at the service; Ferretry closes this when the code is used or runs out.',
      },
    );
  }

  async close(id: string, reason: CloseReason, note: string): Promise<void> {
    await this.base.closeRequest(id, reason, note);
  }

  /** Closes the requests still presented that nothing holds: none outlives a restart. Found by the notice or by its agenda, as the phone cards are. */
  async sweep(held: (requestId: string) => boolean): Promise<void> {
    await this.base.sweep(DEVICE_CODE_KEY_PREFIX, ['notice'], held, {
      reason: 'source-gone',
      note: 'The request did not survive a restart.',
    });
  }
}

/** Where the password-change asks raised under this plugin's key namespace are found again. */
const CHANGE_KEY_PREFIX = 'accounts.password-change:';

/** A password change's ask (W4-1b): one task per request; the daemon's own words, never a value. */
export class PasswordChangeAsksAdapter {
  constructor(
    private readonly asks: SignInApprovalAsks,
    private readonly reads: Pick<AsksApiV2, 'find' | 'show'>,
  ) {}

  async raise(
    ferret: string,
    card: {
      readonly id: PasswordChangeId;
      readonly ferretDoes: string;
      readonly why: string;
      readonly context: string;
      readonly howToResolve: string;
    },
  ): Promise<Raised> {
    return await this.asks.raise(ferret, {
      key: signInApprovalKey({ kind: 'password-change', change: card.id }),
      kind: 'task',
      ferretDoes: card.ferretDoes,
      why: card.why,
      context: card.context,
      howToResolve: card.howToResolve,
    });
  }

  async close(id: string, reason: CloseReason, note: string): Promise<void> {
    await this.asks.close(id, reason, note);
  }

  async openChanges(): Promise<readonly { readonly id: string }[]> {
    const found: { id: string }[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < MAX_OPEN_NOTICE_PAGES; pages += 1) {
      const page = await this.reads.find({
        type: ['task'],
        state: ['open'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const full = await this.reads.show(row.id);
        if (full?.raiseKey?.startsWith(CHANGE_KEY_PREFIX) === true) found.push({ id: full.id });
      }
      if (page.next === null) break;
      cursor = page.next;
    }
    return found;
  }
}

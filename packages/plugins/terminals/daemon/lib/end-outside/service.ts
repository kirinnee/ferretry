/**
 * The end-outside service: a ferret asks, ON PURPOSE and with a reason, to end processes that are not in its own group; the
 * person answers on a card in the Requests; the daemon ends exactly what the card listed (and only what is still the same).
 *
 * - ONE open card per ferret (`already-asked`); the card is kept in the daemon's memory ONLY: after a restart every open one is
 *   closed with a sentence and nothing is ended (the yes then answers `no-card`).
 * - The yes binds to the ask, the revision the person READ and the ids the card LISTED (the just-in-time grant's rule); it must
 *   cover exactly the card's ids, and an id the card does not hold refuses the WHOLE answer. It is consumed once, before anything is
 *   ended, so a second press at the same instant answers `no-card`.
 * - A NO is never refused: `yes: false` works on both answer routes for every card. A YES goes to the route the card names
 *   (`fleet` or `terminal`), else `wrong-route`.
 * - Nothing here signals: the end is {@link endListed}'s, which judges the never-list again before every signal.
 * - NOTHING is raised or ended without a line in the Security log: the line is written FIRST (`auditNow`), and when it cannot be
 *   written nothing is raised or ended and the card stays. The counts follow afterwards (a failure there is only warned).
 * - A card is LIVE only while Asks says it is open AND it is not past its 15 minutes on BOTH clocks (the wall clock and one that never
 *   goes back): an expired Request stays "open" in Asks with a new revision, so the clocks decide, for the list, the answer and a new
 *   ask alike, and the last look comes right before the revision is consumed.
 * - The Agenda item carries NOTHING the ferret wrote: its reason stands on the card, drawn as plain text with its name.
 * - A fact the service cannot read is never read as "no": a failed read of the Request, or of whether the asking ferret still runs, is
 *   an error the person can repeat; the card is forgotten only when Asks SAYS the ask is not open.
 *
 * Every seam is injected; a test runs it on a made-up process table and a recording Asks.
 */
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { ApiError } from '@ferretry/kernel/contract';
import type { AuditActor, AuditDraft } from '@ferretry/core-gate/contract';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import {
  END_REQUEST_EXPIRES_MS,
  type EndAnswerRequest,
  type EndAnswerResult,
  type EndCard,
  type EndLeftReason,
  type EndNeeds,
  type EndOutsideRefusal,
  type EndOutsideRequest,
  type EndOutsideResult,
  type EndRequestList,
  type EndRow,
  type EndStatus,
} from '../../../contract/index.ts';
import { answeredDraft, askedDraft, askFailedDraft, askRefusedDraft, endedDraft, passUsedDraft } from './audit.ts';
import { END_KEY_PREFIX } from './asks.ts';
import { endListed, type EnderDeps, type ListedProcess } from './ender.ts';
import { type NeverContext, neverSet, neverVerdictOf } from './never.ts';
import type { CleanUpPasses } from './pass.ts';
import { type ProcFacts, type ProcSource, programOf, readProcTable } from './proc-facts.ts';
import { ferretOfCgroup, type WhoseContext, whoseOf } from './whose.ts';

/** Asks as this service needs it (an adapter over `AsksApiV2`): a Request raised, read, answered once, closed. */
export interface EndAsks {
  /** Raises the Request; `message` when it could not be raised. */
  raise(input: {
    readonly ferret: string;
    readonly key: string;
    readonly title: string;
    readonly premise: string;
    readonly context: string;
    readonly problemKey: string;
    readonly expiresAt: string;
    readonly unlocks: string;
  }): Promise<{ readonly ok: true; readonly id: string } | { readonly ok: false; readonly message: string }>;
  /**
   * The revision and raise time of an OPEN ask; undefined ONLY when Asks says it is not open. A failed read THROWS: it is never
   * "not open".
   */
  read(id: string): Promise<{ readonly revision: number; readonly raisedAt: string } | undefined>;
  /**
   * Closes it only if it is open at exactly `revision`: true when THIS call did, false when Asks says it did not (closed or moved on).
   * THROWS when Asks cannot say.
   */
  closeIfRevision(id: string, revision: number, reason: 'approved' | 'dismissed', note: string): Promise<boolean>;
  /** Closes it. THROWS when it could not (the caller says so, or repeats). */
  close(id: string, reason: 'source-gone' | 'withdrawn' | 'expired', note: string): Promise<void>;
  /** The end requests of this plugin that are open now, with the moment each was raised at (from its key). THROWS when it cannot list. */
  openRequests(): Promise<readonly { readonly id: string; readonly raisedAtMs: number }[]>;
}

export interface EndOutsideDeps {
  readonly asks: EndAsks;
  /** The ferret's clean-up pass, if the person gave it one: a request it covers ENTIRELY ends at once, with no card. */
  readonly passes: Pick<CleanUpPasses, 'covers' | 'leadsOf'>;
  /** A ferret's NAME as a person reads it (plain words, one line); never its id. */
  readonly nameOf: (ferret: string) => Promise<string>;
  /** Whether the ferret still runs, as the registry says (false = it ended; undefined or a throw = could not be read). */
  readonly askerRuns: (ferret: string) => Promise<boolean | undefined>;
  /** A clock that never goes back (the card is also over on this one). Default: `performance.now`. */
  readonly monoMs?: () => number;
  readonly source: ProcSource;
  /** Asked again for each use. */
  readonly neverContext: () => NeverContext | Promise<NeverContext>;
  readonly whoseContext: () => WhoseContext | Promise<WhoseContext>;
  /** The launch (runner handle) a ferret is in now, for a row that means the whole ferret. */
  readonly launchOf: (ferret: string) => Promise<string | undefined>;
  readonly terminate: EnderDeps['terminate'];
  readonly stopFerret: EnderDeps['stopFerret'];
  readonly sleep: EnderDeps['sleep'];
  /** The one bound for all the stops of whole ferrets in a request. */
  readonly stopBudgetMs?: number;
  readonly nowMs: () => number;
  /** When a process started, from its start ticks (the card says "since"). Read ONCE per request; throws when the machine's boot time is not readable. */
  readonly sinceOf: () => Promise<(start: string) => Instant>;
  /** Who may be told something changed (the Requests modal re-reads). Carries no list. */
  readonly changed: (ferret: string) => void;
  /** The Security log. `now` THROWS unless the line was appended (Gate's `auditNow`); `later` is the ordinary append. */
  readonly audit: {
    readonly now: (draft: AuditDraft) => Promise<void>;
    readonly later: (draft: AuditDraft) => Promise<void>;
  };
  /** A thing worth a warning (a count line that could not be written, a sweep that could not finish). */
  readonly warn: (message: string, fields?: Readonly<Record<string, string | number>>) => void;
}

interface Row extends ListedProcess {
  readonly view: EndRow;
}

/** A row before the daemon has sorted it and given it its id. */
type Found = Omit<Row, 'id' | 'view'> & { readonly view: Omit<EndRow, 'id'> };

interface OpenCard {
  readonly ask: string;
  readonly ferret: string;
  readonly askerName: string;
  /** The same 15 minutes counted on the clock that never goes back. */
  readonly expiresMono: number;
  readonly reason: string;
  readonly raisedAt: Instant;
  readonly expiresAt: Instant;
  readonly needs: EndNeeds;
  readonly rows: readonly Row[];
}

const SENTENCES: Readonly<Record<EndOutsideRefusal, string>> = {
  'never-list':
    'Some of those can never be ended this way (a daemon, the login, tmux, a shared service). Nothing was asked.',
  'too-many': 'That is too many processes in one request. Nothing was asked.',
  gone: 'Some of those are gone or are not the same process any more. Read them again. Nothing was asked.',
  'not-outside': 'Some of those are in your own group: end them yourself. Nothing was asked.',
  'already-asked': 'A request from you is already open. Wait for the answer. Nothing was asked.',
  'no-groups':
    'This computer has no per-ferret groups, so what is outside yours cannot be told from the rest. Nothing was asked.',
  unplaced:
    "Some of those stand in the group of a ferret that is still running and are not its terminal's programs or its own pane (a launcher's child, a helper of its harness): what they are to it cannot be told, so they are never ended this way. Ask that ferret, or stop it. Nothing was asked.",
};

const refused = (why: EndOutsideRefusal, positions?: readonly number[]): EndOutsideResult => ({
  result: 'refused',
  why,
  sentence: SENTENCES[why],
  ...(positions === undefined || positions.length === 0 ? {} : { positions: [...positions] }),
});

const programName = (facts: ProcFacts): string => facts.comm.slice(0, 15);

/** How often a boot sweep that could not finish is tried again, and how long it waits between tries. */
const SWEEP_TRIES = 5;
const SWEEP_RETRY_MS = 10_000;

const unavailable = (what: string, code: string): ApiError => new ApiError(503, what, code);

/** The sentence a ferret reads when its request ended things: 'ended 3, 1 still running'. */
const endedStatus = (ended: number, notEnded: number): EndStatus => ({
  status: 'ended',
  sentence: `ended ${ended}, ${notEnded} not ended`,
  ended,
  notEnded,
});

/** What a ferret reads when its card was closed some other way (for instance "Got it" in the Agenda), with no yes. */
const CLOSED_ELSEWHERE: EndStatus = {
  status: 'unanswered',
  sentence: 'the request was closed without an answer; nothing was ended',
};

/** The order the daemon sorts rows in: the person's own and the unclear first (they are the ones a long list must not hide), then ferrets', then leftovers. */
const rowRank = (whose: EndRow['whose']): number =>
  whose === 'person' || whose === 'unclear' ? 0 : whose === 'ferret' ? 1 : 2;

export class EndOutsideService {
  readonly #deps: EndOutsideDeps;
  readonly #cards = new Map<string, OpenCard>();
  readonly #byFerret = new Map<string, string>();
  /** Ferrets with a request in flight: the place is taken at once (synchronously), so two together are one card. */
  readonly #asking = new Set<string>();
  /** What each ferret's last request came to (memory only: a restart forgets it, and the ferret is told so). */
  readonly #last = new Map<string, EndStatus>();
  /** A Request raised after this moment is not an old one: the boot sweep leaves it alone. */
  readonly #startedAtMs: number;

  constructor(deps: EndOutsideDeps) {
    this.#deps = deps;
    this.#startedAtMs = deps.nowMs();
  }

  #mono(): number {
    return (this.#deps.monoMs ?? (() => performance.now()))();
  }

  /** Whether a card is still inside its 15 minutes, on the wall clock AND the clock that never goes back: either says over, it is over. */
  #inTime(card: OpenCard): boolean {
    return this.#deps.nowMs() < Date.parse(card.expiresAt) && this.#mono() < card.expiresMono;
  }

  /** A card past its time is closed (Asks has applied its default and keeps it "open"), forgotten, and the page told. A close that fails is warned. */
  async #expire(card: OpenCard): Promise<void> {
    this.#forget(card.ask);
    this.#last.set(card.ferret, { status: 'unanswered', sentence: 'nobody answered in time; nothing was ended' });
    this.#deps.changed(card.ferret);
    await this.#deps.asks
      .close(card.ask, 'expired', 'It was not answered in time. Nothing was ended.')
      .catch(error =>
        this.#deps.warn('an expired end request could not be closed', { error: String(error).slice(0, 120) }),
      );
  }

  /** A ferret asks. `ferret` is the CALLER, proved by the route, never read from the body; `actor` is who the log names. */
  async ask(ferret: string, request: EndOutsideRequest, actor: AuditActor): Promise<EndOutsideResult> {
    // The place is taken before the first await and freed on every way out; the card (kept in #byFerret) is what holds it after.
    if (this.#asking.has(ferret)) return refused('already-asked');
    this.#asking.add(ferret);
    try {
      return await this.#ask(ferret, request, actor);
    } finally {
      this.#asking.delete(ferret);
    }
  }

  async #ask(ferret: string, request: EndOutsideRequest, actor: AuditActor): Promise<EndOutsideResult> {
    const deps = this.#deps;
    const open = this.#byFerret.get(ferret);
    if (open !== undefined) {
      const card = this.#cards.get(open);
      if (card !== undefined && !this.#inTime(card)) await this.#expire(card);
      else if ((await this.#readAsk(open)) !== undefined) return refused('already-asked');
      else this.#forget(open, CLOSED_ELSEWHERE);
    }
    const refuse = async (why: EndOutsideRefusal, positions?: readonly number[]): Promise<EndOutsideResult> => {
      await deps.audit.later(askRefusedDraft(actor, ferret, why)).catch(() => undefined);
      return refused(why, positions);
    };
    const table = await readProcTable(deps.source);
    // Per-ferret groups exist on this computer exactly when the asking ferret is itself in one (its own `fy` process is): with
    // limits off, or on a Mac, "outside its group" cannot be told from the rest, and nothing is ended.
    if (![...table.values()].some(facts => ferretOfCgroup(facts.cgroup) === ferret)) return await refuse('no-groups');
    const never = await deps.neverContext();
    const set = neverSet(table, never);
    const whoseNow = await deps.whoseContext();
    // The machine's start, read once and waited for: a card never carries a "since" worked out from a time that was not read.
    const since = await deps.sinceOf().catch(() => {
      throw unavailable("This computer's start time could not be read, so nothing was asked.", 'time_unavailable');
    });
    // Who started the asker, for the one row a press must not end silently: its own lead. Unknown = no row is called a lead.
    const leads = await deps.passes.leadsOf(ferret);
    const names = new Map<string, string>();
    const nameOf = async (id: string): Promise<string> => {
      const known = names.get(id) ?? (await deps.nameOf(id));
      names.set(id, known);
      return known;
    };
    const seen = new Set<number>();
    const neverAt: number[] = [];
    const goneAt: number[] = [];
    const insideAt: number[] = [];
    const unplacedAt: number[] = [];
    const found: Found[] = [];
    for (const [index, ref] of request.processes.entries()) {
      const position = index + 1;
      if (seen.has(ref.pid)) continue;
      seen.add(ref.pid);
      const facts = table.get(ref.pid);
      if (facts === undefined || facts.start !== ref.startedAt) {
        goneAt.push(position);
        continue;
      }
      if (neverVerdictOf({ pid: ref.pid, start: ref.startedAt }, table, set, never).kind !== 'free') {
        neverAt.push(position);
        continue;
      }
      const whose = await whoseOf(facts, ferret, whoseNow, table);
      if (whose.kind === 'own-group') {
        insideAt.push(position);
        continue;
      }
      if (whose.kind === 'unplaced') {
        unplacedAt.push(position);
        continue;
      }
      const launch =
        whose.means === 'ends-ferret' && whose.ferret !== undefined ? await deps.launchOf(whose.ferret) : undefined;
      // A whole ferret is ended by Ferrets' own stop, in the launch the card saw: without it nothing can be asked, so it is refused here.
      if (whose.means === 'ends-ferret' && launch === undefined) {
        unplacedAt.push(position);
        continue;
      }
      found.push({
        pid: facts.pid,
        start: facts.start,
        program: programOf(facts.exe),
        cgroup: facts.cgroup,
        whose: whose.whose,
        means: whose.means,
        ...(whose.ferret === undefined ? {} : { ferret: whose.ferret }),
        ...(launch === undefined ? {} : { launch }),
        view: {
          means: whose.means,
          program: programName(facts),
          whose: whose.whose,
          ...(whose.ferret === undefined ? {} : { ferret: whose.ferret, ferretName: await nameOf(whose.ferret) }),
          ...(whose.ferret !== undefined && leads?.has(whose.ferret) === true ? { lead: true as const } : {}),
          ...(whose.terminal === undefined ? {} : { terminal: whose.terminal }),
          since: since(facts.start),
        },
      });
    }
    // One thing that can never be ended refuses the WHOLE request, so a ferret cannot slip one in among others.
    if (neverAt.length > 0) return await refuse('never-list', neverAt);
    if (insideAt.length > 0) return await refuse('not-outside', insideAt);
    if (goneAt.length > 0) return await refuse('gone', goneAt);
    if (unplacedAt.length > 0) return await refuse('unplaced', unplacedAt);

    // The person's own and the unclear first (stable), then the ferrets', then what was left; the ids follow the order they are read in.
    const rows: Row[] = found
      .map((row, index) => ({ row, index }))
      .sort((one, two) => rowRank(one.row.whose) - rowRank(two.row.whose) || one.index - two.index)
      .map(({ row }, index) => ({ ...row, id: `p${index + 1}`, view: { id: `p${index + 1}`, ...row.view } }));

    // A pass that covers EVERY row ends them at once; one that covers only some rows covers none (the whole request goes on a card).
    const grant = await deps.passes.covers(
      ferret,
      rows.map(row => ({ whose: row.whose, ...(row.ferret === undefined ? {} : { ferret: row.ferret }) })),
    );
    if (grant !== undefined) return await this.#endUnderPass(ferret, rows, grant, actor);

    const needs: EndNeeds = rows.some(row => row.whose === 'person' || row.whose === 'unclear') ? 'terminal' : 'fleet';
    // The line comes FIRST: when the Security log cannot take it, nothing is raised.
    await deps.audit
      .now(
        askedDraft(
          actor,
          ferret,
          rows.length,
          rows.map(row => row.view.program),
          needs,
        ),
      )
      .catch(() => {
        throw unavailable('The Security log could not be written, so nothing was asked.', 'audit_unavailable');
      });
    const at = deps.nowMs();
    const expiresAt = instantFromEpochMs(at + END_REQUEST_EXPIRES_MS);
    const askerName = await nameOf(ferret);
    const count = `${rows.length} ${rows.length === 1 ? 'process' : 'processes'}`;
    const raised = await deps.asks.raise({
      ferret,
      key: `${END_KEY_PREFIX}${ferret}:${at}`,
      // Words of ours and the ferret's NAME as plain words; nothing the ferret wrote stands in the Agenda item: its reason is drawn on the card.
      title: `${askerName} asks to end ${count} outside its group`,
      premise: `${askerName} asks to end ${count}. Its reason stands on the item. Nothing is ended unless you answer yes on the item.`,
      context: 'Its reason stands on the item.',
      // One problem key per ask, so a new ask never joins the ANSWERED Request of an earlier one.
      problemKey: `end-outside:${ferret}:${at}`,
      expiresAt,
      unlocks: `Ends ${count} for ${askerName}`,
    });
    if (!raised.ok) {
      // The first line said "asked, succeeded": the second says it did not come to a card.
      await deps.audit.later(askFailedDraft(actor, ferret)).catch(() => undefined);
      throw new ApiError(503, raised.message, 'request_not_raised');
    }
    const card: OpenCard = {
      ask: raised.id,
      ferret,
      askerName,
      reason: request.reason,
      raisedAt: instantFromEpochMs(at),
      expiresAt,
      expiresMono: this.#mono() + END_REQUEST_EXPIRES_MS,
      needs,
      rows,
    };
    // No await between the raise and these lines. What this ferret read of an earlier request is old now.
    this.#cards.set(card.ask, card);
    this.#byFerret.set(ferret, card.ask);
    this.#last.delete(ferret);
    deps.changed(ferret);
    return { result: 'asked', ask: AskIdSchema.parse(card.ask), expiresAt };
  }

  /**
   * The pass covers every row: the line says so FIRST (`auditNow`: unwritten = nothing ends), then each row is judged and signalled
   * as for a card, with the pass asked again right before every signal (`permit`).
   */
  async #endUnderPass(
    ferret: string,
    rows: readonly Row[],
    grant: { readonly holds: () => boolean; readonly used: (ended: number) => void },
    actor: AuditActor,
  ): Promise<EndOutsideResult> {
    const deps = this.#deps;
    const programs = rows.map(row => row.view.program);
    await deps.audit.now(passUsedDraft(actor, ferret, rows.length, programs)).catch(() => {
      throw unavailable('The Security log could not be written, so nothing was ended.', 'audit_unavailable');
    });
    const outcomes = await endListed(rows, { ...this.#enderDeps(ferret), permit: grant.holds });
    const byId = new Map(rows.map(row => [row.id, row]));
    const ended: { pid: number; program: string }[] = [];
    const left: { pid: number; program: string; why: EndLeftReason }[] = [];
    let gone = 0;
    let changed = 0;
    for (const outcome of outcomes) {
      const row = byId.get(outcome.id);
      if (row === undefined) continue;
      const shown = { pid: row.pid, program: row.view.program };
      if (outcome.result === 'ended') ended.push(shown);
      else if (outcome.result === 'left') left.push({ ...shown, why: outcome.why });
      else {
        // Gone and changed are told apart in the log; the ferret hears them as the reason they were left.
        if (outcome.result === 'gone') gone += 1;
        else changed += 1;
        left.push({ ...shown, why: outcome.result });
      }
    }
    grant.used(ended.length);
    this.#last.set(ferret, endedStatus(ended.length, left.length - gone));
    deps.changed(ferret);
    await deps.audit
      .later(
        endedDraft(actor, ferret, 'pass', {
          ended: ended.length,
          gone,
          changed,
          left: left.length - gone - changed,
        }),
      )
      .catch(error =>
        deps.warn('the Security log could not take the counts of a pass', { error: String(error).slice(0, 120) }),
      );
    return { result: 'ended', ended, left };
  }

  /** The open cards, each as the page draws it. A card past its time or that Asks says is closed is dropped; one it cannot read is left out for now. */
  async list(): Promise<EndRequestList> {
    const cards: EndCard[] = [];
    for (const card of [...this.#cards.values()]) {
      if (!this.#inTime(card)) {
        await this.#expire(card);
        continue;
      }
      let live: Awaited<ReturnType<EndAsks['read']>>;
      try {
        live = await this.#deps.asks.read(card.ask);
      } catch {
        continue;
      }
      if (live === undefined) {
        this.#forget(card.ask, CLOSED_ELSEWHERE);
        continue;
      }
      cards.push(this.#view(card, live.revision));
    }
    return { cards };
  }

  /** His answer. `route` is the route the call came on; the answer binds to the ask, the revision and the ids. */
  async answer(route: EndNeeds, ask: string, body: EndAnswerRequest, actor: AuditActor): Promise<EndAnswerResult> {
    const deps = this.#deps;
    if (body.ask !== ask) throw new ApiError(400, 'the answer names another ask than the route', 'invalid_answer');
    const card = this.#cards.get(ask);
    if (card === undefined) return { result: 'no-card' };
    // Past its 15 minutes Asks has applied "no" and still calls it open: the clocks decide, and nothing is ended.
    if (!this.#inTime(card)) {
      await this.#expire(card);
      return { result: 'no-card' };
    }
    const live = await this.#readAsk(ask);
    if (live === undefined) {
      this.#forget(ask, CLOSED_ELSEWHERE);
      return { result: 'no-card' };
    }
    if (live.revision !== body.revision) return { result: 'changed', card: this.#view(card, live.revision) };
    const programs = card.rows.map(row => row.view.program);

    // A NO is never refused for its list: it ends nothing, so it needs no exact cover.
    if (!body.yes) {
      let closed: boolean;
      try {
        closed = await deps.asks.closeIfRevision(
          ask,
          live.revision,
          'dismissed',
          'The person said no. Nothing was ended.',
        );
      } catch {
        throw unavailable(
          'The answer could not be recorded. Nothing was ended. You can answer again.',
          'request_unavailable',
        );
      }
      if (!closed) return await this.#notConsumed(card, ask);
      this.#forget(ask);
      deps.changed(card.ferret);
      this.#last.set(card.ferret, { status: 'declined', sentence: 'the person said no; nothing was ended' });
      await deps.audit
        .later(answeredDraft(actor, card.ferret, 'no', route, ask, card.rows.length, programs))
        .catch(error => deps.warn('the Security log could not take a no', { error: String(error).slice(0, 120) }));
      return { result: 'declined' };
    }
    // The yes must cover exactly what the card listed: an id it does not hold, or a row left out, refuses the whole answer.
    const listed = new Set(card.rows.map(row => row.id));
    const covered = new Set(body.covers);
    if (covered.size !== body.covers.length || covered.size !== listed.size || [...covered].some(id => !listed.has(id)))
      throw new ApiError(400, 'the answer must cover exactly the rows the item listed', 'invalid_answer');
    if (card.needs !== route)
      return {
        result: 'wrong-route',
        needs: card.needs,
        sentence:
          card.needs === 'terminal'
            ? 'This item has a program that is yours or unclear: it needs the right to use terminals.'
            : "This item holds only ferrets' programs and what ferrets left behind: answer it on the ferrets route.",
      };
    // The ferret that asked has ended meanwhile: nobody is waiting, so nothing is ended and the card goes.
    // Asked of the registry directly (what the pass asks), not through the ten-minute rule of "left over": a ferret that stopped a
    // moment ago has ended all the same.
    let asker: boolean | undefined;
    try {
      asker = await deps.askerRuns(card.ferret);
    } catch {
      asker = undefined;
    }
    if (asker === undefined)
      throw unavailable(
        'Whether the asking ferret still runs could not be read. Nothing was ended. You can answer again.',
        'state_unavailable',
      );
    if (asker === false) {
      await deps.asks.close(ask, 'source-gone', 'The ferret that asked has ended. Nothing was ended.').then(
        () =>
          this.#forget(ask, { status: 'asker-ended', sentence: 'you ended before it was answered; nothing was ended' }),
        () => undefined,
      );
      deps.changed(card.ferret);
      return { result: 'no-card' };
    }
    // The yes is written BEFORE anything is consumed or ended: unwritten = nothing ended, and the card stays for another press.
    await deps.audit.now(answeredDraft(actor, card.ferret, 'yes', route, ask, card.rows.length, programs)).catch(() => {
      throw unavailable(
        'The Security log could not be written. Nothing was ended. You can answer again.',
        'audit_unavailable',
      );
    });
    // The last look at the time stands right before the revision is consumed: a line that took long may have run it out.
    if (!this.#inTime(card)) {
      await deps.audit
        .later(endedDraft(actor, card.ferret, ask, { ended: 0, gone: 0, changed: 0, left: 0 }, 'refused'))
        .catch(() => undefined);
      await this.#expire(card);
      return { result: 'no-card' };
    }
    // Consume the revision FIRST: a second press at the same instant finds no card, and nothing is ended twice.
    let consumed: boolean;
    try {
      consumed = await deps.asks.closeIfRevision(ask, live.revision, 'approved', 'The person said yes.');
    } catch {
      // The first line said "yes, succeeded": the second says nothing was ended.
      await deps.audit
        .later(endedDraft(actor, card.ferret, ask, { ended: 0, gone: 0, changed: 0, left: 0 }, 'failed'))
        .catch(() => undefined);
      throw unavailable(
        'The answer could not be recorded. Nothing was ended. You can answer again.',
        'request_unavailable',
      );
    }
    if (!consumed) {
      await deps.audit
        .later(endedDraft(actor, card.ferret, ask, { ended: 0, gone: 0, changed: 0, left: 0 }, 'refused'))
        .catch(() => undefined);
      return await this.#notConsumed(card, ask);
    }
    this.#forget(ask);
    const outcomes = await endListed(card.rows, this.#enderDeps(card.ferret));
    deps.changed(card.ferret);
    this.#last.set(
      card.ferret,
      endedStatus(
        outcomes.filter(outcome => outcome.result === 'ended').length,
        outcomes.filter(outcome => outcome.result !== 'ended' && outcome.result !== 'gone').length,
      ),
    );
    const ended: string[] = [];
    const gone: string[] = [];
    const changed: string[] = [];
    const left: { id: string; why: EndLeftReason }[] = [];
    for (const outcome of outcomes) {
      if (outcome.result === 'ended') ended.push(outcome.id);
      else if (outcome.result === 'gone') gone.push(outcome.id);
      else if (outcome.result === 'changed') changed.push(outcome.id);
      else if (outcome.result === 'left') left.push({ id: outcome.id, why: outcome.why });
    }
    await deps.audit
      .later(
        endedDraft(actor, card.ferret, ask, {
          ended: ended.length,
          gone: gone.length,
          changed: changed.length,
          left: left.length,
        }),
      )
      .catch(error =>
        deps.warn('the Security log could not take the counts of an end', { error: String(error).slice(0, 120) }),
      );
    return { result: 'ended', ended, gone, changed, left };
  }

  /**
   * At boot: every end request of this plugin that is still open and OLDER than this daemon is closed with a sentence, and nothing is
   * ended. A card this daemon holds, or a Request raised since it started, is never closed. A listing or a close that fails is tried
   * again a few times; when it still cannot finish, that is said (the Request then ends by itself after 15 minutes).
   */
  async sweep(): Promise<void> {
    const deps = this.#deps;
    for (let attempt = 1; attempt <= SWEEP_TRIES; attempt += 1) {
      let failed = false;
      try {
        for (const request of await deps.asks.openRequests()) {
          if (this.#cards.has(request.id) || request.raisedAtMs >= this.#startedAtMs) continue;
          try {
            await deps.asks.close(
              request.id,
              'source-gone',
              'The daemon restarted. Nothing was ended; ask again if it still matters.',
            );
          } catch {
            failed = true;
          }
        }
      } catch {
        failed = true;
      }
      if (!failed) return;
      if (attempt < SWEEP_TRIES) await deps.sleep(SWEEP_RETRY_MS * attempt);
    }
    deps.warn('a request to end processes could not be closed after a restart; it ends by itself after 15 minutes');
  }

  /** The asking ferret ended: its open card has no one left to wait. A Request that could not be closed keeps its card (a yes then finds the asker ended). */
  async closeFor(ferret: string): Promise<void> {
    const ask = this.#byFerret.get(ferret);
    if (ask === undefined) return;
    try {
      await this.#deps.asks.close(ask, 'source-gone', 'The ferret that asked has ended. Nothing was ended.');
    } catch (error) {
      this.#deps.warn('the request of an ended ferret could not be closed', { error: String(error).slice(0, 120) });
      return;
    }
    this.#forget(ask);
    this.#last.set(ferret, { status: 'asker-ended', sentence: 'you ended before it was answered; nothing was ended' });
    this.#deps.changed(ferret);
  }

  /** What became of this ferret's last request. Waiting is read live (the card and its clocks); the rest is what was recorded. */
  async status(ferret: string): Promise<EndStatus> {
    const ask = this.#byFerret.get(ferret);
    const card = ask === undefined ? undefined : this.#cards.get(ask);
    if (card !== undefined) {
      if (this.#inTime(card)) {
        // "Waiting" only while Asks still says the Request is open: it may have been closed some other way ("Got it" in the Agenda).
        // A read that fails leaves it as waiting (it is not read as closed).
        const open = await this.#deps.asks.read(card.ask).then(
          live => live !== undefined,
          () => true,
        );
        if (open)
          return {
            status: 'waiting',
            sentence: `waiting for the person to answer; it ends by itself at ${card.expiresAt}, and then nothing is ended`,
            ask: AskIdSchema.parse(card.ask),
            expiresAt: card.expiresAt,
          };
        this.#forget(card.ask, CLOSED_ELSEWHERE);
        this.#deps.changed(ferret);
      } else await this.#expire(card);
    }
    return (
      this.#last.get(ferret) ?? {
        status: 'nothing-known',
        sentence:
          'nothing is known of an earlier request (it may be from before a restart): ask again if it still matters',
      }
    );
  }

  /** A close that Asks did not do: forget the card only when Asks says it is not open; else the person reads the card as it stands. */
  async #notConsumed(card: OpenCard, ask: string): Promise<EndAnswerResult> {
    const live = await this.#readAsk(ask);
    if (live === undefined) {
      this.#forget(ask, CLOSED_ELSEWHERE);
      return { result: 'no-card' };
    }
    return { result: 'changed', card: this.#view(card, live.revision) };
  }

  async #readAsk(ask: string): ReturnType<EndAsks['read']> {
    try {
      return await this.#deps.asks.read(ask);
    } catch {
      throw unavailable('The request could not be read. Nothing was changed. Try again.', 'request_unavailable');
    }
  }

  /** Forgets a card; `last` is what the ferret then reads of it (a close that was not a yes or a no of this service). */
  #forget(ask: string, last?: EndStatus): void {
    const card = this.#cards.get(ask);
    this.#cards.delete(ask);
    if (card !== undefined && last !== undefined) this.#last.set(card.ferret, last);
    if (card !== undefined && this.#byFerret.get(card.ferret) === ask) this.#byFerret.delete(card.ferret);
  }

  #view(card: OpenCard, revision: number): EndCard {
    return {
      ask: AskIdSchema.parse(card.ask),
      revision,
      ferret: card.ferret,
      askerName: card.askerName,
      reason: card.reason,
      raisedAt: card.raisedAt,
      expiresAt: card.expiresAt,
      needs: card.needs,
      processes: card.rows.map(row => row.view),
    };
  }

  #enderDeps(caller: string): EnderDeps {
    const deps = this.#deps;
    return {
      source: deps.source,
      neverContext: deps.neverContext,
      whoseContext: deps.whoseContext,
      caller,
      terminate: deps.terminate,
      stopFerret: deps.stopFerret,
      sleep: deps.sleep,
      ...(deps.stopBudgetMs === undefined ? {} : { stopBudgetMs: deps.stopBudgetMs }),
    };
  }
}

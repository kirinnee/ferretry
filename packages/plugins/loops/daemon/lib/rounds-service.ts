/**
 * THE ROUND VERBS (E9): what a reviewer ferret says in a round, and what anyone may read of it. Each act checks WHO is speaking
 * here (`round-authority.ts`), then WHAT the round allows (words are taken only while it is under review, and a verdict only on the
 * commit that is the head now). The rules about what a finding MEANS are the round rules' (`contract/round`) and are not here: this
 * stores what a reviewer said, with the engine's own ids, so the runner (E10) can hand it to those rules.
 */
import { ApiError } from '@ferretry/kernel/contract';
import {
  type DesignAnswer,
  type DesignRequest,
  type FindingsAnswer,
  type FindingsRequest,
  type RoundQuery,
  RoundTaskSchema,
  type RoundsAnswer,
  type VerdictAnswer,
  type VerdictRequest,
  isSmallNote,
  proofOf,
} from '../../contract/index.ts';
import { type LoopCaller, callerKey } from './caller.ts';
import type { RoundAuthority } from './round-authority.ts';
import { type Landed, type RoundMeta, type RoundStore, findingsPayload, verdictPayload } from './round-store.ts';
import { isAnswered } from './rounds/design-store.ts';
import { LoopsStoreError } from './store.ts';

export interface RoundsServiceDeps {
  readonly store: RoundStore;
  readonly authority: RoundAuthority;
  /** The clock a design answer is held to its deadline by. */
  readonly nowMs: () => number;
}

/** Finding ids in number order (fnd-9 before fnd-10). */
const byNumber = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

const forbidden = (reason: string): ApiError => new ApiError(403, reason, 'forbidden');
const conflict = (reason: string): ApiError => new ApiError(409, reason, 'conflict');

/** A request id used again for something else is the caller's mistake (a 409), not a database failure. */
const asConflict = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof LoopsStoreError && error.failure.kind === 'conflict')
      throw conflict('that request id was already used for a different request');
    throw error;
  }
};

/**
 * What a refusal means after the first lookup of a request found nothing. The same request may have landed in between (a retry that
 * raced it), and then the round has moved on BECAUSE of it: its answer is the stored one, not an authorization, state or head
 * refusal. So a refusal looks the request up again; one that landed answers (or is a conflict if its words changed), and one that
 * did not is refused as it was.
 */
const orLanded = async <T>(
  landedNow: () => Promise<Landed | undefined>,
  answer: (landed: Landed) => Promise<T> | T,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const landed = await landedNow();
    if (landed === undefined) throw error;
    return await answer(landed);
  }
};

export class RoundsService {
  /** Where a passed run's work lives, in words (`wiring.ts` binds it once the runner exists, as the owner's items are); until then nothing is said. */
  #placed: (task: string, sha: string) => Promise<string | undefined> = async () => undefined;

  constructor(private readonly deps: RoundsServiceDeps) {}

  bindPlaced(read: (task: string, sha: string) => Promise<string | undefined>): void {
    this.#placed = read;
  }

  private task(raw: string): string {
    const parsed = RoundTaskSchema.safeParse(raw.startsWith('&') ? raw.slice(1) : raw);
    if (!parsed.success) throw new ApiError(400, `${raw} is not a task id (for example F12)`, 'invalid');
    return parsed.data;
  }

  /**
   * The round a reviewer is speaking in: the latest one, and the reviewer must be one of its own. Read WITHOUT its checkpoint, so
   * no checkpoint can stop a reviewer from speaking.
   */
  private async roundOf(caller: LoopCaller, task: string, verifier?: FindingsRequest['findings']): Promise<RoundMeta> {
    const round = await this.deps.store.latestRoundMeta(task);
    if (round === undefined) throw new ApiError(404, `${task} has no round`, 'not-found');
    const verdict = await this.deps.authority.mayReview(caller, task, round.n);
    if (verdict.allowed) return round;
    // A verifier (E11) may send findings, and only on the issue it was started for.
    const verifying = verifier === undefined ? undefined : await this.deps.authority.mayVerify(caller, task, round.n);
    if (verifying === undefined || !verifying.allowed) throw forbidden(verdict.reason);
    if (verifier?.some(finding => finding.issue !== verifying.issue) === true)
      throw forbidden(`a verifier sends findings only on the issue it verifies: --issue ${verifying.issue}`);
    // A verifier turns a code-reading finding into a test or an input: one more code-reading finding would start another verifier
    // (a chain bounded only by each one's time), so a verifier's finding must carry the proof.
    if (verifier?.some(finding => proofOf(finding).length === 0) === true)
      throw forbidden(
        'a verifier sends a finding only with proof: --evidence test:<the failing test> or input:<the exact input and the wrong output>',
      );
    return round;
  }

  /** Words are taken only while the round is under review. */
  private underReview(task: string, round: RoundMeta): void {
    if (round.state !== 'reviewing')
      throw conflict(
        `${task} round ${String(round.n)} is ${round.state}: words are taken only while it is under review`,
      );
  }

  /** The receipt of a findings request that landed: where it landed (the request record's word) and the ids its own write gave. */
  private async receipt(landed: Landed): Promise<FindingsAnswer> {
    return { task: landed.task, round: landed.round, findings: [...(await this.deps.store.receiptOf(landed))] };
  }

  async submitFindings(
    caller: LoopCaller,
    requestId: string,
    rawTask: string,
    request: FindingsRequest,
  ): Promise<FindingsAnswer> {
    const task = this.task(rawTask);
    return await asConflict(async () => {
      const { store } = this.deps;
      const reviewer = callerKey(caller);
      // A request this caller already made answers where it FIRST landed, whatever the round has done since; the same id with
      // anything else (another task, another operation, another word) is a conflict. Both are settled before the round is looked at.
      const payload = findingsPayload(task, request.sha, request.findings);
      const landed = await store.replayOf(reviewer, requestId, payload);
      if (landed !== undefined) return await this.receipt(landed);
      return await orLanded(
        async () => await store.replayOf(reviewer, requestId, payload),
        async late => await this.receipt(late),
        async () => {
          const round = await this.roundOf(caller, task, request.findings);
          this.underReview(task, round);
          // A finding is about a commit: the one the reviewer read must still be the head (the store checks it again in its transaction).
          if (round.headSha !== request.sha)
            throw conflict(
              `the head of ${task} is ${round.headSha ?? 'not set yet'}, not ${request.sha}: review the head and send your findings on it`,
            );
          for (const finding of request.findings) {
            if (finding.issue !== undefined && !(await store.hasIssue(task, finding.issue)))
              throw new ApiError(
                422,
                `${finding.issue} is not an issue of ${task}: leave --issue out to raise a new one`,
                'invalid',
              );
          }
          const written = await store.submitFindings(
            { caller: reviewer, requestId },
            { task, round: round.n, sha: request.sha, findings: request.findings },
          );
          if (!written.ok)
            throw conflict(
              `${task} round ${String(round.n)} cannot take these findings: it is no longer under review, it is full, or an issue named is not its own`,
            );
          // The answer is the request record's own: a call that raced the same request answers the first call's write.
          return await this.receipt(written.value);
        },
      );
    });
  }

  /**
   * THE DESIGN ANSWER (step back after round 3): the design reviewer sends ONE decision while the round is `designing`. The first
   * answer is THE answer: the same words again are the same answer, other words are a conflict.
   */
  async submitDesign(
    caller: LoopCaller,
    requestId: string,
    rawTask: string,
    request: DesignRequest,
  ): Promise<DesignAnswer> {
    const task = this.task(rawTask);
    return await asConflict(async () => {
      const { store, authority } = this.deps;
      const round = await store.latestRoundMeta(task);
      if (round === undefined) throw new ApiError(404, `${task} has no round`, 'not-found');
      // The answer already given by THIS ferret is read before authority: the run may have moved on to the next round since, and an
      // exact retry of the call that won is the same answer, never a refusal.
      const held = await store.designs.of(task, round.generation);
      const told = (answered: number): DesignAnswer => ({
        task,
        round: answered,
        decision: request.decision,
        invariant: request.invariant,
      });
      if (isAnswered(held) && held.ferret === callerKey(caller)) {
        if (held.decision === request.decision && held.invariant === request.invariant && held.why === request.why)
          return told(held.round);
        throw conflict(`${task} already has a design answer (${held.decision}): the first answer is final`);
      }
      const verdict = await authority.mayDesign(caller, task, round.n);
      if (!verdict.allowed) throw forbidden(verdict.reason);
      if (round.state !== 'designing')
        throw conflict(
          `${task} round ${String(round.n)} is ${round.state}: a design answer is taken only while it is designing`,
        );
      const landed = await store.designs.answer(
        { caller: callerKey(caller), requestId },
        { task, generation: round.generation, round: round.n, ferret: callerKey(caller) },
        request,
        this.deps.nowMs(),
      );
      if (!landed)
        throw conflict(
          `${task} round ${String(round.n)} cannot take a design answer now (it is answered, past its time, or its head moved)`,
        );
      return told(round.n);
    });
  }

  async submitVerdict(
    caller: LoopCaller,
    requestId: string,
    rawTask: string,
    request: VerdictRequest,
  ): Promise<VerdictAnswer> {
    const task = this.task(rawTask);
    return await asConflict(async () => {
      const { store } = this.deps;
      const reviewer = callerKey(caller);
      const verdict = { reviewer, sha: request.sha, verdict: request.verdict };
      const answer = (landed: Landed): VerdictAnswer => ({ task: landed.task, round: landed.round, verdict });
      const addresses = request.addresses ?? [];
      const payload = verdictPayload(task, verdict, addresses);
      const landed = await store.replayOf(reviewer, requestId, payload);
      if (landed !== undefined) return answer(landed);
      return await orLanded(
        async () => await store.replayOf(reviewer, requestId, payload),
        answer,
        async () => {
          const round = await this.roundOf(caller, task);
          this.underReview(task, round);
          if (round.headSha !== request.sha)
            throw conflict(
              `the head of ${task} is ${round.headSha ?? 'not set yet'}, not ${request.sha}: review the head and send that`,
            );
          // A need is addressed on a LATER visit than the one that recorded it, and only a need of this task: a finding raised on
          // this very visit is the reviewer's own raise, not something to close.
          const view = await store.needView(task);
          const closed = await store.closedNeeds(task);
          // A need another seat closed on THIS visit was listed open to every seat of the visit: addressing it again is a success
          // that writes nothing more (the closure row is the first seat's). One closed on an EARLIER visit is still refused below.
          const closedNow = await store.closedNeeds(task, { round: round.n, visit: round.visit });
          for (const address of addresses) {
            const place = await store.findingPlace(task, address.finding);
            if (place === undefined)
              throw new ApiError(422, `${address.finding} is not a finding of ${task}`, 'invalid');
            if (place.round === round.n && place.visit >= round.visit)
              throw new ApiError(
                422,
                `${address.finding} was raised on this visit of round ${String(round.n)}: a need is addressed on a later visit`,
                'invalid',
              );
            // ...and only a need that is OPEN in the ledger now: not one already closed, not a note, not a duplicate (its need is the one
            // to address). Closing follows the links the dampener stored; it never guesses a sibling from the finding's key.
            if (closedNow.has(address.finding)) continue;
            const into = view.mergedInto.get(address.finding);
            const why = closed.has(address.finding)
              ? `${address.finding} is already closed`
              : into !== undefined
                ? `${address.finding} was merged into ${into}: address ${into}`
                : view.open.has(address.finding)
                  ? undefined
                  : `${address.finding} is not an open need of ${task} (it is a note, a ruled need or not yet read)`;
            if (why !== undefined) {
              const open = [...view.open].filter(id => !closed.has(id)).sort(byNumber);
              throw new ApiError(422, `${why}; open needs: ${open.length === 0 ? 'none' : open.join(', ')}`, 'invalid');
            }
          }
          // `--blocked` over small notes alone would start a fixer with nothing to fix (the judge never passes on it): the reviewer is told
          // the one word that is true. A need open from before, or a finding that is more than a small note, keeps `--blocked` as it was.
          if (request.verdict === 'blocked') {
            const raised = await store.findings(task, round.n, round.headSha ?? undefined);
            const stillOpen = [...view.open].some(id => !closed.has(id));
            if (raised.length > 0 && raised.every(isSmallNote) && !stillOpen)
              throw new ApiError(
                422,
                `${task} round ${String(round.n)} has only small notes, which never block: send --ready (the notes stay written down)`,
                'invalid',
              );
          }
          // One guarded write. The same word again is a success that stamps THIS request (so its retry answers it); another word on
          // the commit, or a round that moved on, is refused whole.
          const written = await store.recordVerdict(
            { caller: reviewer, requestId },
            { task, round: round.n, verdict, addresses },
          );
          if (written.ok) return answer(written.value);
          const given = await store.verdictOf(task, round.n, reviewer, request.sha);
          if (given !== undefined && given.verdict !== request.verdict)
            throw conflict(`you already gave ${given.verdict} on ${request.sha}: a verdict on a commit is final`);
          throw conflict(`${task} round ${String(round.n)} cannot take that verdict now: the head or the round moved`);
        },
      );
    });
  }

  /**
   * The asked round (the latest by default) with its roles and verdicts, every round's number and every issue, and ONE PAGE each of
   * the round's findings and the task's rulings (cut to what a session carries); `more` says where each goes on.
   */
  async show(rawTask: string, query: RoundQuery = {}): Promise<RoundsAnswer> {
    const task = this.task(rawTask);
    const { store } = this.deps;
    const wanted = query.round === undefined ? undefined : Number(query.round);
    const rounds = await store.roundNumbers(task);
    const record = wanted === undefined ? await store.latestRound(task) : await store.round(task, wanted);
    if (wanted !== undefined && record === undefined)
      throw new ApiError(404, `${task} has no round ${String(wanted)}`, 'not-found');
    // `end` is a list the reader has already read to its end: none of it again.
    const after = (cursor: string | undefined): number | 'end' =>
      cursor === 'end' ? 'end' : cursor === undefined ? 0 : Number(cursor);
    const findingsAfter = after(query.findingsAfter);
    const rulingsAfter = after(query.rulingsAfter);
    const findings =
      record === undefined || findingsAfter === 'end'
        ? { rows: [], next: null }
        : await store.findingsPage(task, record.n, findingsAfter);
    const rulings = rulingsAfter === 'end' ? { rows: [], next: null } : await store.rulingsPage(task, rulingsAfter);
    const round =
      record === undefined
        ? null
        : {
            n: record.n,
            headSha: record.headSha,
            state: record.state,
            startedAt: record.startedAt,
            endedAt: record.endedAt,
            missed: record.missed,
            checkpoint: record.checkpoint,
            roles: (await store.roles(task, record.n)).map(({ role, ferret, lead, startedAt }) => ({
              role,
              ferret,
              lead,
              startedAt,
            })),
            findings: [...findings.rows],
            verdicts: [...(await store.verdicts(task, record.n))],
          };
    const placed =
      record?.headSha == null ? undefined : await this.#placed(task, record.headSha).catch(() => undefined);
    return {
      task,
      rounds: [...rounds],
      round,
      issues: [...(await store.issues(task))],
      rulings: [...rulings.rows],
      more: { findings: findings.next, rulings: rulings.next },
      ...(placed === undefined || placed === '' ? {} : { placed }),
    };
  }
}

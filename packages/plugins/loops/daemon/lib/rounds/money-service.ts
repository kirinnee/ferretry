/** One money door. Admissions serialize on facts, never while stopping a ferret's lifecycle queue. */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { LoopStartInput, LoopStartAnswer } from '@ferretry/core-ferrets/contract';
import { budgetSpan, type UsageApi } from '@ferretry/plugin-usage/contract';
import type { EffectiveLimits } from '../../../contract/effective.ts';
import type { RoundRunRow } from '../../../contract/round-run.ts';
import { decideMoney, MONEY_UNKNOWN_GRACE_MS, type MoneyDecision, type MoneyRun } from './money.ts';
import { moneySource, type MoneyMember } from './money-source.ts';
import { MoneyStore, type MoneyStop } from './money-store.ts';
import type { RunStore } from './run-store.ts';
import type { TaskFacts } from './ports.ts';
import { ApiError } from '@ferretry/kernel/contract';
import type { MoneyConsent, MoneySnapshot } from '../../../contract/money.ts';

export interface RoundMoney {
  check(run: RoundRunRow, start: boolean): Promise<MoneyDecision>;
  tick(): Promise<void>;
  start<T>(facts: TaskFacts, work: () => Promise<T>): Promise<T>;
}

export interface MoneyServiceDeps {
  readonly home?: string;
  readonly store: MoneyStore;
  readonly runs: RunStore;
  readonly ferrets: FerretsApi;
  readonly usage: () => UsageApi | undefined;
  readonly facts: (task: string) => Promise<TaskFacts | undefined>;
  readonly limits: (facts: TaskFacts) => EffectiveLimits;
  readonly nowMs: () => number;
  readonly hostTimeZone: () => string;
  readonly stopRun: (run: RoundRunRow, sentence: string) => Promise<void>;
  readonly tell: (stops: readonly MoneyStop[]) => Promise<void>;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

const same = (a: MoneyRun, b: Pick<MoneyRun, 'task' | 'generation'>): boolean =>
  a.task === b.task && a.generation === b.generation;
const refused = (sentence: string): MoneyDecision => ({
  kind: 'refuse',
  sentence,
  unknownForMs: 0,
  refusal: { kind: 'needs-yes' },
});

export class MoneyService implements RoundMoney {
  #tail: Promise<unknown> = Promise.resolve();
  #tick: Promise<void> | undefined;
  readonly #lastUnknownObservation = new Map<string, number>();
  readonly #inFlight = new Set<string>();
  readonly #foreignTold = new Set<string>();
  readonly #source;
  #seeded = false;

  constructor(private readonly deps: MoneyServiceDeps) {
    this.#source = moneySource({
      usage: deps.usage,
      rememberFinal: (member, micros) => deps.store.final(member, micros),
    });
  }

  private async one<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(work, work);
    this.#tail = result.catch(() => undefined);
    return await result;
  }

  /** The run record is written under this same money queue, so two runs cannot both take the final day slot. */
  async start<T>(facts: TaskFacts, work: () => Promise<T>): Promise<T> {
    return await this.one(async () => {
      await this.seed();
      const old = await this.deps.runs.get(facts.task);
      if (old?.state === 'active') {
        const current = await this.checkLocked(old, false, facts);
        if (current.kind !== 'allow')
          throw new ApiError(409, current.sentence, 'money_refused', undefined, { money: current.refusal });
        return await work();
      }
      const held = old === undefined ? undefined : await this.deps.store.run(old.task, old.generation);
      if (held?.stopKey !== null && held?.stopKey !== undefined)
        throw new ApiError(
          409,
          'This run stopped for money. Allow more money from the app on a paired device before More rounds.',
          'money_refused',
          undefined,
          { money: { kind: 'needs-yes' } },
        );
      if (old !== undefined) await this.deps.store.finish(old);
      const run: RoundRunRow = {
        task: facts.task,
        project: facts.project,
        generation: (old?.generation ?? 0) + 1,
        startedAt: this.deps.nowMs(),
        endedAt: null,
        state: 'active',
        reason: null,
        lead: '',
        // Only identity and time are read by checkLocked; this is never stored or launched.
        config: old?.config ?? { folder: '/unused', runtimes: { builder: 'unused', reviewers: ['other'] } },
      };
      const decision = await this.checkLocked(run, true, facts);
      if (decision.kind !== 'allow')
        throw new ApiError(409, decision.sentence, 'money_refused', undefined, { money: decision.refusal });
      const result = await work();
      const stored = await this.deps.runs.get(facts.task);
      if (stored !== undefined) await this.deps.store.rememberRun(stored, facts.specDigest, facts.specVersion);
      return result;
    });
  }

  async check(run: RoundRunRow, start: boolean): Promise<MoneyDecision> {
    return await this.one(async () => {
      await this.seed();
      return await this.checkLocked(run, start);
    });
  }

  private async seed(): Promise<void> {
    if (this.#seeded) return;
    await this.deps.store.backfill();
    this.#seeded = true;
  }

  private async zone(): Promise<string | undefined> {
    try {
      const usage = this.deps.usage();
      if (usage === undefined) return undefined;
      // Same configured zone and host fallback as Usage's login-budget service, never the device's display zone.
      return (await usage.budgets()).timeZone ?? this.deps.hostTimeZone();
    } catch {
      return undefined;
    }
  }

  private async members(): Promise<readonly MoneyMember[]> {
    const members = await this.deps.store.members();
    const out: MoneyMember[] = [];
    for (const member of members) {
      if (member.closed) {
        out.push(member);
        continue;
      }
      const history = await this.deps.store.run(member.task, member.generation);
      if (history?.endedAt !== null && history?.endedAt !== undefined && history.stopKey === null) {
        if (member.endedAt === null) await this.deps.store.ended(member, history.endedAt);
        out.push({ ...member, endedAt: history.endedAt, live: false });
        continue;
      }
      let readProblem: string | undefined;
      const found = await this.deps.ferrets.get(member.id as FerretId).catch(() => {
        readProblem = 'This ferret’s state could not be read.';
        return undefined;
      });
      if (found === undefined) {
        // A lost helper admission has no intent and no process after a restart. A root's intent remains its owner.
        if (
          readProblem === undefined &&
          member.pending === 1 &&
          member.endedAt === null &&
          !this.#inFlight.has(member.id) &&
          (member.intent === null || !(await this.deps.store.intentExists(member.intent)))
        ) {
          await this.deps.store.release(member.id);
          continue;
        }
        out.push({ ...member, ...(readProblem === undefined ? {} : { readProblem }) });
        continue;
      }
      this.#inFlight.delete(member.id);
      if (member.pending === 1) await this.deps.store.observed(member);
      if (found.state === 'stopped') {
        const endedAt = member.endedAt ?? Date.parse(found.stateAt);
        if (member.endedAt === null) await this.deps.store.ended(member, endedAt);
        out.push({ ...member, live: false, endedAt });
      } else {
        // A resume invalidates the old final read before new money can be spent.
        if (member.endedAt !== null)
          await this.deps.store.admit({ ...member, live: true, endedAt: null }, member.intent ?? undefined);
        const { finalUsdMicros: _final, ...running } = member;
        out.push({ ...running, live: member.detached === 0, endedAt: null });
      }
    }
    return out;
  }

  private async checkLocked(
    run: RoundRunRow,
    start: boolean,
    givenFacts?: TaskFacts,
    excluding?: string,
  ): Promise<MoneyDecision> {
    const saved = await this.deps.store.run(run.task, run.generation);
    if (saved?.stopKey !== null && saved?.stopKey !== undefined) {
      const stop = (await this.deps.store.stops()).find(each => each.key === saved.stopKey);
      return refused(
        `${stop?.sentence ?? 'This run stopped for money.'} Allow more money, or take this ferret out of the run from the app on a paired device.`,
      );
    }
    const facts = givenFacts ?? (await this.deps.facts(run.task));
    if (facts === undefined) return refused('This task could not be read, so no new ferret may start.');
    if (saved?.specDigest !== null && saved?.specDigest !== undefined && saved.specDigest !== facts.specDigest)
      return refused('The approved spec changed. Approve the new version before starting more work.');
    const now = this.deps.nowMs();
    const zone = await this.zone();
    const day = zone === undefined ? { startMs: 0, endMs: now + 1 } : budgetSpan('daily', now, zone);
    const sessions = await this.#source.read(
      (await this.members()).filter(member => !(member.id === excluding && same(member, run))),
    );
    const key = `${run.task}:${String(run.generation)}`;
    const last = this.#lastUnknownObservation.get(key);
    const elapsed = (saved?.unknownMs ?? 0) + (last === undefined ? 0 : Math.max(0, now - last));
    const unknown =
      zone === undefined
        ? [
            ...sessions,
            {
              id: 'usage-unavailable',
              task: run.task,
              generation: run.generation,
              project: run.project,
              startedAt: now,
              endedAt: null,
              live: false,
              unknown: 'Usage’s day and spend could not be read.',
            },
          ]
        : sessions;
    const decision = decideMoney({
      run,
      runs: await this.deps.store.runs(day.startMs),
      sessions: unknown,
      limits: this.deps.limits(facts),
      now,
      day,
      start,
      unknownForMs: elapsed,
    });
    const missing = decision.kind !== 'allow' && decision.unknown === true;
    if (missing) this.#lastUnknownObservation.set(key, now);
    else this.#lastUnknownObservation.delete(key);
    if (saved !== undefined && (missing ? elapsed : 0) !== saved.unknownMs)
      await this.deps.store.unknown(run, missing ? elapsed : 0);
    if (decision.kind === 'stop') {
      const scope = decision.bound?.scope ?? 'unknown';
      const subject =
        scope === 'machine-day'
          ? 'machine'
          : scope === 'project-day'
            ? run.project
            : scope === 'task-day'
              ? run.task
              : key;
      // A cleared stop remains history. Its replacement needs a fresh request/item identity even on the same day.
      // The transaction below stamps every affected run before a lifecycle stop, so retries adopt that exact identity.
      const stopKey = `${scope}:${subject}:${scope.endsWith('-day') ? String(day.startMs) : String(run.generation)}:${crypto.randomUUID()}`;
      const affected = (await this.deps.runs.active()).filter(
        each =>
          scope === 'machine-day' ||
          (scope === 'project-day'
            ? each.project === run.project
            : scope === 'task-day'
              ? each.task === run.task
              : same(each, run)),
      );
      await this.deps.store.stop(
        {
          key: stopKey,
          scope,
          subject,
          dayStart: day.startMs,
          sentence: decision.sentence,
          at: now,
          runs: affected.map(each => ({ task: each.task, generation: each.generation, folder: each.config.folder })),
          resetsAtMs: day.endMs,
          timeZone: zone ?? 'America/Los_Angeles',
        },
        affected,
      );
    }
    return decision;
  }

  /** Called by Ferrets while it may hold its lifecycle queue. This method NEVER awaits a stop or membership stamp. */
  async admit(input: LoopStartInput): Promise<LoopStartAnswer> {
    this.#inFlight.add(input.ferret);
    let admitted = false;
    try {
      return await this.one(async () => {
        await this.seed();
        if (input.signal.aborted) return { allow: false, sentence: 'The money check timed out; nothing was started.' };
        if (input.run.home !== undefined && this.deps.home !== undefined && input.run.home !== this.deps.home) {
          const key = `${input.ferret}:${input.run.home}`;
          if (!this.#foreignTold.has(key)) {
            this.#foreignTold.add(key);
            this.deps.warn('the copied ferret belongs to a run in another home, not a run here', {
              ferret: input.ferret,
            });
          }
          return { allow: true };
        }
        const run = await this.deps.runs.get(input.run.task);
        if (run === undefined || run.generation !== input.run.generation || run.state !== 'active') {
          const held = await this.deps.store.run(input.run.task, input.run.generation);
          const stop = (await this.deps.store.stops()).find(each => each.key === held?.stopKey);
          return {
            allow: false,
            refusal: { kind: stop === undefined ? 'unknown' : 'needs-yes' },
            sentence: `${stop?.sentence ?? run?.reason?.replace(/^budget-used:?\s*/u, '') ?? 'This run is not active here.'} Allow more money, or take this ferret out of the run from the app on a paired device.`,
          };
        }
        const prior = await this.deps.store.member(input.ferret, input.run);
        // An already-live ferret has its reserve. A resume from stopped needs a new slot.
        const existing = await this.deps.ferrets.get(input.ferret as FerretId);
        const pending =
          existing === undefined ||
          (existing.state === 'starting' && (await this.deps.ferrets.handle?.(existing.id)) === undefined);
        const decision = await this.checkLocked(
          run,
          pending || existing?.state === 'stopped' || prior === undefined,
          undefined,
          pending ? input.ferret : undefined,
        );
        if (decision.kind !== 'allow') {
          if (pending && prior?.pending === 1 && existing !== undefined) {
            // A second gate refused before launch. Its record may exist, but no process spent money: end its reservation truthfully.
            await this.deps.store.ended(prior, this.deps.nowMs());
            await this.deps.store.observed(prior);
            await this.deps.store.final({ ...prior, endedAt: this.deps.nowMs() }, prior.startUsdMicros ?? 0);
          }
          return { allow: false, sentence: decision.sentence, refusal: decision.refusal };
        }
        if (input.signal.aborted) return { allow: false, sentence: 'The money check timed out; nothing was started.' };
        let baseline = prior?.startUsdMicros ?? 0;
        if (prior === undefined && existing !== undefined && !pending) {
          const read = (await this.deps.usage()?.sessionSpend([input.ferret]))?.get(input.ferret);
          if (
            read?.status !== 'read' ||
            read.cost.unpricedCalls > 0 ||
            read.readAtMs === undefined ||
            read.readAtMs < Date.parse(existing.stateAt)
          )
            return {
              allow: false,
              sentence: 'The spend at the start of this membership is not known yet.',
              refusal: { kind: 'unknown' },
            };
          baseline = read.cost.usdMicros;
        }
        if (input.signal.aborted)
          return {
            allow: false,
            sentence: 'The money check timed out; nothing was started.',
            refusal: { kind: 'unknown' },
          };
        await this.deps.store.admit(
          {
            id: input.ferret,
            task: run.task,
            generation: run.generation,
            project: run.project,
            startedAt: prior?.startedAt ?? this.deps.nowMs(),
            startUsdMicros: baseline,
            endedAt: null,
            live: true,
          },
          input.intent,
        );
        if (input.signal.aborted && existing === undefined) {
          await this.deps.store.release(input.ferret);
          return {
            allow: false,
            sentence: 'The money check timed out; nothing was started.',
            refusal: { kind: 'unknown' },
          };
        }
        admitted = true;
        return { allow: true };
      });
    } finally {
      if (!admitted) this.#inFlight.delete(input.ferret);
    }
  }

  async release(ferret: string): Promise<void> {
    await this.one(async () => {
      if ((await this.deps.ferrets.get(ferret as FerretId)) !== undefined) return;
      await this.deps.store.release(ferret);
      this.#inFlight.delete(ferret);
    });
  }

  async membership(ferret: string, signal: AbortSignal): Promise<'known' | 'none'> {
    return await this.one(async () => {
      await this.seed();
      if (signal.aborted) throw new Error('the membership check timed out');
      return (await this.deps.store.member(ferret)) === undefined ? 'none' : 'known';
    });
  }

  async snapshot(task: string): Promise<MoneySnapshot> {
    const run = await this.deps.runs.get(task);
    if (run === undefined) throw new ApiError(404, 'This task has no run.', 'not-found');
    const facts = await this.deps.facts(task);
    if (facts === undefined || !facts.specApproved)
      throw new ApiError(409, 'Approve the current spec before allowing more money.', 'version-conflict');
    const version = facts.specVersion ?? Number(/^([1-9][0-9]*):/u.exec(facts.specDigest ?? '')?.[1]);
    if (!Number.isSafeInteger(version) || version < 1)
      throw new ApiError(503, 'The current spec version could not be read.', 'unavailable');
    const amount = (limits: EffectiveLimits): number =>
      Math.min(
        limits.runUsd.value,
        limits.loopUsdPerDay.value,
        limits.projectUsdPerDay.value,
        limits.machineUsdPerDay.value,
      );
    const amountUsd = amount(this.deps.limits(facts));
    const settingUsd = amount(this.deps.limits({ ...facts, ownerMoneyApproved: false }));
    const saved = await this.deps.store.run(task, run.generation);
    const stop = (await this.deps.store.stops()).find(each => each.key === saved?.stopKey);
    return {
      task,
      generation: run.generation,
      version,
      amountUsd,
      settingUsd,
      sentence: stop?.sentence ?? `May use up to $${amountUsd.toFixed(2)}. Today’s spend still counts.`,
    };
  }

  private async matching(task: string, consent: MoneyConsent): Promise<RoundRunRow> {
    const current = await this.snapshot(task);
    if (
      current.version !== consent.version ||
      current.generation !== consent.generation ||
      current.amountUsd !== consent.amountUsd
    )
      throw new ApiError(409, 'The run, version or amount changed. Read it again.', 'version-conflict');
    const run = await this.deps.runs.get(task);
    if (run === undefined || run.generation !== consent.generation)
      throw new ApiError(409, 'The run changed. Read it again.', 'version-conflict');
    return run;
  }

  /** The route has claimed the person's proof. This releases a hold, never restarts work or resets a day's spend. */
  async allow(task: string, consent: MoneyConsent): Promise<void> {
    await this.one(async () => {
      await this.seed();
      const run = await this.matching(task, consent);
      const saved = await this.deps.store.run(task, run.generation);
      if (saved?.stopKey === null || saved?.stopKey === undefined)
        throw new ApiError(409, 'This run has no money hold to allow.', 'conflict');
      const facts = await this.deps.facts(task);
      if (facts === undefined) throw new ApiError(503, 'The task could not be read.', 'unavailable');
      await this.deps.store.finish(run);
      const probe = { ...run, generation: run.generation + 1, startedAt: this.deps.nowMs() };
      const decision = await this.checkLocked(probe, true, facts);
      if (decision.kind !== 'allow')
        throw new ApiError(409, decision.sentence, 'money_refused', undefined, { money: decision.refusal });
      await this.matching(task, consent);
      await this.deps.store.clearStop(run, this.deps.nowMs());
    });
  }

  /** Freeze the last snapshot immediately. Clearing the core stamp happens after releasing the money queue. */
  async detach(task: string, consent: MoneyConsent, ferret: string): Promise<void> {
    await this.one(async () => {
      await this.seed();
      const run = await this.matching(task, consent);
      const member = await this.deps.store.member(ferret, run);
      if (member === undefined) throw new ApiError(404, 'This ferret is not in that run.', 'not-found');
      if (!member.closed) {
        await this.deps.store.ended(member, this.deps.nowMs());
        await this.deps.store.closeMembership(
          member,
          member.finalUsdMicros ?? this.#source.latestRaw(ferret),
          member.finalUsdMicros === undefined || member.finalPartial === true,
        );
      }
    });
    const found = await this.deps.ferrets.get(ferret as FerretId);
    if (found?.loopRunUnreadable || (found?.loopRun?.task === task && found.loopRun.generation === consent.generation))
      await this.deps.ferrets.setLoopRun?.(found.id, undefined);
  }

  /** Queue order: snapshot/decide in the money queue, release it, THEN enter any Ferrets lifecycle queue. */
  async tick(): Promise<void> {
    if (this.#tick !== undefined) return await this.#tick;
    this.#tick = this.tickOnce().finally(() => {
      this.#tick = undefined;
    });
    return await this.#tick;
  }

  private async tickOnce(): Promise<void> {
    const active = await this.deps.runs.active();
    if (active.length > 0) await this.one(async () => await this.seed());
    if (active.length === 0 && (await this.deps.store.members()).length === 0) return;
    await this.upgrade(active);
    for (const run of active) {
      try {
        const facts = await this.deps.facts(run.task);
        await this.deps.store.rememberRun(run, facts?.specDigest, facts?.specVersion);
        await this.check(run, false);
      } catch {
        this.deps.warn('the task’s money could not be checked; no new member may start', { task: run.task });
      }
    }
    const stops = await this.deps.store.stops();
    // Never call stop while holding #tail: a helper's start may already be awaiting our admission on that same queue.
    for (const run of active) {
      const money = await this.deps.store.run(run.task, run.generation);
      const stop = stops.find(each => each.key === money?.stopKey);
      if (stop !== undefined) await this.deps.stopRun(run, stop.sentence);
    }
    for (const member of await this.deps.store.members()) {
      if (member.closed) {
        const found = await this.deps.ferrets.get(member.id as FerretId);
        const latest = found?.loopRunUnreadable ? await this.deps.store.member(member.id) : undefined;
        if (
          (found?.loopRun?.task === member.task && found.loopRun.generation === member.generation) ||
          (found?.loopRunUnreadable && latest?.closed && same(latest, member))
        )
          await this.deps.ferrets.setLoopRun?.(found.id, undefined);
        continue;
      }
      const money = await this.deps.store.run(member.task, member.generation);
      const run = await this.deps.runs.get(member.task);
      if (money?.stopKey !== null && money?.stopKey !== undefined) {
        const found = await this.deps.ferrets.get(member.id as FerretId);
        if (member.detached === 0 && found !== undefined && found.loopRun === undefined && !found.loopRunUnreadable) {
          await this.deps.ferrets.setLoopRun?.(found.id, { task: member.task, generation: member.generation });
          this.deps.warn('a missing run stamp was restored for a money-stopped member', { ferret: member.id });
        }
        if (member.detached === 0 && found !== undefined && found.state !== 'stopped')
          await this.deps.ferrets.stop(
            member.id as FerretId,
            'polite',
            stops.find(stop => stop.key === money.stopKey)?.sentence ?? 'Stopped for money.',
          );
      } else if (run !== undefined && (run.generation !== member.generation || run.state !== 'active')) {
        if (run.generation === member.generation) await this.deps.store.finish(run);
        const history = await this.deps.store.run(member.task, member.generation);
        const endedAt = history?.endedAt ?? run.endedAt ?? this.deps.nowMs();
        if (member.endedAt === null) await this.deps.store.ended(member, endedAt);
        const [reading] = await this.#source.read([{ ...member, live: false, endedAt }]);
        const after = await this.deps.store.member(member.id, member);
        const key = `closing:${member.task}:${String(member.generation)}`;
        const now = this.deps.nowMs();
        const last = this.#lastUnknownObservation.get(key);
        const elapsed = (history?.unknownMs ?? 0) + (last === undefined ? 0 : Math.max(0, now - last));
        this.#lastUnknownObservation.set(key, now);
        await this.deps.store.unknown(member, elapsed);
        if (!member.closed) {
          if (after?.finalUsdMicros !== undefined)
            await this.deps.store.closeMembership(member, after.finalUsdMicros, false);
          else if (elapsed >= MONEY_UNKNOWN_GRACE_MS)
            await this.deps.store.closeMembership(
              member,
              reading?.usdMicros === undefined ? undefined : reading.usdMicros + (member.startUsdMicros ?? 0),
              true,
            );
          else continue;
        }
        const found = await this.deps.ferrets.get(member.id as FerretId);
        if (found?.loopRun?.task === member.task && found.loopRun.generation === member.generation)
          await this.deps.ferrets.setLoopRun?.(found.id, undefined);
      }
    }
    await this.deps.tell(stops);
  }

  /** Lifecycle stamps happen OUTSIDE the money queue, so a concurrent resume may ask admission without deadlocking. */
  private async upgrade(active: readonly RoundRunRow[]): Promise<void> {
    if (active.length === 0) return;
    const activeKeys = new Set(active.map(run => `${run.task}:${String(run.generation)}`));
    const roots = (await this.deps.store.members()).filter(
      member => !member.closed && activeKeys.has(`${member.task}:${String(member.generation)}`),
    );
    const roster = await this.deps.ferrets.list();
    const memberships = new Map(roots.map(member => [member.id, { task: member.task, generation: member.generation }]));
    for (let pass = 0; pass <= roster.length; pass += 1) {
      let grew = false;
      for (const ferret of roster) {
        if (memberships.has(ferret.id) || ferret.parent === undefined) continue;
        const run = memberships.get(ferret.parent);
        if (run !== undefined) {
          memberships.set(ferret.id, run);
          grew = true;
        }
      }
      if (!grew) break;
    }
    for (const [id, membership] of memberships) {
      try {
        const found = await this.deps.ferrets.get(id as FerretId);
        if (found === undefined) {
          this.deps.warn('a loop ferret could not be read during the update', { ferret: id });
          continue;
        }
        const activeRun = active.find(run => same(run, membership));
        if (activeRun === undefined) continue;
        if (found.loopRun === undefined) {
          await this.deps.ferrets.setLoopRun?.(found.id, membership);
          this.deps.warn('a missing run stamp was restored from the run’s member rows', { ferret: id });
        }
        if (!(await this.deps.store.member(id, membership)))
          await this.deps.store.admit({
            id,
            ...membership,
            project: activeRun.project,
            startedAt: Date.parse(found.createdAt),
            endedAt: found.state === 'stopped' ? Date.parse(found.stateAt) : null,
            live: found.state !== 'stopped',
          });
      } catch {
        this.deps.warn('a loop ferret could not be stamped during the update', { ferret: id });
      }
    }
  }
}

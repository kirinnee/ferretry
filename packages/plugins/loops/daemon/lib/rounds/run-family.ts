/**
 * EVERY END OF A LOOP STOPS ITS HELPERS TOO. A run that passed, completed, stopped or tripped takes its family with it: its role
 * ferrets (of all its rounds) and everybody started below them. Stopping is polite: the folder, the branch and unsaved files stay.
 *
 * The end is WRITTEN FIRST; then a look stops who still lives, and every tick for a day looks again, so a stop that failed, a restart
 * and a new run of the same task are all caught by the same look, from the rows and Ferrets' own records alone.
 *
 * LEFT ALONE is only:
 *  - a ferret a person started, or whose newest start or revive is the owner's, whenever that was;
 *  - one that somebody OUTSIDE the family (the lead with resume, the Board) started again AFTER the end. The ACTOR decides, not only the
 *    time: one a MEMBER started after the end stays only if that member stays. The daemon's recovery, a reboot and the Warden only bring
 *    back what was: the start before theirs decides. A message starts nobody but the owner's own, and that is the owner;
 *  - one that leads a run that goes on, or that ended later, with everybody below it: that run answers for them, and a lead is not cut off
 *    at the moment it is told how its own run ended;
 *  - a helper whose causes cannot be read: that one alone, and it is logged. Doubt about one ferret never spares the others.
 * The lead of the run and what the lead started itself are never family.
 *
 * WHAT A LOOK COSTS, only while a run ended within a day: one read of the living ferrets, one bounded read of the roles per ended run
 * (`ended-runs.ts`), and the causes of each LIVING member; a member that was stopped costs nothing any more.
 */
import type { RoundRunRow } from '../../../contract/index.ts';
import type { EndedRun, EndedRuns, RunRole } from './ended-runs.ts';

/** A ferret that is not stopped (one that still waits to start counts too). */
export interface LivingFerret {
  readonly id: string;
  readonly name: string;
  readonly folder: string | undefined;
  /** A person started it. */
  readonly person: boolean;
}

/**
 * Who started or revived a ferret last; a revive by the daemon, the Warden or a reboot is passed over. `machine`: a FIRST start by a plugin
 * or the daemon. `plugin`: a plugin (the Board) revived it. `recovered`: only such passed-over revives can be seen, the oldest at `at`.
 */
export type LastStart =
  | {
      readonly kind: 'known';
      readonly at: number;
      readonly by: 'owner' | 'machine' | 'plugin' | 'recovered' | { readonly ferret: string };
    }
  | { readonly kind: 'unknown'; readonly why: string };

export interface RoundFamily {
  living(): Promise<readonly LivingFerret[]>;
  /** Whether `ferret` is `root` or was started below it, archived ferrets in between included. */
  below(root: string, ferret: string): boolean;
  lastStart(ferret: string): Promise<LastStart>;
  /** Stops it politely. `still` is asked again right before, in the ferret's own queue: anything but yes stops nothing. Answers whether it stopped. */
  stop(ferret: string, reason: string, still: () => Promise<boolean>): Promise<boolean>;
}

export interface RunFamilyDeps {
  readonly ended: Pick<EndedRuns, 'since' | 'roles'>;
  readonly active: () => Promise<readonly Pick<RoundRunRow, 'lead'>[]>;
  readonly family: RoundFamily;
  readonly nowMs: () => number;
  /** Calls `fire` after `ms`; answers how to call it off. */
  readonly after: (ms: number, fire: () => void) => () => void;
  /** One log line that is no warning. */
  readonly info: RunFamilyDeps['warn'];
  readonly warn: (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>) => void;
}

/** How long after its end a run is looked at: a computer that slept or a daemon that was off still catches it. */
const FAMILY_LOOK_MS = 24 * 60 * 60_000;
/** A look waits this long for its stops; a slower one goes on by itself and holds back no other loop. */
const STOPS_WAIT_MS = 15_000;
/** Reading who is told about at the end never holds the end back for longer. */
const NAMES_WAIT_MS = 5_000;
/** A ROLE whose causes cannot be read is still stopped right after the end, as every end did before (its start is on the run's own rows). */
const FRESH_END_MS = 60_000;

const STOPPED_WITH_RUN = 'the loop it worked for has ended';

/** The family of one ended run: `has` is asked about ferrets that live and about who started them. */
interface Family {
  readonly run: Pick<EndedRun, 'task' | 'generation' | 'endedAt'>;
  readonly isRole: (ferret: string) => boolean;
  readonly has: (ferret: string) => boolean;
}

export class RunFamily {
  /** Ferrets whose stop has not come back yet: never asked twice at once. */
  readonly #stopping = new Set<string>();
  /** Said once per ferret and kind, not at every tick. */
  readonly #warned = new Set<string>();

  constructor(private readonly deps: RunFamilyDeps) {}

  /** One look at every run that ended within a day. It never throws and waits at most {@link STOPS_WAIT_MS} for the stops. */
  async look(): Promise<void> {
    try {
      const ended = await this.deps.ended.since(this.deps.nowMs() - FAMILY_LOOK_MS);
      if (ended.length === 0) return;
      const living = await this.deps.family.living();
      if (living.length === 0) return;
      const active = (await this.deps.active()).map(run => run.lead);
      const looks = ended.map(async run => {
        const newer = ended.flatMap(other => (other.lead !== null && other.endedAt > run.endedAt ? [other.lead] : []));
        const family = this.familyOf(run, await this.deps.ended.roles(run), [...active, ...newer]);
        const members = living.filter(each => family.has(each.id));
        const stops = await Promise.all(members.map(async each => await this.stop(family, each)));
        const names = members.filter((_each, at) => stops[at] === true).map(each => each.name);
        // The lead is told at the end; a stop at a later look (after a restart or an update too) is found here.
        if (names.length > 0)
          this.deps.info('ferrets of an ended loop were stopped', { task: run.task, ferrets: names.join(', ') });
      });
      await this.within(STOPS_WAIT_MS, Promise.allSettled(looks).then(this.report));
    } catch (error) {
      this.deps.warn('the ferrets of the ended loops could not be looked at', { error: String(error) });
    }
  }

  /** The living helpers (no roles) a run that ends NOW takes with it, for the line its lead reads. It never throws: no answer is no line. */
  async helpersOf(run: Pick<RoundRunRow, 'task' | 'generation'>): Promise<readonly LivingFerret[]> {
    const read = async (): Promise<readonly LivingFerret[]> => {
      const roles = await this.deps.ended.roles(run);
      if (roles.length === 0) return [];
      const active = (await this.deps.active()).map(each => each.lead);
      const family = this.familyOf({ ...run, endedAt: this.deps.nowMs() }, roles, active);
      const helpers = (await this.deps.family.living()).filter(each => family.has(each.id) && !family.isRole(each.id));
      const stops = await Promise.all(helpers.map(async each => await this.goes(family, each)));
      return helpers.filter((_each, at) => stops[at] === true);
    };
    try {
      return (await this.within(NAMES_WAIT_MS, read())) ?? [];
    } catch (error) {
      this.deps.warn('the helpers of an ending loop could not be named', { task: run.task, error: String(error) });
      return [];
    }
  }

  private readonly report = (looks: readonly PromiseSettledResult<void>[]): void => {
    for (const look of looks)
      if (look.status === 'rejected')
        this.deps.warn('the ferrets of an ended loop could not be looked at', { error: String(look.reason) });
  };

  /** `leading`: the leads of the runs that go on or ended later. Only one that is itself in the family takes its own part out of it. */
  private familyOf(run: Family['run'], roles: readonly RunRole[], leading: readonly string[]): Family {
    const { below } = this.deps.family;
    const ids = new Set(roles.map(role => role.ferret));
    const under = (roots: Iterable<string>, ferret: string): boolean => {
      for (const root of roots) if (root === ferret || below(root, ferret)) return true;
      return false;
    };
    const apart = new Set([...roles.map(role => role.lead), ...leading].filter(lead => under(ids, lead)));
    return {
      run,
      isRole: ferret => ids.has(ferret),
      has: ferret => under(ids, ferret) && !under(apart, ferret),
    };
  }

  /** Whether it was stopped now. */
  private async stop(family: Family, ferret: LivingFerret): Promise<boolean> {
    if (this.#stopping.has(ferret.id)) return false;
    this.#stopping.add(ferret.id);
    try {
      if (!(await this.goes(family, ferret))) return false;
      return await this.deps.family.stop(ferret.id, STOPPED_WITH_RUN, async () => await this.goes(family, ferret));
    } catch (error) {
      // The run's end stands and the others are stopped; the next tick asks again.
      this.warnOnce(`stop:${ferret.id}`, 'a ferret of an ended loop could not be stopped yet; it is tried again', {
        task: family.run.task,
        ferret: ferret.id,
        error: String(error),
      });
      return false;
    } finally {
      this.#stopping.delete(ferret.id);
    }
  }

  /** Whether the ended run takes this member with it (see LEFT ALONE above). */
  private async goes(family: Family, ferret: LivingFerret): Promise<boolean> {
    return !ferret.person && (await this.wentWith(family, ferret.id, new Set()));
  }

  /** The same by the records alone, so it can be asked about the member that started another one. */
  private async wentWith(family: Family, ferret: string, asked: Set<string>): Promise<boolean> {
    asked.add(ferret);
    const { endedAt } = family.run;
    const last = await this.deps.family.lastStart(ferret);
    if (last.kind === 'unknown' || (last.by === 'recovered' && last.at > endedAt)) {
      if (family.isRole(ferret) && this.deps.nowMs() - endedAt <= FRESH_END_MS) return true;
      this.warnOnce(
        `causes:${ferret}`,
        'a helper of an ended loop is left running: who started it last cannot be read',
        {
          task: family.run.task,
          ferret,
          why: last.kind === 'unknown' ? last.why : 'only recoveries after the end are kept',
        },
      );
      return false;
    }
    if (last.by === 'owner') return false;
    if (last.by === 'machine' || last.at <= endedAt) return true;
    if (typeof last.by === 'string' || !family.has(last.by.ferret)) return false;
    return asked.has(last.by.ferret) || (await this.wentWith(family, last.by.ferret, asked));
  }

  private warnOnce(key: string, ...said: Parameters<RunFamilyDeps['warn']>): void {
    if (this.#warned.has(key)) return;
    this.#warned.add(key);
    this.deps.warn(...said);
  }

  /** `work`, or `undefined` when it takes longer than `ms` (it goes on by itself; a late failure of it is said by whoever does it). */
  private async within<T>(ms: number, work: Promise<T>): Promise<T | undefined> {
    let cancel = (): void => {};
    const late = new Promise<undefined>(resolve => {
      cancel = this.deps.after(ms, () => resolve(undefined));
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      cancel();
    }
  }
}

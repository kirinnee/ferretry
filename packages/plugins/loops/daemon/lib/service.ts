/**
 * THE VERBS (PLAN §5). `fy loop` is the ONLY agent door; every act checks the caller here (`authority.ts`) because a config
 * file's `loosens` has no actor. Every change to a loop's DEFINITION goes through the kernel's config writer, which applies a
 * tightening at once and HOLDS a loosening for the owner (judged by `loosens.ts`, default-deny, and by Gate for who is asking):
 * so this code never decides what loosens, it only says who may ask. A write answers `applied` or `held`, never a bare ok.
 *
 * Rows hold what files cannot: pause, halted, done, and who created the loop. `stop` writes `enabled: false` AND the row, so a
 * reboot agrees.
 */
import { ApiError, type ConfigPort } from '@ferretry/kernel/contract';
import { instantFromEpochMs, isIsoInstant } from '@ferretry/std';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  effectiveLimits,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  type LoopEditRequest,
  type LoopFile,
  LoopFileSchema,
  LOOPS_CONFIG,
  type LoopListQuery,
  type LoopNewRequest,
  type LoopRow,
  type LoopSummary,
  LoopSummarySchema,
  type LoopTightenRequest,
  type LoopWriteAnswer,
  loopTemplate,
  type Page,
  LoopIdSchema,
} from '../../contract/index.ts';
import { type Authority, type LoopAct, MAX_LOOPS_PER_FERRET } from './authority.ts';
import { callerKey, type LoopCaller } from './caller.ts';
import type { Reconciler } from './reconcile.ts';
import { answerOf, loopRow } from './rows.ts';
import type { LoopRecord, LoopsStore } from './store.ts';

type Writes = Pick<ConfigPort, 'collection' | 'etag' | 'file' | 'fileState' | 'write'>;

export interface ServiceDeps {
  readonly store: LoopsStore;
  readonly config: Writes;
  readonly authority: Authority;
  readonly reconciler: Reconciler;
}

/** A name for a loop's file from its title: lower-case words joined by `-`, at most 48 characters, never empty. */
export const slugOf = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48)
    .replace(/-+$/u, '') || 'loop';

const NUMBERS: readonly (readonly ['budget' | 'stop', string])[] = [
  ['budget', 'minutes'],
  ['budget', 'runsPerDay'],
  ['budget', 'usdPerDay'],
  ['budget', 'usdPerRun'],
  ['budget', 'concurrent'],
  ['stop', 'maxRuns'],
  ['stop', 'haltAfter'],
];

const forbidden = (reason: string): ApiError => new ApiError(403, reason, 'forbidden');

/** A request's `null` means "remove this optional key" in a patch; the kernel's patch removes a key given `undefined`. */
const asPatch = (edit: LoopEditRequest): Record<string, unknown> =>
  Object.fromEntries(Object.entries(edit).map(([key, value]) => [key, value === null ? undefined : value]));

/** A loop file as a patch: no empty sections, so the YAML a person opens is short. */
const compact = (file: LoopFile): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(file)) {
    if (value === undefined) continue;
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0)
      continue;
    out[key] = value;
  }
  return out;
};

export class LoopsService {
  constructor(private readonly deps: ServiceDeps) {}

  // ── reads ───────────────────────────────────────────────────────────────────────────────────────────────────────

  private definitionOf(slug: string): LoopFile | undefined {
    return this.deps.config.collection(LOOPS_CONFIG).get(slug);
  }

  private async record(id: string): Promise<LoopRecord> {
    const parsed = LoopIdSchema.safeParse(id.startsWith('~') ? id.slice(1) : id);
    const found = parsed.success ? await this.deps.store.byId(parsed.data) : undefined;
    if (found === undefined) throw new ApiError(404, `no loop ${id}`, 'not-found');
    return found;
  }

  async list(
    query: Pick<LoopListQuery, 'project' | 'limit'> & { readonly cursor?: string | undefined },
  ): Promise<Page<LoopRow>> {
    const after = query.cursor === undefined ? 0 : Number(query.cursor);
    if (!Number.isSafeInteger(after) || after < 0) throw new ApiError(400, 'the cursor is not usable', 'invalid');
    const records = await this.deps.store.page(query.project, after, query.limit);
    // A loop with no file in effect (a creation still waiting for the owner) has nothing to show yet.
    const rows = records.flatMap(record => {
      const definition = this.definitionOf(record.slug);
      return definition === undefined ? [] : [loopRow(record, definition)];
    });
    const last = records.at(-1);
    return { rows, nextCursor: records.length < query.limit || last === undefined ? null : String(last.seq) };
  }

  /**
   * The list the app draws: a page of loops, each one's summary (today's runs and spend against its effective daily limits, and how its
   * last run ended) from ONE statement (`LoopsStore.summaries`), and no other read. `dayStartMs` is the VIEWER's midnight; absent, the
   * last 24 hours, so a caller that names no zone is never given the daemon's.
   */
  async listWithSummaries(
    query: Pick<LoopListQuery, 'project' | 'limit' | 'dayStart'> & { readonly cursor?: string | undefined },
    nowMs: number,
  ): Promise<{ readonly page: Page<LoopRow>; readonly summaries: Record<string, LoopSummary> }> {
    const page = await this.list(query);
    const dayStartMs = query.dayStart === undefined ? nowMs - 24 * 3_600_000 : Date.parse(query.dayStart);
    const stored = await this.deps.store.summaries(
      page.rows.map(row => row.id),
      dayStartMs,
    );
    const machine = this.deps.config.file(LOOP_CEILING_CONFIG) ?? DEFAULT_MACHINE_LOOP_CEILING;
    const summaries: Record<string, LoopSummary> = {};
    for (const row of page.rows) {
      const found = stored.get(row.id);
      const project =
        this.deps.config.collection(LOOP_PROJECTS_CONFIG).get(row.project) ?? DEFAULT_PROJECT_LOOP_SETTINGS;
      const limits = effectiveLimits(row.definition, project, machine);
      summaries[row.id] = LoopSummarySchema.parse({
        runsToday: found?.runsToday ?? 0,
        usdToday: found?.usdToday ?? null,
        runsCap: limits.loopRunsPerDay.value,
        usdCap: limits.loopUsdPerDay.value,
        last:
          found === undefined || found.last === null
            ? null
            : { ...found.last, endedAt: found.last.endedAt === null ? null : instantFromEpochMs(found.last.endedAt) },
      });
    }
    return { page, summaries };
  }

  async show(id: string): Promise<LoopRow | undefined> {
    const parsed = LoopIdSchema.safeParse(id.startsWith('~') ? id.slice(1) : id);
    const record = parsed.success ? await this.deps.store.byId(parsed.data) : undefined;
    const definition = record === undefined ? undefined : this.definitionOf(record.slug);
    return record === undefined || definition === undefined ? undefined : loopRow(record, definition);
  }

  /**
   * "Run now": the loop must exist; the runner that would start the run is L2's, so until it lands this says so and changes nothing.
   */
  async runNow(id: string): Promise<never> {
    await this.record(id);
    throw new ApiError(501, 'the runner is not built yet', 'not-built');
  }

  // ── who may ─────────────────────────────────────────────────────────────────────────────────────────────────────

  private async allow(caller: LoopCaller, act: LoopAct, loop?: LoopRecord): Promise<void> {
    const verdict = await this.deps.authority.may(caller, act, loop);
    if (!verdict.allowed) throw forbidden(verdict.reason);
  }

  // ── new ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * A new loop: the row first (it holds the creator and allocates `L12`), then the file. A ferret's loop is written
   * `enabled: true` and is HELD whole (a creation always loosens), so one owner OK covers creating it and switching it on;
   * the owner's is written off, for them to read and switch on. A write that is refused takes its row back.
   */
  async create(caller: LoopCaller, requestId: string, request: LoopNewRequest): Promise<LoopWriteAnswer> {
    await this.allow(caller, 'new');
    const template = request.template === undefined ? undefined : loopTemplate(request.template);
    const draft = {
      ...template?.body,
      ...(request.title === undefined ? {} : { title: request.title }),
      ...(request.goal === undefined ? {} : { goal: request.goal }),
      ...(request.brief === undefined ? {} : { brief: request.brief }),
      ...(request.on === undefined ? {} : { on: request.on }),
      ...(request.tz === undefined ? {} : { tz: request.tz }),
      ...(request.card === undefined ? {} : { card: request.card }),
    };
    const parsed = LoopFileSchema.safeParse({
      ...draft,
      project: request.project,
      runtime: request.runtime,
      enabled: caller.kind === 'ferret',
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ApiError(
        400,
        `the loop is not usable: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
        'invalid',
      );
    }
    const file = parsed.data;
    const slug = await this.freeSlug(request.slug ?? slugOf(file.title), request.slug !== undefined);
    const creator = callerKey(caller);
    const cap = caller.kind === 'ferret' ? MAX_LOOPS_PER_FERRET : 1_000_000;
    const made = await this.deps.store.write(
      { caller: creator, requestId, payload: { slug, project: file.project, creator } },
      [
        {
          sql: `INSERT INTO loops (slug, project, creator) SELECT ?, ?, ? WHERE (SELECT count(*) FROM loops WHERE creator = ?) < ?
                  ON CONFLICT (slug) DO NOTHING RETURNING id`,
          params: [slug, file.project, creator, creator, cap],
          expectChanges: 1,
          returning: true,
        },
      ],
      { entity: 'loop', id: slug },
    );
    if (!made.ok)
      throw new ApiError(
        409,
        `cannot make ${slug}: that name is taken, or you already made ${String(MAX_LOOPS_PER_FERRET)} loops`,
        'conflict',
      );
    const record = await this.deps.store.bySlug(slug);
    if (record === undefined) throw new ApiError(503, 'the new loop could not be read back', 'unavailable');
    const outcome = await this.deps.config.write(LOOPS_CONFIG, slug, { patch: compact(file) }, { ifMatch: 'absent' });
    if (outcome.kind === 'refused' || outcome.kind === 'conflict') {
      await this.deps.store.write(
        { caller: creator, requestId: `undo:${requestId}`, payload: { slug } },
        [{ sql: 'DELETE FROM loops WHERE slug = ? AND config_etag IS NULL AND creator = ?', params: [slug, creator] }],
        { entity: 'loop', id: slug },
      );
    }
    const answer = answerOf(record, outcome);
    await this.deps.reconciler.slug(slug);
    return answer;
  }

  private async freeSlug(wanted: string, exact: boolean): Promise<string> {
    const taken = async (slug: string): Promise<boolean> =>
      this.deps.config.collection(LOOPS_CONFIG).has(slug) || (await this.deps.store.bySlug(slug)) !== undefined;
    if (!(await taken(wanted))) return wanted;
    if (exact) throw new ApiError(409, `a loop named ${wanted} exists`, 'conflict');
    for (let n = 2; n < 50; n += 1) {
      const next = `${wanted.slice(0, 44)}-${String(n)}`;
      if (!(await taken(next))) return next;
    }
    throw new ApiError(409, `too many loops named ${wanted}`, 'conflict');
  }

  // ── edit / tighten ──────────────────────────────────────────────────────────────────────────────────────────────

  /** Changes of the creator's own loop; whatever loosens waits for the owner (default-deny), so an ON loop never changes unattended. */
  async edit(caller: LoopCaller, id: string, edit: LoopEditRequest): Promise<LoopWriteAnswer> {
    const loop = await this.record(id);
    await this.allow(caller, 'edit', loop);
    return await this.patchFile(loop, asPatch(edit));
  }

  /** Lowers numbers. Anything that is not STRICTLY tighter than now is refused here ("use edit"), so this verb can never loosen. */
  async tighten(caller: LoopCaller, id: string, request: LoopTightenRequest): Promise<LoopWriteAnswer> {
    const loop = await this.record(id);
    await this.allow(caller, 'tighten', loop);
    const current = this.definitionOf(loop.slug);
    if (current === undefined) throw new ApiError(409, `${loop.id} has no file in effect to tighten`, 'conflict');
    const budget: Record<string, unknown> = { ...current.budget };
    const stop: Record<string, unknown> = { ...current.stop };
    const target = { budget, stop };
    for (const [section, key] of NUMBERS) {
      const wanted = (request[section] as Record<string, unknown> | undefined)?.[key];
      if (wanted === undefined) continue;
      const now = target[section][key];
      if (typeof wanted !== 'number' || (typeof now === 'number' && wanted >= now))
        throw new ApiError(
          422,
          `${section}.${key} is ${String(now)} now: tighten only lowers it (use edit to change more)`,
          'invalid',
        );
      target[section][key] = wanted;
    }
    const until = request.stop?.until;
    if (until !== undefined) {
      const now = current.stop.until;
      if (
        !isIsoInstant(until) ||
        (typeof now === 'string' && isIsoInstant(now) && Date.parse(until) >= Date.parse(now))
      )
        throw new ApiError(422, 'stop.until is earlier or absent: tighten only moves it earlier', 'invalid');
      stop.until = until;
    }
    return await this.patchFile(loop, { budget, stop });
  }

  private async patchFile(loop: LoopRecord, patch: Record<string, unknown>): Promise<LoopWriteAnswer> {
    const { config } = this.deps;
    if (config.fileState(LOOPS_CONFIG, loop.slug).state === 'absent')
      throw new ApiError(409, `${loop.id} has no file yet (a new loop waits for the owner)`, 'conflict');
    const ifMatch = await config.etag(LOOPS_CONFIG, loop.slug);
    const outcome = await config.write(LOOPS_CONFIG, loop.slug, { patch }, { ifMatch });
    const answer = answerOf(loop, outcome);
    await this.deps.reconciler.slug(loop.slug);
    return answer;
  }

  // ── pause / resume / stop ───────────────────────────────────────────────────────────────────────────────────────

  async pause(caller: LoopCaller, requestId: string, id: string): Promise<LoopWriteAnswer> {
    const loop = await this.record(id);
    await this.allow(caller, 'pause', loop);
    return await this.moveRow(caller, requestId, loop, 'paused', ['on'], 'is not on, so there is nothing to pause');
  }

  /** The owner's: a paused, halted or finished loop starts from now, if its file still has it switched on. */
  async resume(caller: LoopCaller, requestId: string, id: string): Promise<LoopWriteAnswer> {
    const loop = await this.record(id);
    await this.allow(caller, 'resume', loop);
    if (this.definitionOf(loop.slug)?.enabled !== true)
      throw new ApiError(409, `${loop.id} is switched off in its file: switch it on first (edit --enable)`, 'conflict');
    return await this.moveRow(
      caller,
      requestId,
      loop,
      'on',
      ['paused', 'halted', 'done'],
      'is not paused, halted or done',
      true,
    );
  }

  /** `enabled: false` in the file (a tightening: in effect at once) AND the row, so a reboot agrees. */
  async stop(caller: LoopCaller, requestId: string, id: string): Promise<LoopWriteAnswer> {
    const loop = await this.record(id);
    await this.allow(caller, 'stop', loop);
    let answer: LoopWriteAnswer = { id: loop.id, slug: loop.slug, outcome: 'applied', sentences: [] };
    if (this.deps.config.fileState(LOOPS_CONFIG, loop.slug).state !== 'absent')
      answer = answerOf(loop, await this.deps.config.write(LOOPS_CONFIG, loop.slug, { patch: { enabled: false } }));
    await this.deps.store.write(
      { caller: callerKey(caller), requestId, payload: { stop: loop.id } },
      [{ sql: "UPDATE loops SET state = 'off' WHERE id = ? AND state IN ('on','paused','halted')", params: [loop.id] }],
      { entity: 'loop', id: loop.slug },
    );
    return answer;
  }

  private async moveRow(
    caller: LoopCaller,
    requestId: string,
    loop: LoopRecord,
    to: string,
    from: readonly string[],
    why: string,
    fresh = false,
  ): Promise<LoopWriteAnswer> {
    const marks = from.map(() => '?').join(',');
    const reset = fresh ? ', next_at = NULL, fail_class = NULL, fail_streak = 0' : '';
    const done = await this.deps.store.write(
      { caller: callerKey(caller), requestId, payload: { loop: loop.id, to } },
      [
        {
          sql: `UPDATE loops SET state = ?${reset} WHERE id = ? AND state IN (${marks})`,
          params: [to, loop.id, ...from],
          expectChanges: 1,
        },
      ],
      { entity: 'loop', id: loop.slug },
    );
    if (!done.ok) throw new ApiError(409, `${loop.id} ${why}`, 'conflict');
    return { id: loop.id, slug: loop.slug, outcome: 'applied', sentences: [] };
  }
}

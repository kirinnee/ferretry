import { err, milliseconds, ok, type Result } from '@ferretry/std';
import type { Pacer } from '../../contract/pacer.ts';
import type { Clock } from '../../contract/ports.ts';
import { type DocumentStep, stepOf, type StateDamage, type StateFileDef } from '../../contract/index.ts';
import { StoreUpgradingError } from './errors.ts';
import { damageOf, describeFault, encodeDocument, jsonCapOf, describeBytes, shapeFault } from './format.ts';
import type { HostFs } from './host-fs.ts';
import { assertRecordSize, JsonlScanner, MAX_JSONL_RECORD_BYTES, scanJsonl } from './jsonl-scan.ts';
import { reclaimSlice } from './reclaim.ts';
import type { KeyedSerialExecutor } from './serial-executor.ts';

/**
 * THE ONE FORWARD STEP (CORE-76): a `json` or `jsonl` file written in the previous format (`N - 1`) is upgraded once, by
 * the def's own pure `upgrade.run`, and read as format N from then on. Older than that is damaged `too_old`; nothing is
 * ever read as two shapes, wiped or moved.
 *
 * The source is never edited in place, so a crash at any point leaves it at `N - 1`, whole, and the next open does the
 * work again from its first byte:
 * - a JSON document: the new text is written to a temp file and renamed over it (the rename is the commit);
 * - a JSONL file: streamed line by line into `<file>.upgrading` in slices of {@link UPGRADE_CHUNK_BYTES}, then renamed.
 *
 * A JSON document is upgraded INLINE by the first call that reaches it (one document, one slice). A JSONL file runs in
 * the background between slices the Pacer grants, and every call that reaches it meanwhile is refused with
 * {@link StoreUpgradingError} (a refusal that did nothing, so the same request id may be sent again).
 */

/** The most of a journal one slice parses, steps and rewrites: 256 KiB of lines is well under the 60 ms the daemon allows. */
export const UPGRADE_CHUNK_BYTES = 256 * 1024;

/** The suffix of a journal's new file while it is being written. */
export const UPGRADING_SUFFIX = '.upgrading';

/** Whose turn it is to hold the main thread: the host passes the Pacer's answers, a test an immediate one. */
export interface UpgradePacing {
  /** Resolves when the next slice may run. */
  readonly begin: () => Promise<void>;
  /** Told how long the slice that just ran held the thread, in milliseconds. */
  readonly end: (tookMs: number) => void;
  /** A monotonic clock, in milliseconds. */
  readonly nowMs: () => number;
}

/** What the host lends the state openers so a journal's upgrade takes its turns (CORE-76). */
export interface StateUpgradeRuntime {
  readonly pacing: UpgradePacing;
}

/** A journal's upgrade takes the Pacer's turns like every background slice: it asks, runs one, tells what it cost. */
export function pacedUpgrade(pacer: Pacer, clock: Pick<Clock, 'sleep'>, nowMs: () => number): StateUpgradeRuntime {
  return {
    pacing: {
      nowMs,
      begin: async () => {
        for (;;) {
          const grant = pacer.ask({ job: 'state-upgrade' });
          if (grant.run) return;
          await clock.sleep(grant.wait);
        }
      },
      end: tookMs => pacer.done({ job: 'state-upgrade', took: milliseconds(tookMs), attribution: 'job' }),
    },
  };
}

/** No Pacer: hands the loop back between slices and nothing more (a test's pacing; the host passes the Pacer's). */
export const UNPACED: UpgradePacing = {
  begin: () => new Promise<void>(release => setImmediate(release)),
  end: () => undefined,
  nowMs: () => performance.now(),
};

/** What the upgrade of one file tells the host, for its log and its doctor. */
export type UpgradeEvent =
  | { readonly phase: 'started'; readonly file: string }
  | { readonly phase: 'finished'; readonly file: string; readonly slices: number }
  | { readonly phase: 'failed'; readonly file: string; readonly damage: StateDamage };

/** One file the upgrade is working on: how far it is, and how it ended. */
export interface UpgradeRun {
  percent: number;
  readonly done: Promise<StateDamage | undefined>;
  /**
   * Answers once the first look at the file has decided: `running` (a journal is being rewritten now), or how a file
   * that needed no rewrite ended (`undefined`) or why it could not be upgraded (a damage). A call that finds the entry
   * waits for it, so a call made during the first look is not refused for an upgrade that never starts.
   */
  readonly decided: Promise<'running' | StateDamage | undefined>;
}

/** Who is told when a file's upgrade ends: every port of the plugin subscribes, the one that is served among them. */
export interface UpgradeListener {
  /** A file could not be upgraded: the port notes the damage. */
  readonly failed: (def: StateFileDef, damage: StateDamage) => void;
  /** A file is at this release's format: the port clears any damage it noted. */
  readonly upgraded: (label: string) => void;
}

/** A file the upgrade is working on, or has just been found unable to. Shared by every port of one plugin. */
export class UpgradeTracker {
  /** Files known to be at this release's format (so a call costs one set lookup). */
  readonly current = new Set<string>();
  readonly running = new Map<string, UpgradeRun>();
  /** A file whose upgrade failed, with the version of the file it failed on: asked again only once the file changed. */
  readonly failed = new Map<
    string,
    { readonly def: StateFileDef; readonly etag: string; readonly damage: StateDamage }
  >();
  private readonly listeners = new Set<UpgradeListener>();

  /** Every file being upgraded, and how far it is. */
  progress(): readonly { readonly file: string; readonly percent: number }[] {
    return [...this.running].map(([file, run]) => ({ file, percent: run.percent }));
  }

  /**
   * Tells `listener` how every later upgrade ends, whichever port started it: a journal's upgrade runs on after the port
   * that started it was replaced (boot builds two), and its end must reach the one that is served.
   */
  subscribe(listener: UpgradeListener): void {
    this.listeners.add(listener);
  }

  announceFailed(def: StateFileDef, damage: StateDamage): void {
    for (const listener of this.listeners) listener.failed(def, damage);
  }

  announceUpgraded(label: string): void {
    for (const listener of this.listeners) listener.upgraded(label);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The step of a def that upgrades a document or a line, or `undefined` for every other def. */
export function documentStepOf(def: StateFileDef): DocumentStep | undefined {
  const step = stepOf(def);
  return step !== undefined && 'run' in step ? step : undefined;
}

type Kind = 'current' | 'upgrade';

/** What a stored `format` means for a def with a step; a damage says why the file cannot be used. */
function classify(def: StateFileDef, step: DocumentStep, label: string, format: unknown): Kind | StateDamage {
  if (typeof format !== 'number' || !Number.isInteger(format)) return damageOf(label, 'no_format');
  if (format === def.format) return 'current';
  if (format === step.from) return 'upgrade';
  if (format > def.format) return damageOf(label, 'higher_format', String(format));
  return damageOf(
    label,
    'too_old',
    `format ${format}; this release upgrades from ${step.from} and reads ${def.format}`,
  );
}

/** The new body for one old body, or why the step cannot make one: it threw, or its answer is not a valid format N. */
function upgradedBody(
  def: StateFileDef,
  step: DocumentStep,
  label: string,
  old: Record<string, unknown>,
  where: string,
): Result<Record<string, unknown>, StateDamage> {
  let made: unknown;
  try {
    made = step.run(old);
  } catch (error) {
    return err(damageOf(label, 'upgrade_failed', `${where}the upgrade step stopped: ${describeFault(error)}`));
  }
  if (!isRecord(made))
    return err(damageOf(label, 'upgrade_failed', `${where}the upgrade step did not answer an object`));
  const { format: _own, ...bare } = made;
  const shaped = shapeFault(def, bare);
  if (!shaped.ok)
    return err(
      damageOf(label, 'upgrade_failed', `${where}the upgraded data does not fit the new format (${shaped.error})`),
    );
  return ok(bare);
}

/** What the upgrade of one file did. */
type Outcome = 'upgraded' | 'current' | 'absent';

interface Work {
  readonly fs: HostFs;
  readonly def: StateFileDef;
  readonly step: DocumentStep;
  readonly path: string;
  readonly label: string;
  readonly mode: number;
}

/** One JSON document: read whole (within its cap), upgraded, written atomically. */
async function upgradeJson(work: Work): Promise<Result<Outcome, StateDamage>> {
  const { fs, def, step, path, label } = work;
  let text: string | undefined;
  try {
    const size = (await fs.info(path))?.size;
    if (size === undefined) return ok('absent');
    const cap = jsonCapOf(def);
    if (size > cap)
      return err(
        damageOf(label, 'upgrade_failed', `it holds ${describeBytes(size)}, over its ${describeBytes(cap)} limit`),
      );
    text = await fs.readText(path);
  } catch (error) {
    return err(damageOf(label, 'io', describeFault(error)));
  }
  if (text === undefined) return ok('absent');
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch (error) {
    return err(damageOf(label, 'unparsable', describeFault(error)));
  }
  if (!isRecord(decoded)) return err(damageOf(label, 'no_format'));
  const { format, ...old } = decoded;
  const kind = classify(def, step, label, format);
  if (typeof kind !== 'string') return err(kind);
  if (kind === 'current') return ok('current');
  const body = upgradedBody(def, step, label, old, '');
  if (!body.ok) return body;
  try {
    await fs.writeAtomic(path, `${encodeDocument(def, body.value, true)}\n`, work.mode);
  } catch (error) {
    return err(damageOf(label, 'upgrade_failed', describeFault(error)));
  }
  return ok('upgraded');
}

/** The format of a journal's first line, without reading more than that line: `current`, `upgrade`, empty, or a damage. */
async function peekJsonl(work: Work): Promise<Result<Kind | 'absent', StateDamage>> {
  const { fs, def, step, path, label } = work;
  let head: Awaited<ReturnType<HostFs['readRange']>>;
  try {
    head = await fs.readRange(path, 0, MAX_JSONL_RECORD_BYTES + 1);
  } catch (error) {
    return err(damageOf(label, 'io', describeFault(error)));
  }
  if (head === undefined) return ok('absent');
  const newline = head.bytes.indexOf(0x0a);
  const reachesEnd = head.bytes.byteLength >= head.info.size;
  if (newline < 0 && !reachesEnd) return err(damageOf(label, 'unparsable', 'line 1: record is over its size limit'));
  const first = scanJsonl(newline < 0 ? head.bytes : head.bytes.subarray(0, newline));
  const problem = first.problems[0];
  if (problem !== undefined) return err(damageOf(label, 'unparsable', `line 1: ${problem.message}`));
  const record = first.records[0];
  // An empty file, or one holding only a torn first line (nothing was ever acknowledged for it): nothing to upgrade.
  if (record === undefined) return ok('current');
  if (!isRecord(record.value)) return err(damageOf(label, 'no_format'));
  const kind = classify(def, step, label, record.value.format);
  return typeof kind === 'string' ? ok(kind) : err(kind);
}

/** Thrown inside the stream to end it once the first line that cannot be upgraded is found; never leaves this module. */
const STOP = Symbol('journal upgrade stopped');

interface Streaming extends Work {
  readonly pacing: UpgradePacing;
  readonly size: number;
  readonly progress: (percent: number) => void;
  /** Told how long each slice's parsing, stepping and encoding held the thread (a bench, a log). */
  readonly slice?: (tookMs: number) => void;
}

/** A journal, line by line, into `<file>.upgrading`, then renamed over it. A crash leaves the source whole at N - 1. */
async function streamJsonl(work: Streaming): Promise<Result<number, StateDamage>> {
  const { fs, def, step, path, label, pacing } = work;
  const temp = `${path}${UPGRADING_SUFFIX}`;
  // The slice's new lines as ONE string grown a line at a time (a rope until it is written): no array of lines, no joined
  // copy and no template copy of it, so a slice holds its text once.
  let out = '';
  let failure: StateDamage | undefined;
  let problem: string | undefined;
  let consumed = 0;
  let slices = 0;
  const scanner = new JsonlScanner({
    record: record => {
      if (failure !== undefined || problem !== undefined) return;
      const where = `line ${record.line}: `;
      if (!isRecord(record.value)) {
        failure = damageOf(label, 'no_format', `${where}not an object`);
        return;
      }
      const { format, ...old } = record.value;
      const kind = classify(def, step, label, format);
      if (typeof kind !== 'string') {
        failure = { ...kind, sentence: kind.sentence.replace(label, `${label} line ${record.line}`) };
        return;
      }
      if (kind === 'current') {
        out += `${JSON.stringify(record.value)}\n`;
        return;
      }
      const body = upgradedBody(def, step, label, old, where);
      if (!body.ok) {
        failure = body.error;
        return;
      }
      try {
        // `upgradedBody` already held the body to the schema: encoding is stamping `format` first, not a second parse.
        const line = JSON.stringify({ format: def.format, ...body.value });
        assertRecordSize(line);
        out += `${line}\n`;
      } catch (error) {
        failure = damageOf(label, 'upgrade_failed', `${where}${describeFault(error)}`);
      }
    },
    problem: found => {
      problem ??= `line ${found.line}: ${found.message}`;
    },
    tornTail: () => undefined,
  });
  let wrote = false;
  const flush = async (): Promise<void> => {
    if (out.length === 0) return;
    const text = out;
    out = '';
    await fs.appendText(temp, text, work.mode);
    wrote = true;
  };
  try {
    await fs.remove(temp);
    await pacing.begin();
    const found = await fs.streamBytes(
      path,
      UPGRADE_CHUNK_BYTES,
      async chunk => {
        const began = pacing.nowMs();
        scanner.push(chunk);
        // The slice's records are dead now: free them before the next slice, and count the cost in the slice.
        reclaimSlice();
        consumed += chunk.byteLength;
        const held = pacing.nowMs() - began;
        work.slice?.(held);
        if (failure !== undefined || problem !== undefined) throw STOP;
        await flush();
        work.progress(Math.min(99, Math.floor((consumed * 100) / Math.max(1, work.size))));
        slices += 1;
        pacing.end(held);
        await pacing.begin();
      },
      MAX_JSONL_RECORD_BYTES,
    );
    if (!found) return ok(0);
    // The last line, when it had no newline: judged here (a torn one is dropped, as the next append would have).
    scanner.end();
    if (failure === undefined && problem === undefined) {
      await flush();
      if (!wrote) await fs.appendText(temp, '', work.mode);
      await fs.rename(temp, path);
      return ok(slices);
    }
  } catch (error) {
    if (error !== STOP) {
      await fs.remove(temp).catch(() => undefined);
      return err(damageOf(label, 'upgrade_failed', describeFault(error)));
    }
  }
  await fs.remove(temp).catch(() => undefined);
  return err(failure ?? damageOf(label, 'unparsable', problem ?? 'unreadable'));
}

export interface UpgraderOptions {
  readonly fs: HostFs;
  readonly serial: KeyedSerialExecutor;
  readonly tracker: UpgradeTracker;
  readonly pacing?: UpgradePacing;
  /** A file's mode, as the port writes it. */
  readonly modeOf: (def: StateFileDef) => number;
  readonly told?: (event: UpgradeEvent) => void;
  readonly slice?: (tookMs: number) => void;
  /** The version of the file as it stands now (its etag), or `undefined` when it is absent. */
  readonly etagOf: (path: string) => Promise<string | undefined>;
}

/** What `ensure` needs of a file: where it is. */
export interface UpgradeTarget {
  readonly path: string;
  readonly label: string;
}

/**
 * Brings the files of one plugin to this release's format, one call at a time. A call on a file that needs no step, or
 * is already current, costs a set lookup.
 */
export class Upgrader {
  constructor(private readonly options: UpgraderOptions) {}

  /**
   * The file is at this release's format when this returns `undefined`; a damage says why it never will be. A JSON
   * document is upgraded here, inline. A JSONL file whose upgrade is not finished THROWS {@link StoreUpgradingError}
   * (its upgrade is started if it was not): nothing was done, and the call may be made again.
   *
   * ONE upgrade per file: the entry goes into the tracker before the first `await`, so a call that arrives while another
   * is still looking at the file (or has just started its stream) joins that one instead of starting a second stream
   * into the same `.upgrading` file.
   */
  async ensure(def: StateFileDef, at: UpgradeTarget): Promise<StateDamage | undefined> {
    const step = documentStepOf(def);
    if (step === undefined) return undefined;
    const { tracker } = this.options;
    if (tracker.current.has(at.label)) return undefined;
    const joined = tracker.running.get(at.label);
    if (joined !== undefined) return await this.join(def, at.label, joined);
    const work: Work = {
      fs: this.options.fs,
      def,
      step,
      path: at.path,
      label: at.label,
      mode: this.options.modeOf(def),
    };
    let decide!: (decision: 'running' | StateDamage | undefined) => void;
    const decided = new Promise<'running' | StateDamage | undefined>(release => {
      decide = release;
    });
    let finish!: (damage: StateDamage | undefined) => void;
    const done = new Promise<StateDamage | undefined>(release => {
      finish = release;
    });
    const entry: UpgradeRun = { percent: 0, done, decided };
    tracker.running.set(at.label, entry);
    void this.drive(work, entry, decide).then(finish);
    return await this.join(def, at.label, entry);
  }

  /** Waits for the upgrade of `label` to end, when one is running (core opens wait; a plugin's does not). */
  async settled(label: string): Promise<StateDamage | undefined> {
    return await this.options.tracker.running.get(label)?.done;
  }

  private async join(def: StateFileDef, label: string, entry: UpgradeRun): Promise<StateDamage | undefined> {
    if (def.store === 'json') return await entry.done;
    const decision = await entry.decided;
    if (decision === 'running') throw new StoreUpgradingError(label, entry.percent);
    return decision;
  }

  /** The whole life of one file's upgrade, from its first look to the tracker's last word. Never throws. */
  private async drive(
    work: Work,
    entry: UpgradeRun,
    decide: (decision: 'running' | StateDamage | undefined) => void,
  ): Promise<StateDamage | undefined> {
    const { tracker, told } = this.options;
    const { label } = work;
    let result: Result<Outcome | number, StateDamage>;
    try {
      const failed = tracker.failed.get(label);
      if (failed !== undefined) {
        if ((await this.options.etagOf(work.path)) === failed.etag) {
          // Already said once, for this very version of the file: the same answer, no second report.
          tracker.running.delete(label);
          decide(failed.damage);
          return failed.damage;
        }
        tracker.failed.delete(label);
      }
      result =
        work.def.store === 'json'
          ? await this.options.serial.run(work.path, () => upgradeJson(work))
          : await this.rewriteJsonl(work, entry, decide);
    } catch (error) {
      result = err(damageOf(label, 'upgrade_failed', describeFault(error)));
    }
    if (result.ok) {
      // An absent file is not remembered as current: an owner may restore one.
      if (result.value !== 'absent') tracker.current.add(label);
      tracker.running.delete(label);
      tracker.announceUpgraded(label);
      if (result.value === 'upgraded' || typeof result.value === 'number')
        told?.({ phase: 'finished', file: label, slices: typeof result.value === 'number' ? result.value : 1 });
      decide(undefined);
      return undefined;
    }
    // The file stays in `running` until its failure is recorded, so a call in between joins this one's answer.
    const etag = (await this.options.etagOf(work.path).catch(() => undefined)) ?? '';
    tracker.failed.set(label, { def: work.def, etag, damage: result.error });
    tracker.running.delete(label);
    tracker.announceFailed(work.def, result.error);
    told?.({ phase: 'failed', file: label, damage: result.error });
    decide(result.error);
    return result.error;
  }

  /** A journal: its first line decides; one at the previous format is streamed (and the calls that wait are told). */
  private async rewriteJsonl(
    work: Work,
    entry: UpgradeRun,
    decide: (decision: 'running' | StateDamage | undefined) => void,
  ): Promise<Result<Outcome | number, StateDamage>> {
    const peeked = await peekJsonl(work);
    if (!peeked.ok) return peeked;
    // Current, empty or absent: nothing to rewrite.
    if (peeked.value !== 'upgrade') return ok(peeked.value === 'absent' ? 'absent' : 'current');
    const size = (await this.options.fs.info(work.path))?.size ?? 0;
    this.options.told?.({ phase: 'started', file: work.label });
    decide('running');
    return await streamJsonl({
      ...work,
      pacing: this.options.pacing ?? UNPACED,
      size,
      progress: percent => {
        entry.percent = percent;
      },
      ...(this.options.slice === undefined ? {} : { slice: this.options.slice }),
    });
  }
}

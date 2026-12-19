/**
 * An in-memory GitHub + git + fy for the cutter's tests. It is a SIMULATION of just what the cutter touches: pull
 * requests with labels and heads, train PRs with a verdict the test decides, targeted bisect runs that are red when a
 * prefix holds a PR that breaks the requested files, and a git whose merges conflict where the test says so.
 * Every write is recorded in `writes`, which is how a dry run is proved to write nothing.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FailureReport, FailedJob } from '../lib/attribution.ts';
import { parseConfig, type TrainConfig } from '../lib/config.ts';
import { parseManifest } from '../lib/manifest.ts';
import { type FileStatus, type ProbeResult, type ProbeVerdict, readProbe } from '../lib/probe.ts';
import type { ReportInput } from '../lib/report.ts';
import {
  type CiStatus,
  type CutterState,
  EMPTY_STATE,
  type PrInfo,
  type PrStateInfo,
  type Snapshot,
  type Tier,
  type TrainPrInfo,
} from '../lib/types.ts';
import type { BuildPlan, BuildResult, NotifyKind, Ports, ReachOf } from '../ports.ts';

const ROOT = join(import.meta.dir, '..', '..', '..');

/** The committed `config/train.yaml`, with overrides merged in (so a test names only what it changes). */
export function loadConfig(override: Record<string, unknown> = {}): TrainConfig {
  const raw = Bun.YAML.parse(readFileSync(join(ROOT, 'config', 'train.yaml'), 'utf8')) as Record<string, unknown>;
  const merge = (a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b))
      out[k] =
        typeof v === 'object' && v !== null && !Array.isArray(v) && typeof a[k] === 'object'
          ? merge(a[k] as Record<string, unknown>, v as Record<string, unknown>)
          : v;
    return out;
  };
  const parsed = parseConfig(merge(raw, override));
  if (!parsed.ok) throw new Error(parsed.errors.join('; '));
  return parsed.value;
}

export interface FakePr {
  number: number;
  headRef: string;
  headSha: string;
  baseRef: string;
  body: string;
  labels: Set<string>;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  draft: boolean;
  readyAt: string | undefined;
  readyCi: CiStatus;
  /** Files it changes, and the plugin packages its change reaches. */
  files: string[];
  plugins: string[];
  /** Test files that go red whenever this PR is in a tree. */
  breaks: string[];
  /** PR numbers (or 'base') it conflicts with. */
  conflicts: Set<number | 'base'>;
}

interface FakeTrain {
  number: number;
  branch: string;
  headSha: string;
  headMessage: string;
  labels: Set<string>;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  ci: 'none' | 'pending' | 'success' | 'failure';
  failure: FailureReport | undefined;
  members: number[];
  pushedAt: string;
  createdAt: string;
  title: string;
  body: string;
  baseRef: string;
  headRepository: string;
  attempt: number;
}

interface FakeRun {
  id: number;
  ref: string;
  files: string[];
  tier: Tier;
  label: string;
  result: ProbeVerdict;
  conclusion: string | null;
  /** What `result.json` would say; undefined when the run left none. */
  probe?: ProbeResult;
}

export class World {
  now = new Date('2026-12-18T20:00:00Z'); // 12:00 PST, in the day window
  baseSha = 'ba5e0001';
  viewer = 'kirinnee';
  hold = false;
  queuedMinutes = 0;
  leadsDown = new Set<string>();
  /** Test files that are red on the bare base. */
  baseBreaks = new Set<string>();
  /** A test file → the PR that ADDS it: absent from every tree without that PR. */
  adds = new Map<string, number>();
  /** Test files whose every test is skipped. */
  skipFiles = new Set<string>();
  /** The next N probe runs end cancelled, leaving no result. */
  infraProbes = 0;
  /** Fail the next N infra reads. */
  prs = new Map<number, FakePr>();
  trains = new Map<number, FakeTrain>();
  runs = new Map<number, FakeRun>();
  state: CutterState = EMPTY_STATE;
  writes: string[] = [];
  comments = new Map<number, string[]>();
  sent: { lead: string; kind: NotifyKind; message: string }[] = [];
  agenda: string[] = [];
  boardLines: string[] = [];
  logs: string[] = [];
  deletedBranches: string[] = [];
  rerun: number[] = [];
  merged: string[] = [];
  /** probe sha → members in it. */
  private probes = new Map<string, number[]>();
  private built: { n: number; members: number[]; fixes: readonly string[]; sha?: string; message?: string } | undefined;
  private shaCounter = 0;
  private nextNumber = 9000;
  private nextRun = 1;
  /** Mark members merged when their train merges (GitHub's indirect merge). */
  autoMarkMerged = true;

  at = (minutes: number): string => new Date(this.now.getTime() + minutes * 60_000).toISOString();
  advance(minutes: number): void {
    this.now = new Date(this.now.getTime() + minutes * 60_000);
  }
  /** Moves the clock to a PST wall time on 2026-12-18 + days. */
  setPst(hhmm: string, days = 0): void {
    const [h, m] = hhmm.split(':').map(Number) as [number, number];
    this.now = new Date(Date.UTC(2026, 11, 18 + days, h + 8, m));
  }

  pr(number: number, over: Partial<FakePr> = {}): FakePr {
    const pr: FakePr = {
      number,
      headRef: `feat/${number}`,
      headSha: `ab${number}c0de1`,
      baseRef: 'rebuild/5.0-after',
      body: '',
      labels: new Set(),
      state: 'OPEN',
      draft: false,
      readyAt: undefined,
      readyCi: { state: 'none' },
      files: [`packages/plugins/p${number}/src/x.ts`],
      plugins: [`packages/plugins/p${number}`],
      breaks: [],
      conflicts: new Set(),
      ...over,
    };
    this.prs.set(number, pr);
    return pr;
  }

  /** A READY PR: `ready` label and a green Ready CI on its head, `waitedMinutes` ago. */
  ready(number: number, over: Partial<FakePr> & { waited?: number } = {}): FakePr {
    const { waited = 10, ...rest } = over;
    const pr = this.pr(number, rest);
    pr.labels.add('ready');
    pr.readyAt = this.at(-waited);
    pr.readyCi = { state: 'success', at: this.at(-waited + 1) };
    return pr;
  }

  /** The current open train, if any. */
  get train(): FakeTrain | undefined {
    return [...this.trains.values()].find(t => t.state === 'OPEN');
  }

  membersOf(train: FakeTrain): number[] {
    return parseManifest(train.headMessage)?.members.map(m => m.pr) ?? [];
  }

  /** The verdict of a train run: red with the files of every PR in it that breaks one. */
  finish(train: FakeTrain = this.train as FakeTrain): void {
    const members = this.membersOf(train);
    const bad = members.flatMap(n => (this.prs.get(n)?.breaks ?? []).map(file => ({ n, file })));
    if (bad.length === 0) {
      train.ci = 'success';
      train.failure = undefined;
      return;
    }
    train.ci = 'failure';
    const files = [...new Set(bad.map(b => b.file))];
    const jobs: FailedJob[] = [{ name: 'Unit Tests', conclusion: 'failure', kind: 'unit', files, runnerLost: false }];
    train.failure = {
      runId: 500 + train.number,
      attempt: train.attempt,
      url: `https://runs/${train.number}`,
      jobs,
      vcpuMinutes: 240,
    };
  }

  /** The verdict of a train run that died on infrastructure. */
  finishInfra(train: FakeTrain = this.train as FakeTrain): void {
    train.ci = 'failure';
    train.failure = {
      runId: 500 + train.number,
      attempt: train.attempt,
      url: `https://runs/${train.number}`,
      jobs: [{ name: 'Integration Tests', conclusion: 'cancelled', kind: 'int', files: [], runnerLost: true }],
      vcpuMinutes: 100,
    };
  }

  /** Every running bisect probe ends: red when its tree holds a PR that breaks a requested file (or the base does). */
  completeProbes(): void {
    for (const run of this.runs.values()) {
      if (run.result !== 'running') continue;
      const members = run.ref === this.baseSha ? [] : (this.probes.get(run.ref) ?? []);
      if (this.infraProbes > 0) {
        this.infraProbes--;
        run.conclusion = 'cancelled';
        run.result = readProbe({ status: 'completed', conclusion: 'cancelled' }, undefined, run.files, run.ref);
        continue;
      }
      const files = run.files.map(path => {
        const owner = this.adds.get(path);
        const status: FileStatus =
          owner !== undefined && !members.includes(owner)
            ? 'absent'
            : this.skipFiles.has(path)
              ? 'skipped'
              : this.baseBreaks.has(path) || members.some(n => this.prs.get(n)?.breaks.includes(path))
                ? 'fail'
                : 'pass';
        return { path, status };
      });
      const failed = files.some(file => file.status === 'fail');
      run.probe = {
        schemaVersion: 1,
        tier: run.tier,
        outcome: failed ? 'fail' : 'pass',
        sha: run.ref,
        processStatus: failed ? 1 : 0,
        files,
      };
      // The workflow exits 3 (a failed run) when nothing it was asked about exists: the conclusion is not the answer.
      run.conclusion = failed || files.every(file => file.status === 'absent') ? 'failure' : 'success';
      run.result = readProbe({ status: 'completed', conclusion: run.conclusion }, run.probe, run.files, run.ref);
    }
  }

  // ───────────────────────── ports ─────────────────────────

  private info(pr: FakePr): PrInfo {
    return {
      number: pr.number,
      title: `PR ${pr.number}`,
      body: pr.body,
      headRef: pr.headRef,
      headSha: pr.headSha,
      baseRef: pr.baseRef,
      labels: [...pr.labels],
      draft: pr.draft,
      createdAt: this.at(-600),
      ...(pr.readyAt === undefined ? {} : { readyAt: pr.readyAt }),
      readyCi: pr.readyCi,
      url: `https://github.com/kirinnee/ferretry/pull/${pr.number}`,
    };
  }

  private trainInfo(t: FakeTrain): TrainPrInfo {
    const status = (): CiStatus => (t.ci === 'none' ? { state: 'none' } : { state: t.ci, at: this.at(0) });
    return {
      number: t.number,
      title: t.title,
      body: t.body,
      headRef: t.branch,
      headSha: t.headSha,
      baseRef: t.baseRef,
      headRepository: t.headRepository,
      labels: [...t.labels],
      draft: false,
      createdAt: t.createdAt,
      readyCi: { state: 'none' },
      url: `https://github.com/kirinnee/ferretry/pull/${t.number}`,
      fullCi: status(),
      trainCi: t.labels.has('train') ? status() : { state: 'none' },
      headMessage: t.headMessage,
      headAt: t.pushedAt,
    };
  }

  private write(line: string): void {
    this.writes.push(line);
  }

  private comment(number: number, body: string): void {
    this.comments.set(number, [...(this.comments.get(number) ?? []), body]);
  }

  ports(): Ports {
    const w = this;
    return {
      clock: { now: () => new Date(w.now) },
      log: line => void w.logs.push(line),
      state: {
        load: async () => w.state,
        save: async state => {
          w.write('state.save');
          w.state = state;
        },
        hold: async () => ({ present: w.hold, ageHours: 0 }),
      },
      namespace: { oldestQueuedMinutes: async () => w.queuedMinutes },
      fy: {
        send: async (lead, kind, message) => {
          w.write(`fy.send ${lead}`);
          if (w.leadsDown.has(lead)) return false;
          w.sent.push({ lead, kind, message });
          return true;
        },
        agenda: async input => {
          w.write('fy.agenda');
          w.agenda.push(`${input.title}: ${input.ask}`);
        },
        boardStatus: async (_task, line) => {
          w.write('fy.board');
          w.boardLines.push(line);
        },
        boardLink: async () => void w.write('fy.link'),
      },
      git: {
        fetch: async () => void w.write('git.fetch'),
        baseSha: async () => w.baseSha,
        build: async (plan: BuildPlan): Promise<BuildResult> => {
          w.write(`git.build ${plan.n}`);
          const merged: { pr: number; mergeSha: string }[] = [];
          const conflicts: { pr: number; files: string[] }[] = [];
          for (const m of plan.members) {
            const pr = w.prs.get(m.pr) as FakePr;
            const clash =
              pr.conflicts.has('base') ||
              merged.some(x => pr.conflicts.has(x.pr) || w.prs.get(x.pr)?.conflicts.has(pr.number));
            if (clash) conflicts.push({ pr: m.pr, files: pr.files });
            else merged.push({ pr: m.pr, mergeSha: `m${m.pr}` });
          }
          w.built = { n: plan.n, members: merged.map(x => x.pr), fixes: plan.fixes };
          return { merged, conflicts, fixConflicts: [] };
        },
        commitManifest: async message => {
          w.write('git.manifest');
          const built = w.built as NonNullable<typeof w.built>;
          built.sha = `t${built.n}-${++w.shaCounter}`;
          built.message = message;
          return built.sha;
        },
        publish: async (branch, lease) => {
          w.write(`git.publish ${branch}`);
          const built = w.built as NonNullable<typeof w.built>;
          const existing = [...w.trains.values()].find(t => t.branch === branch && t.state === 'OPEN');
          if (existing === undefined) return;
          if (existing.headSha !== lease) throw new Error(`lease mismatch on ${branch}`);
          existing.headSha = built.sha as string;
          existing.headMessage = built.message as string;
          existing.members = built.members;
          existing.pushedAt = w.at(0);
          existing.ci = 'pending';
          existing.failure = undefined;
        },
        buildProbe: async plan => {
          w.write(`git.probe ${plan.n}-${plan.k}`);
          const sha = `probe${plan.n}-${plan.k}-${++w.shaCounter}`;
          w.probes.set(
            sha,
            plan.members.map(m => m.pr),
          );
          return { ref: `train-probe/${plan.n}-${plan.k}`, sha };
        },
        deleteBranches: async refs => {
          w.write(`git.delete ${refs.join(',')}`);
          w.deletedBranches.push(...refs);
        },
        reachOf: async (_base, head): Promise<ReachOf> => {
          const pr = [...w.prs.values()].find(p => p.headSha === head);
          return { full: false, plugins: new Set(pr?.plugins ?? []), changed: pr?.files ?? [] };
        },
        packages: async () => ['packages/core/kernel', ...[...w.prs.values()].flatMap(p => p.plugins)],
        fixTrailer: async sha => (sha.startsWith('fix') ? [...w.prs.keys()].slice(0, 2) : undefined),
        fastForwardCutter: async () => {
          w.write('git.ff');
          return 'moved';
        },
      },
      gh: {
        snapshot: async (): Promise<Snapshot> => ({
          viewer: w.viewer,
          prs: [...w.prs.values()].filter(p => p.state === 'OPEN').map(p => w.info(p)),
          trains: [...w.trains.values()].filter(t => t.state === 'OPEN').map(t => w.trainInfo(t)),
        }),
        prStates: async numbers =>
          numbers.map((number): PrStateInfo => {
            const t = w.trains.get(number);
            if (t !== undefined) return { number, state: t.state };
            const p = w.prs.get(number);
            return p === undefined ? { number, state: 'CLOSED' } : { number, state: p.state };
          }),
        highestTrainNumber: async () => Math.max(0, ...[...w.trains.values()].map(t => Number(t.branch.split('/')[1]))),
        failureReport: async (sha, _verdict, after) => {
          const report = [...w.trains.values()].find(t => t.headSha === sha)?.failure;
          return report !== undefined &&
            (after === undefined || (report.runId === after.id && (report.attempt ?? 1) > after.attempt))
            ? report
            : undefined;
        },
        vcpuMinutes: async () => 240,
        rerunFailedJobs: async runId => {
          w.write(`gh.rerun ${runId}`);
          w.rerun.push(runId);
          const t = [...w.trains.values()].find(x => x.failure?.runId === runId);
          if (t !== undefined) {
            t.attempt++;
            t.ci = 'pending';
            t.failure = undefined;
          }
        },
        dispatchBisect: async ({ ref, files, tier, label }) => {
          // The adapter finds a dispatch it already made by its label and never starts it twice.
          const earlier = [...w.runs.values()].find(run => run.label === label);
          if (earlier !== undefined) return earlier.id;
          w.write(`gh.dispatch ${ref} ${tier}`);
          const id = w.nextRun++;
          w.runs.set(id, { id, ref, files: [...files], tier, label, result: 'running', conclusion: null });
          return id;
        },
        bisectResult: async runId => (w.runs.get(runId) as FakeRun).result,
        findTrainPr: async input => {
          const train = [...w.trains.values()].find(train => train.branch === input.branch);
          if (train === undefined) return undefined;
          if (train.state !== 'OPEN' || train.headSha !== input.headSha || train.baseRef !== input.base)
            throw new Error('existing train PR is closed or changed');
          return { number: train.number, url: `https://github.com/kirinnee/ferretry/pull/${train.number}` };
        },
        openTrainPr: async input => {
          w.write('gh.open');
          const built = w.built as NonNullable<typeof w.built>;
          const number = w.nextNumber++;
          w.trains.set(number, {
            number,
            branch: input.branch,
            headSha: built.sha as string,
            headMessage: built.message as string,
            labels: new Set(),
            baseRef: input.base,
            headRepository: 'kirinnee/ferretry',
            attempt: 1,
            state: 'OPEN',
            ci: 'pending',
            failure: undefined,
            members: built.members,
            pushedAt: w.at(0),
            createdAt: w.at(0),
            title: input.title,
            body: input.body,
          });
          return { number, url: `https://github.com/kirinnee/ferretry/pull/${number}` };
        },
        editPr: async (number, edit) => {
          w.write(`gh.edit ${number}`);
          const pr = w.prs.get(number);
          if (pr !== undefined) {
            if (edit.base !== undefined) pr.baseRef = edit.base;
            if (edit.body !== undefined) pr.body = edit.body;
            return;
          }
          const train = w.trains.get(number);
          if (train !== undefined) {
            if (edit.body !== undefined) train.body = edit.body;
            if (edit.title !== undefined) train.title = edit.title;
          }
        },
        closePr: async number => {
          w.write(`gh.close ${number}`);
          const t = w.trains.get(number);
          if (t !== undefined) t.state = 'CLOSED';
        },
        comment: async (number, body) => {
          w.write(`gh.comment ${number}`);
          w.comment(number, body);
        },
        addLabels: async (number, labels) => {
          w.write(`gh.label+ ${number}`);
          for (const l of labels) w.prs.get(number)?.labels.add(l);
          for (const l of labels) w.trains.get(number)?.labels.add(l);
        },
        removeLabels: async (number, labels) => {
          w.write(`gh.label- ${number}`);
          for (const l of labels) w.prs.get(number)?.labels.delete(l);
        },
        mergePr: async (number, { matchHead, subject }) => {
          w.write(`gh.merge ${number}`);
          const t = w.trains.get(number) as FakeTrain;
          if (t.headSha !== matchHead) throw new Error('head moved: refused');
          t.state = 'MERGED';
          w.merged.push(subject);
          w.baseSha = `ba5e${t.number}`;
          if (w.autoMarkMerged) for (const m of w.membersOf(t)) (w.prs.get(m) as FakePr).state = 'MERGED';
        },
        reportData: async (): Promise<ReportInput> => ({ trains: [], members: [] }),
      },
    };
  }
}

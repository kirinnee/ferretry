/**
 * The cutter: one tick reads GitHub once, then decides and acts through the ports. Every decision it makes is a pure
 * function in `lib/`; this file is only the order of things and the writes. `Cutter` holds nothing between calls — a
 * `Run` owns one tick's snapshot and cache — and GitHub is the truth: a lost cache is rebuilt from the train PR and its
 * manifest commit.
 *
 * Every write goes through a port, so `--dry-run` (the decorators in `dry-run.ts`) prints the plan and writes nothing.
 */
import { type Breach, dueAlarms } from './lib/alarms.ts';
import { attribute, classify, type MemberReach } from './lib/attribution.ts';
import * as bisect from './lib/bisect.ts';
import { etaMinutes, idleLine, landedLine, trainLine } from './lib/board.ts';
import * as say from './lib/comments.ts';
import type { TrainConfig } from './lib/config.ts';
import { canMove, move } from './lib/machine.ts';
import {
  formatManifest,
  landSubject,
  parseManifest,
  trainBody,
  trainBranch,
  trainNumberOf,
  trainTitle,
} from './lib/manifest.ts';
import { dependantsOf, dependenciesOf, order, withDependsOn } from './lib/order.ts';
import { type ProbeVerdict, probeLabel } from './lib/probe.ts';
import { buildReport, reportText } from './lib/report.ts';
import {
  afterBusyCheck,
  classify as classifyPrs,
  type CutDecision,
  decideCut,
  expressMembers,
  hasLabel,
  nextCutBy,
  waitingLine,
} from './lib/select.ts';
import { clockText, inDay, minutesBetween, plusMinutes } from './lib/time.ts';
import {
  type CutterState,
  type Member,
  LABEL,
  type Phase,
  type PrInfo,
  type PrStateInfo,
  type Probe,
  type Snapshot,
  type Tier,
  type TrainPrInfo,
  type TrainRecord,
} from './lib/types.ts';
import type { NotifyKind, OpenTrainPr, Ports, ReachOf } from './ports.ts';
import { conflictingWith } from './lib/attribution.ts';

/** The host's `gh` is logged in as someone other than `github.account`: the tick refuses, loudly. */
export class WrongAccount extends Error {
  constructor(
    readonly viewer: string,
    readonly expected: string,
  ) {
    super(`gh is logged in as "${viewer}", not "${expected}": refusing to act (owner: gh auth switch -u ${expected})`);
    this.name = 'WrongAccount';
  }
}

interface Left {
  readonly pr: number;
  readonly reason: string;
  readonly files: readonly string[];
  readonly withPrs: readonly number[];
}

interface Built {
  readonly baseSha: string;
  readonly headSha: string;
  readonly members: readonly Member[];
  readonly left: readonly Left[];
}

const LOGIN_AGENDA_EVERY_HOURS = 12;
const COMMENT_MEMORY = 400;

export class Cutter {
  constructor(
    private readonly config: TrainConfig,
    private readonly ports: Ports,
  ) {}

  private async begin(): Promise<Run> {
    const [snap, st, hold] = await Promise.all([
      this.ports.gh.snapshot(),
      this.ports.state.load(),
      this.ports.state.hold(),
    ]);
    const now = this.ports.clock.now();
    if (snap.viewer !== this.config.github.account) {
      const last = st.loginAgendaAt;
      if (last === undefined || minutesBetween(new Date(last), now) >= LOGIN_AGENDA_EVERY_HOURS * 60) {
        await this.ports.fy.agenda({
          title: 'Merge train: wrong GitHub account',
          ask: `The merge train cutter found gh logged in as "${snap.viewer}", not "${this.config.github.account}", and stopped. Run: gh auth switch -u ${this.config.github.account}`,
        });
        await this.ports.state.save({ ...st, loginAgendaAt: now.toISOString() });
      }
      throw new WrongAccount(snap.viewer, this.config.github.account);
    }
    const heldNow = hold.present && hold.ageHours < this.config.hold.maxHours;
    return new Run(this.config, this.ports, snap, st, now, heldNow);
  }

  /** What the timer runs. */
  async tick(): Promise<void> {
    const run = await this.begin();
    try {
      await run.tick();
    } finally {
      await run.save();
    }
  }

  async cut(): Promise<void> {
    const run = await this.begin();
    try {
      await run.manualCut();
    } finally {
      await run.save();
    }
  }

  async abort(): Promise<void> {
    const run = await this.begin();
    try {
      await run.reconcile();
      const train = run.st.current;
      if (train === undefined) run.log('no train is open');
      else await run.abort(train, 'aborted by a lead');
      await run.board();
    } finally {
      await run.save();
    }
  }

  async eject(pr: number): Promise<void> {
    const run = await this.begin();
    try {
      await run.reconcile();
      await run.manualEject(pr);
    } finally {
      await run.save();
    }
  }

  async land(): Promise<void> {
    const run = await this.begin();
    try {
      await run.reconcile();
      await run.land();
    } finally {
      await run.save();
    }
  }

  async fix(sha: string): Promise<void> {
    const run = await this.begin();
    try {
      await run.reconcile();
      await run.addFix(sha);
    } finally {
      await run.save();
    }
  }

  /** `status`, or `status --pr <n>`: one line each; reads only. */
  async status(pr?: number): Promise<string[]> {
    const run = await this.begin();
    await run.reconcile();
    return pr === undefined ? run.statusLines() : [await run.statusOf(pr)];
  }

  async report(days: number): Promise<string> {
    return reportText(buildReport(await this.ports.gh.reportData(days)), days);
  }

  /** The failed-tick counter the systemd `OnFailure=` unit bumps; tells the leads on the third in a row. */
  async failedTick(): Promise<void> {
    const st = await this.ports.state.load();
    const failed = st.failedTicks + 1;
    await this.ports.state.save({ ...st, failedTicks: failed });
    if (failed === 3)
      await this.notify(
        'blocker',
        'the merge train tick failed 3 times in a row: look at `journalctl --user -u fy-train.service`',
      );
  }

  private async notify(kind: NotifyKind, message: string): Promise<void> {
    await notifyLeads(this.config, this.ports, kind, message);
  }
}

/** `fy send` to the first lead that accepts; if every send fails the owner's agenda is the only path left. */
async function notifyLeads(config: TrainConfig, ports: Ports, kind: NotifyKind, message: string): Promise<void> {
  for (const lead of config.notify.leads) if (await ports.fy.send(lead, kind, message)) return;
  await ports.fy.agenda({
    title: 'Merge train: no lead reachable',
    ask: `No lead accepted a message. Read it: ${message}`,
  });
}

class Run {
  st: CutterState;
  private readonly reachCache = new Map<number, ReachOf>();
  private readonly stateCache = new Map<number, PrStateInfo>();

  constructor(
    readonly cfg: TrainConfig,
    readonly p: Ports,
    readonly snap: Snapshot,
    st: CutterState,
    readonly now: Date,
    readonly hold: boolean,
  ) {
    this.st = st;
  }

  log(line: string): void {
    this.p.log(line);
  }

  patch(change: Partial<CutterState>): void {
    this.st = { ...this.st, ...change };
  }

  private patchTrain(change: Partial<TrainRecord>): TrainRecord {
    if (this.st.current === undefined) throw new Error('no open train to change');
    const next = { ...this.st.current, ...change };
    this.st = { ...this.st, current: next };
    return next;
  }

  /** The phase moves only along the table in `machine.ts`; this is the one place that writes it. */
  private setPhase(to: Phase): void {
    const train = this.st.current;
    if (train === undefined) return;
    this.patchTrain({ phase: move(train.phase, to) });
  }

  /** Walks to `target`, through `ejecting` when the table has no direct move. */
  private routeTo(target: Phase): void {
    const train = this.st.current;
    if (train === undefined) return;
    if (!canMove(train.phase, target)) this.setPhase('ejecting');
    this.setPhase(target);
  }

  async save(): Promise<void> {
    await this.p.state.save(this.st);
  }

  private notify(kind: NotifyKind, message: string): Promise<void> {
    return notifyLeads(this.cfg, this.p, kind, message);
  }

  private async notifyOnce(key: string, kind: NotifyKind, message: string): Promise<void> {
    if (this.st.commented.includes(key)) return;
    this.remember(key);
    await this.notify(kind, message);
  }

  private remember(key: string): void {
    this.patch({ commented: [...this.st.commented, key].slice(-COMMENT_MEMORY) });
  }

  /** One comment per key, ever (a tick that repeats must not repeat the comment). */
  private async commentOnce(key: string, pr: number, body: string): Promise<void> {
    if (this.st.commented.includes(key)) return;
    this.remember(key);
    await this.p.gh.comment(pr, body);
  }

  private prOf(number: number): PrInfo | undefined {
    return this.snap.prs.find(pr => pr.number === number);
  }

  /** The members as PRs at the heads the manifest names (a pushed head rides only through `reconcileMembers`). */
  private wantedOf(train: TrainRecord): PrInfo[] {
    return train.members.flatMap(m => {
      const info = this.prOf(m.pr);
      return info === undefined ? [] : [{ ...info, headSha: m.sha }];
    });
  }

  private depsOf = (pr: PrInfo): readonly number[] => dependenciesOf(pr, this.cfg.base, this.snap.prs);

  private async statesOf(numbers: readonly number[]): Promise<ReadonlyMap<number, PrStateInfo>> {
    const need = numbers.filter(n => !this.stateCache.has(n));
    if (need.length > 0) for (const info of await this.p.gh.prStates(need)) this.stateCache.set(info.number, info);
    return this.stateCache;
  }

  private async reach(member: Member, baseSha: string): Promise<MemberReach> {
    let info = this.reachCache.get(member.pr);
    if (info === undefined) {
      info = await this.p.git.reachOf(baseSha, member.sha);
      this.reachCache.set(member.pr, info);
    }
    return { pr: member.pr, ...info };
  }

  // ───────────────────────── tick ─────────────────────────

  async tick(): Promise<void> {
    await this.reconcile();
    if (this.st.current === undefined && this.st.opening !== undefined) await this.finishOpening(true);
    await this.afterLand();
    const train = this.st.current;
    if (train !== undefined && this.snap.trains.some(pr => pr.number === train.prNumber)) await this.drive(train);
    else if (train !== undefined) this.log(`train ${train.n}: opening recovered; checks will be read next tick`);
    else await this.consider();
    await this.alarms();
    await this.board();
    this.patch({ failedTicks: 0 });
  }

  /** Brings the cache in line with GitHub: a train that merged, was closed by hand, or exists with no cache. */
  async reconcile(): Promise<void> {
    const open = this.snap.trains;
    const current = this.st.current;
    if (current !== undefined) {
      const live = open.find(pr => pr.number === current.prNumber);
      if (live !== undefined) {
        const manifest = parseManifest(live.headMessage);
        if (!this.validTrain(live) || manifest === undefined || manifest.n !== current.n)
          throw new Error(`train ${current.n}: target or manifest is invalid; refusing to act`);
        if (
          live.headSha !== current.headSha ||
          manifest.baseSha !== current.baseSha ||
          JSON.stringify(manifest.members) !== JSON.stringify(current.members)
        ) {
          this.log(`train ${current.n}: refreshed the cache from the live manifest`);
          this.patchTrain({
            headSha: live.headSha,
            baseSha: manifest.baseSha,
            members: manifest.members,
            pushedAt: live.headAt,
            phase: 'testing',
            infraReruns: 0,
            bisect: undefined,
            fix: undefined,
            failing: undefined,
            runUrl: undefined,
            redAt: undefined,
            greenAt: undefined,
            lastRunReadAt: undefined,
            awaitingRun: undefined,
          });
        }
        return;
      }
      const [info] = await this.p.gh.prStates([current.prNumber]);
      if (info?.state === 'MERGED') {
        this.recordLanded(current, info.mergedAt ?? this.now.toISOString());
        return;
      }
      if (info?.state === 'OPEN') throw new Error(`train ${current.n}: open PR has an invalid landing target`);
      this.log(`train ${current.n}'s PR is closed and not merged: treating it as aborted`);
      this.endTrain(current, 'aborted');
      await this.notify(
        'fyi',
        `train ${current.n} (#${current.prNumber}) was closed without merging; its members keep ready`,
      );
    }
    if (this.st.current === undefined && open.length > 0) await this.recover(open);
    if (this.st.opening !== undefined) {
      if (this.st.current?.n === this.st.opening.train.n) {
        const pending = this.st.opening;
        this.patchTrain({ kind: pending.train.kind, cutAt: pending.train.cutAt });
        this.patch({
          opening: undefined,
          reviewHoldSince: undefined,
          followOn: ['night', 'follow-on'].includes(pending.train.kind) ? this.st.followOn : false,
          ...(pending.nightKey === undefined ? {} : { lastNightKey: pending.nightKey }),
        });
      } else if (this.st.current !== undefined)
        throw new Error('a different train is open while a published opening is pending');
    }
  }

  private validTrain(pr: TrainPrInfo): boolean {
    const manifest = parseManifest(pr.headMessage);
    return (
      pr.baseRef === this.cfg.base &&
      pr.headRepository === this.cfg.repo &&
      manifest !== undefined &&
      manifest.n === trainNumberOf(pr.headRef)
    );
  }

  private async recover(open: readonly TrainPrInfo[]): Promise<void> {
    const found = open
      .map(pr => ({ pr, manifest: parseManifest(pr.headMessage), n: trainNumberOf(pr.headRef) }))
      .filter(entry => this.validTrain(entry.pr) && entry.manifest !== undefined && entry.n !== undefined)
      .sort((a, b) => (b.n as number) - (a.n as number))[0];
    if (open.length > 1)
      await this.notifyOnce(
        `many-trains:${open.map(pr => pr.number).join(',')}`,
        'blocker',
        `more than one train PR is open (${open.map(pr => `#${pr.number}`).join(' ')}); the cutter follows the newest`,
      );
    if (found === undefined || found.manifest === undefined || found.n === undefined) {
      this.log('an open train/* PR has no manifest commit last: not mine, ignored');
      return;
    }
    const { pr, manifest, n } = found;
    const phase: Phase = pr.trainCi.state === 'success' ? 'green' : pr.trainCi.state === 'failure' ? 'red' : 'testing';
    this.log(`recovered train ${n} from its manifest (${phase})`);
    this.patch({
      lastN: Math.max(this.st.lastN, n),
      current: {
        n,
        kind: 'manual',
        prNumber: pr.number,
        prUrl: pr.url,
        baseSha: manifest.baseSha,
        headSha: pr.headSha,
        cutAt: pr.createdAt,
        pushedAt: pr.headAt,
        members: manifest.members,
        phase,
        infraReruns: 0,
        fixes: [],
        ejected: [],
        rounds: {},
        ...(phase === 'green' ? { greenAt: this.now.toISOString() } : {}),
        ...(phase === 'red' ? { redAt: this.now.toISOString() } : {}),
      },
    });
  }

  // ───────────────────────── landing ─────────────────────────

  private recordLanded(train: TrainRecord, mergedAt: string): void {
    const greenAt = train.greenAt ?? mergedAt;
    this.patch({
      current: undefined,
      landing: {
        n: train.n,
        prNumber: train.prNumber,
        kind: train.kind,
        members: train.members,
        mergedAt,
        cutAt: train.cutAt,
        greenAt,
      },
      history: [
        ...this.st.history,
        {
          n: train.n,
          outcome: 'landed' as const,
          cutAt: train.cutAt,
          endedAt: mergedAt,
          wallMinutes: Math.max(0, minutesBetween(new Date(train.cutAt), new Date(greenAt))),
        },
      ].slice(-50),
    });
  }

  private endTrain(train: TrainRecord, outcome: 'aborted'): void {
    this.patch({
      current: undefined,
      history: [...this.st.history, { n: train.n, outcome, cutAt: train.cutAt, endedAt: this.now.toISOString() }].slice(
        -50,
      ),
    });
  }

  /** The post-land check: every member reads MERGED, only then is `train/<n>` deleted. */
  async afterLand(): Promise<void> {
    const landing = this.st.landing;
    if (landing === undefined) return;
    const states = await this.statesOf(landing.members.map(m => m.pr));
    const unmerged = landing.members.filter(m => states.get(m.pr)?.state !== 'MERGED');
    if (unmerged.length === 0) {
      await this.p.git.deleteBranches([trainBranch(landing.n)]);
      const moved = await this.p.git.fastForwardCutter();
      this.log(`train ${landing.n} landed; every member reads MERGED; cutter worktree ${moved}`);
      this.patch({
        landing: undefined,
        followOn: this.cfg.night.followOn && ['night', 'follow-on', 'express'].includes(landing.kind),
      });
      await this.setBoardLine(landedLine(landing.n, new Date(landing.mergedAt), this.cfg));
      return;
    }
    const waited = minutesBetween(new Date(landing.mergedAt), this.now);
    if (waited >= this.cfg.alarms.memberNotMergedMinutes)
      for (const m of unmerged)
        await this.commentOnce(
          `not-merged:${landing.n}:${m.pr}`,
          m.pr,
          say.notMerged(m.pr, landing.n, Math.floor(waited)),
        );
  }

  /** `train.ts land`: a merge commit, refused when the train moved since it went green. */
  async land(): Promise<void> {
    const train = this.st.current;
    const pr = train === undefined ? undefined : this.snap.trains.find(t => t.number === train.prNumber);
    if (train === undefined || pr === undefined) return this.log('no train is open');
    if (pr.trainCi.state !== 'success' || pr.headSha !== train.headSha)
      return this.log(`train ${train.n} is not green on its current head: not merging`);
    const manifest = parseManifest(pr.headMessage);
    if (
      !this.validTrain(pr) ||
      manifest === undefined ||
      manifest.baseSha !== train.baseSha ||
      JSON.stringify(manifest.members) !== JSON.stringify(train.members)
    )
      return this.log(`train ${train.n}: target or manifest changed: not merging`);
    await this.p.git.fetch();
    if (await this.recutMovedBase(train)) return;
    if ((await this.pendingMoved(train)) || (await this.memberDrift(train)))
      return this.log(`train ${train.n}: a member moved since the cut: not merging`);
    await this.p.gh.mergePr(train.prNumber, {
      matchHead: train.headSha,
      matchBase: train.baseSha,
      manifest,
      subject: landSubject(train.n, train.members),
    });
    this.recordLanded({ ...train, greenAt: train.greenAt ?? this.now.toISOString() }, this.now.toISOString());
    this.log(`merged train ${train.n} (#${train.prNumber})`);
    await this.board();
  }

  // ───────────────────────── a train is open ─────────────────────────

  private trainPr(train: TrainRecord): TrainPrInfo {
    const pr = this.snap.trains.find(t => t.number === train.prNumber);
    if (pr === undefined) throw new Error(`train ${train.n}'s PR is not in the snapshot`);
    return pr;
  }

  async drive(train: TrainRecord): Promise<void> {
    const trainPr = this.trainPr(train);
    // A failed label write leaves the opened PR and its branch intact. The next tick finishes it without another cut.
    if (!trainPr.labels.includes(LABEL.train)) await this.p.gh.addLabels(train.prNumber, [LABEL.train]);
    // A hotfix does not wait for a running train: abort it (naming the CI it throws away) and cut the express train.
    const hot = this.snap.prs.some(pr => hasLabel(pr, LABEL.hotfix) && hasLabel(pr, LABEL.ready))
      ? expressMembers((await this.plan(true)).ordered, this.cfg.base, this.snap.prs, this.cfg.maxSize)
      : [];
    if (hot.length > 0 && train.kind !== 'express' && !this.hold && (await this.runnersAvailable())) {
      await this.abort(train, `hotfix ${hot.map(pr => `#${pr.number}`).join(' ')} is ready`);
      return this.cutTrain({
        cut: true,
        kind: 'express',
        members: hot,
        why: 'a dependency-closed hotfix is ready',
        clearReviewHold: true,
      });
    }
    if (await this.reconcileMembers(train)) return;
    await this.p.git.fetch();
    if (await this.recutMovedBase(train)) return;
    let live = this.st.current;
    if (live === undefined) return;
    const pr = this.trainPr(live);
    // A tick that died between two phases left one of these behind: pick the work up from what GitHub shows.
    if (['ejecting', 'recut', 'rerun-flake'].includes(live.phase)) {
      this.log(`train ${live.n} was left in ${live.phase}: resuming from its checks`);
      live = this.patchTrain({ phase: 'testing' });
    } else if (live.phase === 'attributing') live = (this.setPhase('red'), this.st.current as TrainRecord);
    switch (live.phase) {
      case 'testing':
      case 'recut':
      case 'rerun-flake':
        if (pr.trainCi.state === 'success') await this.green(live);
        else if (pr.trainCi.state === 'failure') await this.red(live, pr);
        return;
      case 'green':
        if (this.cfg.land.auto) await this.land();
        return;
      case 'red':
        await this.red(live, pr);
        return;
      case 'bisecting':
        await this.advanceBisect(live);
        return;
      case 'fixing':
        await this.driveFix(live);
        return;
      case 'base-red':
        return;
      default:
        return;
    }
  }

  /** The members' heads, state and dependencies against what the manifest says. True when it recut or aborted. */
  private async reconcileMembers(train: TrainRecord): Promise<boolean> {
    const keep: PrInfo[] = [];
    const left: { pr: number; why: string; tell: boolean }[] = [];
    let changed = false;
    const missing = train.members.filter(m => this.prOf(m.pr) === undefined).map(m => m.pr);
    const states = missing.length === 0 ? new Map<number, PrStateInfo>() : await this.statesOf(missing);
    for (const member of train.members) {
      const info = this.prOf(member.pr);
      if (info === undefined) {
        left.push({
          pr: member.pr,
          why: states.get(member.pr)?.state === 'MERGED' ? 'it was merged by hand' : 'it was closed',
          tell: false,
        });
        changed = true;
        continue;
      }
      if (info.baseRef !== this.cfg.base) {
        left.push({ pr: member.pr, why: `its base was changed to ${info.baseRef}`, tell: true });
        changed = true;
        continue;
      }
      if (info.headSha === member.sha) {
        keep.push(info);
        continue;
      }
      // The head moved after the cut: the train must not go green on a stale head.
      const fixingIt = train.phase === 'fixing' && train.fix?.pr === member.pr;
      const ready = hasLabel(info, LABEL.ready);
      if (ready && info.readyCi.state === 'success') {
        keep.push(info); // its new head rides: re-cut with it
        changed = true;
      } else if (ready || fixingIt)
        keep.push({ ...info, headSha: member.sha }); // waiting for Ready CI on the new head
      else {
        left.push({ pr: member.pr, why: 'it was pushed after the cut and lost `ready`', tell: true });
        changed = true;
      }
    }
    // A member whose dependency is gone from the train leaves too.
    const merged = new Set<number>();
    const outside = keep.flatMap(pr => this.depsOf(pr)).filter(dep => !keep.some(k => k.number === dep));
    if (outside.length > 0)
      for (const [n, s] of await this.statesOf([...new Set(outside)])) if (s.state === 'MERGED') merged.add(n);
    const placed = order(keep, merged, this.depsOf);
    for (const w of placed.waiting) {
      left.push({
        pr: w.pr,
        why: `it depends on ${w.on.map(n => `#${n}`).join(' ')}, which is not in this train`,
        tell: true,
      });
      changed = true;
    }
    if (!changed) return false;
    const members = placed.ordered;
    for (const l of left.filter(entry => entry.tell))
      await this.p.gh.comment(l.pr, say.leftTrain(l.pr, train.n, l.why));
    if (members.length === 0) {
      await this.abort(train, 'no member is left');
      return true;
    }
    this.log(
      `train ${train.n}: ${left.map(l => `#${l.pr} left (${l.why})`).join('; ')}${left.length === 0 ? 're-cutting with moved heads' : ''}`,
    );
    this.routeTo('recut');
    await this.recut(this.st.current as TrainRecord, members);
    return true;
  }

  /** A member moved and its Ready CI is not green yet: the train waits, and does not report green. */
  private async pendingMoved(train: TrainRecord): Promise<boolean> {
    return train.members.some(m => {
      const info = this.prOf(m.pr);
      return info !== undefined && info.headSha !== m.sha;
    });
  }

  private async memberDrift(train: TrainRecord): Promise<boolean> {
    return train.members.some(m => this.prOf(m.pr)?.headSha !== m.sha);
  }

  private async green(train: TrainRecord): Promise<void> {
    if (await this.pendingMoved(train)) {
      this.log(`train ${train.n} passed, but a member moved after the cut: waiting for its Ready CI`);
      return;
    }
    this.setPhase('green');
    this.patchTrain({ greenAt: this.now.toISOString() });
    this.log(`train ${train.n} is green`);
    await this.notifyOnce(
      `green:${train.n}:${train.headSha}`,
      'action',
      say.greenMessage(train.n, train.prUrl, train.members),
    );
    if (this.cfg.land.auto) await this.land();
  }

  // ───────────────────────── red ─────────────────────────

  private async red(train: TrainRecord, pr: TrainPrInfo): Promise<void> {
    let live = train;
    if (live.phase !== 'red') {
      this.setPhase('red');
      live = this.patchTrain({ redAt: this.now.toISOString() });
    }
    if (
      live.lastRunReadAt !== undefined &&
      minutesBetween(new Date(live.lastRunReadAt), this.now) < this.cfg.api.runPollMinutes
    )
      return;
    const report = await this.p.gh.failureReport(pr.headSha, pr.trainCi, live.awaitingRun);
    live = this.patchTrain({ lastRunReadAt: this.now.toISOString() });
    if (report === undefined) return this.log(`train ${live.n} is red but its run cannot be read yet`);
    this.patchTrain({ awaitingRun: undefined });
    const result = classify(report);

    if (result.kind === 'infra') {
      if (live.infraReruns < this.cfg.onRed.infraReruns) {
        await this.p.gh.rerunFailedJobs(report.runId);
        this.setPhase('rerun-flake');
        this.setPhase('testing');
        this.patchTrain({
          infraReruns: live.infraReruns + 1,
          awaitingRun: { id: report.runId, attempt: report.attempt ?? 1 },
        });
        this.log(`train ${live.n}: infra failure (${result.jobs.join(', ')}); reran the failed jobs once`);
        return;
      }
      return this.unattributed(
        live,
        `infrastructure failed again (${result.jobs.join(', ')}) after ${live.infraReruns} rerun(s)`,
      );
    }
    if (result.kind === 'unknown')
      return this.unattributed(live, `it failed without naming a file (${result.jobs.join(', ')})`);

    const files = [...result.tests.unit, ...result.tests.int, ...result.gates];
    this.patchTrain({ failing: files, runUrl: report.url });
    this.setPhase('attributing');
    // Every test red first runs the same files on the bare base, even when scope appears to name one owner.
    if (result.tests.unit.length + result.tests.int.length > 0)
      return this.startBisect(this.st.current as TrainRecord, result.tests);
    await this.attributeFailure(this.st.current as TrainRecord, [], result.gates);
  }

  /** Returns true once attribution handled the red; false asks the caller to continue the prefix search. */
  private async attributeFailure(
    live: TrainRecord,
    tests: readonly string[],
    gates: readonly string[],
  ): Promise<boolean> {
    const reach = await Promise.all(live.members.map(member => this.reach(member, live.baseSha)));
    const found = attribute(tests, gates, reach, await this.p.git.packages());

    if (found.suspects.length > 0 && found.unresolvedTests.length === 0 && found.unresolvedGates.length === 0) {
      await this.blame(this.st.current as TrainRecord, found.suspects, live.runUrl ?? live.prUrl);
      return true;
    }
    if (found.unresolvedTests.length > 0) return false;
    await this.unattributed(
      this.st.current as TrainRecord,
      `gate failure(s) no single member changed (${found.unresolvedGates.join(', ')})`,
    );
    this.setPhase(live.phase === 'bisecting' ? 'inconclusive' : 'red');
    return true;
  }

  private async unattributed(train: TrainRecord, why: string): Promise<void> {
    await this.notifyOnce(
      `unattributed:${train.n}:${train.headSha}`,
      'blocker',
      `train ${train.n} (${train.prUrl}) is red and the cutter cannot name a member: ${why}. A lead decides: bun scripts/train/train.ts eject <pr> or abort`,
    );
  }

  /** Scope attribution named one owner per failing file. */
  private async blame(
    train: TrainRecord,
    suspects: readonly { readonly pr: number; readonly files: readonly string[] }[],
    runUrl: string,
  ): Promise<void> {
    const byPr = new Map(suspects.map(s => [s.pr, s.files] as const));
    if (this.cfg.onRed.mode === 'eject-first')
      return this.eject(
        train,
        suspects.map(s => s.pr),
        byPr,
        'its change reaches the failing files',
        runUrl,
      );
    return this.holdForFix(train, suspects[0] as { pr: number; files: readonly string[] }, runUrl);
  }

  /** fix-hold: one fix round for the suspect; the train stays open and red until the fix or the deadline. */
  private async holdForFix(
    train: TrainRecord,
    suspect: { readonly pr: number; readonly files: readonly string[] },
    runUrl: string | undefined,
  ): Promise<void> {
    const used = train.rounds[String(suspect.pr)] ?? 0;
    if (used >= this.cfg.onRed.fixRounds)
      return this.eject(
        train,
        [suspect.pr],
        new Map([[suspect.pr, suspect.files]]),
        `still red after ${used} fix round(s)`,
        runUrl,
      );
    const deadline = plusMinutes(this.now, this.cfg.onRed.fixWaitMinutes);
    this.setPhase('fixing');
    this.patchTrain({
      fix: { pr: suspect.pr, round: used + 1, deadline: deadline.toISOString(), files: suspect.files },
      rounds: { ...train.rounds, [String(suspect.pr)]: used + 1 },
    });
    await this.p.gh.comment(
      suspect.pr,
      say.fixRequested(suspect.pr, train.n, suspect.files, clockText(deadline, this.cfg.timeZone)),
    );
    await this.notify(
      'blocker',
      `train ${train.n} red: #${suspect.pr} (${suspect.files.slice(0, 4).join(', ')}); one fix round until ${clockText(deadline, this.cfg.timeZone)} — ${runUrl ?? train.prUrl}`,
    );
  }

  private async driveFix(train: TrainRecord): Promise<void> {
    const fix = train.fix;
    if (fix === undefined) return;
    if (this.now.getTime() >= new Date(fix.deadline).getTime())
      return this.eject(train, [fix.pr], new Map([[fix.pr, fix.files]]), 'no fix by the deadline', train.runUrl);
    // A pushed + re-readied fix was already taken by `reconcileMembers` (it re-cuts with the new head).
  }

  /** The caller refreshes the remote first, including when base-red or already green. */
  private async recutMovedBase(train: TrainRecord): Promise<boolean> {
    const base = await this.p.git.baseSha();
    if (base === train.baseSha) return false;
    this.log(`train ${train.n}: the base moved (${train.baseSha.slice(0, 8)} → ${base.slice(0, 8)}): re-cutting on it`);
    await this.cleanProbes(train);
    this.routeTo('recut');
    await this.recut(this.st.current as TrainRecord, this.wantedOf(train));
    return true;
  }

  // ───────────────────────── bisect ─────────────────────────

  private async startBisect(train: TrainRecord, tests: Readonly<Record<Tier, readonly string[]>>): Promise<void> {
    this.patchTrain({
      bisect: bisect.start(
        train.members.map(m => m.pr),
        tests,
      ),
    });
    this.setPhase('bisecting');
    this.log(
      `train ${train.n}: ${train.members.length} members, no single owner: bisecting by prefixes (≤ ${bisect.maxProbes(train.members.length)} probes + the base)`,
    );
    await this.advanceBisect(this.st.current as TrainRecord);
  }

  private async advanceBisect(train: TrainRecord): Promise<void> {
    let state = train.bisect;
    if (state === undefined) return;
    const last = state.probes.at(-1);
    if (last !== undefined && last.result === undefined) {
      // A published prefix is journaled BEFORE dispatch. If the process died at the dispatch boundary, reuse that
      // exact SHA and label; rebuilding a merge here would change its timestamp and start another paid run.
      const { files } = state;
      if (
        (['unit', 'int'] as const).some(tier => files[tier].length > 0 && !last.runs.some(run => run.tier === tier))
      ) {
        await this.dispatchProbe(train, state, last);
        return;
      }
      if (
        train.lastRunReadAt !== undefined &&
        minutesBetween(new Date(train.lastRunReadAt), this.now) < this.cfg.api.runPollMinutes
      )
        return;
      const verdicts: ProbeVerdict[] = [];
      for (const run of last.runs)
        verdicts.push(await this.p.gh.bisectResult(run.runId, state.files[run.tier], last.sha));
      this.patchTrain({ lastRunReadAt: this.now.toISOString() });
      if (verdicts.includes('running')) return;
      // One reproduced failure answers the probe. Otherwise a run that died or ran no test proves nothing: it is run
      // again, a bounded number of times, and the search does not move until every run has said something.
      const unsettled = verdicts.includes('red')
        ? []
        : last.runs.filter((_, i) => verdicts[i] === 'infra' || verdicts[i] === 'unobserved');
      if (unsettled.length > 0) {
        const attempts = last.attempts ?? 1;
        if (attempts >= this.cfg.onRed.probeAttempts) return this.bisectInconclusive(train, last, verdicts);
        const retry = { ...last, runs: last.runs.filter(run => !unsettled.includes(run)), attempts: attempts + 1 };
        state = { ...state, probes: [...state.probes.slice(0, -1), retry] };
        this.patchTrain({ bisect: state });
        await this.save();
        await this.dispatchProbe(train, state, retry);
        this.log(
          `train ${train.n}: probe ${last.k} proved nothing (${verdicts.join(', ')}): run again (attempt ${attempts + 1})`,
        );
        return;
      }
      const red = verdicts.includes('red');
      state = {
        ...bisect.record(state, last.k, red),
        probes: [...state.probes.slice(0, -1), { ...last, result: red ? 'red' : 'green' }],
      };
      this.patchTrain({ bisect: state });
    }
    const step = bisect.next(state);
    if (
      state.baseChecked &&
      !bisect.baseRed(state) &&
      state.probes.length === 1 &&
      state.probes[0]?.result === 'green'
    ) {
      const tests = [...state.files.unit, ...state.files.int];
      const gates = (train.failing ?? []).filter(file => !tests.includes(file));
      if (await this.attributeFailure(this.st.current as TrainRecord, tests, gates)) return;
    }
    if (step.kind === 'base-red') {
      this.setPhase('base-red');
      await this.cleanProbes(this.st.current as TrainRecord);
      await this.notify(
        'blocker',
        `train ${train.n} is red, but the same files are red on the bare base (${train.baseSha.slice(0, 10)}): nobody is blamed; the train waits for the base`,
      );
      return;
    }
    if (step.kind === 'done') {
      const files = new Map([[step.culprit, train.failing ?? []]]);
      await this.cleanProbes(this.st.current as TrainRecord);
      if (this.cfg.onRed.mode === 'eject-first')
        return this.eject(
          this.st.current as TrainRecord,
          [step.culprit],
          files,
          'the first prefix that fails is the one that adds it',
          train.runUrl,
        );
      return this.holdForFix(
        this.st.current as TrainRecord,
        { pr: step.culprit, files: train.failing ?? [] },
        train.runUrl,
      );
    }
    const k = step.kind === 'base' ? 0 : step.k;
    const prefix = state.members.slice(0, k).map(pr => train.members.find(m => m.pr === pr) as Member);
    const probe =
      k === 0
        ? { ref: train.baseSha, sha: train.baseSha }
        : await this.p.git.buildProbe({ n: train.n, k, baseSha: train.baseSha, members: prefix, fixes: train.fixes });
    const pending: Probe = { k, ref: probe.ref, sha: probe.sha, runs: [], attempts: 1 };
    state = { ...state, probes: [...state.probes, pending] };
    this.patchTrain({ bisect: state });
    await this.save();
    await this.dispatchProbe(train, state, pending);
    this.log(`train ${train.n}: probe of the base + first ${k} member(s) dispatched`);
  }

  private async dispatchProbe(
    train: TrainRecord,
    state: NonNullable<TrainRecord['bisect']>,
    probe: Probe,
  ): Promise<void> {
    const runs = [...probe.runs];
    for (const tier of ['unit', 'int'] as const) {
      const files = state.files[tier];
      if (files.length > 0 && !runs.some(run => run.tier === tier)) {
        runs.push({
          tier,
          runId: await this.p.gh.dispatchBisect({
            ref: probe.sha,
            files,
            tier,
            label: probeLabel(train.n, train.headSha, probe.sha, files, probe.k, tier, probe.attempts ?? 1),
          }),
        });
        this.patchTrain({
          bisect: { ...state, probes: [...state.probes.slice(0, -1), { ...probe, runs: [...runs] }] },
          lastRunReadAt: this.now.toISOString(),
        });
        await this.save();
      }
    }
  }

  /** The probes proved nothing within their attempts: nobody is blamed, the train waits for a lead. */
  private async bisectInconclusive(train: TrainRecord, probe: Probe, verdicts: readonly ProbeVerdict[]): Promise<void> {
    this.setPhase('inconclusive');
    await this.cleanProbes(this.st.current as TrainRecord);
    const runs = probe.runs
      .map((run, i) => `${run.tier}: ${verdicts[i]} https://github.com/${this.cfg.repo}/actions/runs/${run.runId}`)
      .join('; ');
    await this.notify(
      'blocker',
      `train ${train.n} is red and the targeted re-run could not tell after ${probe.attempts ?? 1} attempt(s) (${runs}); nobody is blamed. Next: \`train.ts eject <pr>\` to take a PR out, or \`train.ts abort\``,
    );
  }

  private async cleanProbes(train: TrainRecord): Promise<void> {
    const refs = (train.bisect?.probes ?? []).filter(probe => probe.k > 0).map(probe => probe.ref);
    if (refs.length > 0) await this.p.git.deleteBranches(refs);
  }

  // ───────────────────────── eject, recut, abort ─────────────────────────

  /** Rebuilds the train WITHOUT the culprits (never a revert) and reruns the rest. */
  private async eject(
    train: TrainRecord,
    culprits: readonly number[],
    files: ReadonlyMap<number, readonly string[]>,
    why: string,
    runUrl: string | undefined,
  ): Promise<void> {
    this.routeTo('ejecting');
    const infos = this.wantedOf(train);
    const gone = new Set(dependantsOf(culprits, infos, this.depsOf));
    for (const pr of culprits) {
      const info = this.prOf(pr);
      await this.p.gh.removeLabels(pr, [LABEL.ready]);
      await this.p.gh.addLabels(pr, [LABEL.ejected]);
      await this.p.gh.comment(pr, say.ejected(pr, train.n, files.get(pr) ?? [], runUrl, why));
      if (info !== undefined) this.patch({ ejectedAt: { ...this.st.ejectedAt, [String(pr)]: info.headSha } });
    }
    for (const pr of gone)
      if (!culprits.includes(pr))
        await this.p.gh.comment(
          pr,
          say.leftTrain(pr, train.n, `it depends on ejected ${culprits.map(c => `#${c}`).join(' ')}`),
        );
    const rest = infos.filter(info => !gone.has(info.number));
    this.patchTrain({
      ejected: [...train.ejected, ...culprits.map(pr => ({ pr, reason: why }))],
      bisect: undefined,
      fix: undefined,
    });
    await this.notify(
      'blocker',
      `train ${train.n} red: ejected ${culprits.map(c => `#${c}`).join(' ')} (${why}); ${rest.length === 0 ? 'nobody is left' : `rebuilt with ${rest.length} PR(s) and rerunning`} — ${runUrl ?? train.prUrl}`,
    );
    if (rest.length === 0) return this.abort(this.st.current as TrainRecord, 'every member was ejected');
    this.setPhase('recut');
    await this.recut(this.st.current as TrainRecord, rest);
  }

  /** Builds `train/<n>` again from the base with `wanted` (their `headSha` is what rides) and force-pushes it. */
  private async recut(train: TrainRecord, wanted: readonly PrInfo[]): Promise<void> {
    await this.p.git.fetch();
    const built = await this.buildAndPublish(train.n, wanted, train.fixes, train.headSha);
    await this.tellLeftOut(built.left);
    if (built.members.length === 0) return this.abort(train, 'nothing merged cleanly');
    const now = this.now.toISOString();
    this.setPhase('testing');
    this.patchTrain({
      baseSha: built.baseSha,
      headSha: built.headSha,
      pushedAt: now,
      members: built.members,
      infraReruns: 0,
      failing: undefined,
      runUrl: undefined,
      bisect: undefined,
      fix: undefined,
      redAt: undefined,
      greenAt: undefined,
      lastRunReadAt: undefined,
      awaitingRun: undefined,
    });
    const next = this.st.current as TrainRecord;
    await this.p.gh.editPr(next.prNumber, {
      title: trainTitle(next.n, next.members),
      body: this.bodyOf(next, wanted, built.left, 'running (re-cut)'),
    });
    this.log(`train ${next.n} re-cut: ${next.members.map(m => `#${m.pr}`).join(' ')}`);
  }

  async abort(train: TrainRecord, why: string): Promise<void> {
    const thrown = await this.p.gh.vcpuMinutes(train.headSha);
    await this.p.gh.comment(train.prNumber, say.aborted(train.n, why, thrown, train.members));
    await this.p.gh.closePr(train.prNumber);
    await this.cleanProbes(train);
    await this.p.git.deleteBranches([trainBranch(train.n)]);
    this.endTrain(train, 'aborted');
    this.log(`train ${train.n} aborted: ${why}`);
  }

  async manualEject(pr: number): Promise<void> {
    const train = this.st.current;
    if (train === undefined || !train.members.some(m => m.pr === pr)) return this.log(`#${pr} is not in an open train`);
    await this.eject(train, [pr], new Map(), 'a lead ejected it', train.runUrl);
    await this.board();
  }

  async addFix(sha: string): Promise<void> {
    const train = this.st.current;
    if (train === undefined) return this.log('no train is open');
    const forPrs = await this.p.git.fixTrailer(sha);
    if (forPrs === undefined)
      return this.log(`${sha} has no "Train-Fix-For: #a #b" trailer: a fix for one PR goes on that PR's own branch`);
    if (!forPrs.every(pr => train.members.some(m => m.pr === pr)))
      return this.log(`${sha} names a PR that is not in train ${train.n}`);
    this.patchTrain({ fixes: [...train.fixes, sha] });
    this.routeTo('recut');
    await this.recut(this.st.current as TrainRecord, this.wantedOf(this.st.current as TrainRecord));
    await this.board();
  }

  // ───────────────────────── cutting ─────────────────────────

  private async buildAndPublish(
    n: number,
    wanted: readonly PrInfo[],
    fixes: readonly string[],
    leaseSha: string | undefined,
  ): Promise<Built> {
    let list = [...wanted];
    const left: Left[] = [];
    const baseSha = await this.p.git.baseSha();
    let applied = fixes;
    for (;;) {
      if (list.length === 0) return { baseSha, headSha: '', members: [], left };
      const result = await this.p.git.build({
        n,
        baseSha,
        members: list.map(pr => ({ pr: pr.number, sha: pr.headSha })),
        fixes: applied,
      });
      if (result.fixConflicts.length > 0) {
        applied = applied.filter(sha => !result.fixConflicts.includes(sha));
        await this.notify(
          'blocker',
          `train ${n}: clash fix(es) ${result.fixConflicts.map(s => s.slice(0, 8)).join(' ')} no longer apply and were dropped`,
        );
        continue;
      }
      if (result.conflicts.length === 0) break;
      const bad = result.conflicts.map(c => c.pr);
      for (const conflict of result.conflicts) {
        const before = list.slice(
          0,
          list.findIndex(pr => pr.number === conflict.pr),
        );
        const changed = await Promise.all(
          before.map(async pr => ({
            pr: pr.number,
            changed: (await this.reach({ pr: pr.number, sha: pr.headSha }, baseSha)).changed,
          })),
        );
        left.push({
          pr: conflict.pr,
          reason: 'conflict',
          files: conflict.files,
          withPrs: conflictingWith(conflict.files, changed),
        });
      }
      const gone = new Set(dependantsOf(bad, list, this.depsOf));
      for (const pr of gone) if (!bad.includes(pr)) left.push({ pr, reason: 'dependency', files: [], withPrs: bad });
      list = list.filter(pr => !gone.has(pr.number));
    }
    const members = list.map(pr => ({ pr: pr.number, sha: pr.headSha }));
    const headSha = await this.p.git.commitManifest(formatManifest({ n, baseSha, members }));
    await this.p.git.publish(trainBranch(n), leaseSha);
    return { baseSha, headSha, members, left };
  }

  private async tellLeftOut(left: readonly Left[]): Promise<void> {
    for (const l of left) {
      const pr = this.prOf(l.pr);
      const key = `left:${l.reason}:${l.pr}:${pr?.headSha ?? ''}`;
      if (l.reason === 'conflict')
        await this.commentOnce(key, l.pr, say.conflict(l.pr, l.files, l.withPrs, this.cfg.base));
      else await this.commentOnce(key, l.pr, say.waitingOnDependency(l.pr, l.withPrs));
    }
  }

  private bodyOf(train: TrainRecord, infos: readonly PrInfo[], left: readonly Left[], phase: string): string {
    return trainBody({
      n: train.n,
      baseSha: train.baseSha,
      members: train.members.map((m, index) => {
        const info = infos.find(pr => pr.number === m.pr);
        return {
          ...m,
          title: info?.title ?? '',
          ...(info?.readyCi.url === undefined ? {} : { readyCiUrl: info.readyCi.url }),
          reason: index === 0 ? 'oldest ready' : 'ready, in order',
        };
      }),
      leftOut: left.map(l => ({
        pr: l.pr,
        reason:
          l.reason === 'conflict'
            ? `conflicts in ${l.files.slice(0, 4).join(', ')}`
            : `depends on ${l.withPrs.map(n => `#${n}`).join(' ')}`,
      })),
      phase,
    });
  }

  /** Hands a decided cut to git and GitHub: build, publish, open the PR, say so on each member. */
  private async cutTrain(decision: Extract<CutDecision, { cut: true }>): Promise<void> {
    await this.p.git.fetch();
    const n = Math.max(this.st.lastN, await this.p.gh.highestTrainNumber()) + 1;
    const built = await this.buildAndPublish(n, decision.members, [], undefined);
    if (built.members.length === 0) {
      await this.tellLeftOut(built.left);
      return this.log(`train ${n}: nothing merged cleanly; no train cut`);
    }
    const members = built.members;
    const record: TrainRecord = {
      n,
      prNumber: 0,
      prUrl: '',
      kind: decision.kind,
      baseSha: built.baseSha,
      headSha: built.headSha,
      cutAt: this.now.toISOString(),
      pushedAt: this.now.toISOString(),
      members,
      phase: 'testing',
      infraReruns: 0,
      fixes: [],
      ejected: [],
      rounds: {},
    };
    // Journal the already-published branch before attempting creation. A refused create must retry the PR on this
    // head, never build/push train/<n> again with an empty lease. An uncertain create is confirmed before retrying.
    this.patch({
      opening: {
        train: record,
        body: this.bodyOf(record, decision.members, built.left, 'running'),
        nightKey: decision.nightKey,
      },
    });
    await this.save();
    await this.tellLeftOut(built.left);
    await this.finishOpening(false);
  }

  private async finishOpening(recover: boolean): Promise<void> {
    const pending = this.st.opening;
    if (pending === undefined) return;
    const { train: record } = pending;
    const { n, members } = record;
    const input: OpenTrainPr = {
      branch: trainBranch(record.n),
      headSha: record.headSha,
      base: this.cfg.base,
      title: trainTitle(n, members),
      body: pending.body,
    };
    const existing = recover ? await this.p.gh.findTrainPr(input) : undefined;
    const opened = existing ?? (await this.p.gh.openTrainPr(input));
    this.patch({
      lastN: n,
      opening: undefined,
      current: { ...record, prNumber: opened.number, prUrl: opened.url },
      reviewHoldSince: undefined,
      followOn: ['night', 'follow-on'].includes(record.kind) ? this.st.followOn : false,
      ...(pending.nightKey === undefined ? {} : { lastNightKey: pending.nightKey }),
    });
    await this.save();
    await this.p.gh.addLabels(opened.number, [LABEL.train]);
    this.log(`cut train ${n} (${record.kind}): ${members.map(m => `#${m.pr}`).join(' ')} → ${opened.url}`);
    for (const m of members) {
      await this.commentOnce(`joined:${n}:${m.pr}`, m.pr, say.joined(n, opened.url, m.pr));
      if (this.prOf(m.pr)?.labels.includes(LABEL.ejected)) await this.p.gh.removeLabels(m.pr, [LABEL.ejected]);
      if (this.prOf(m.pr)?.labels.includes(LABEL.now)) await this.p.gh.removeLabels(m.pr, [LABEL.now]);
    }
    if (this.cfg.board.task !== '') await this.p.fy.boardLink(this.cfg.board.task, opened.url);
  }

  async manualCut(): Promise<void> {
    await this.reconcile();
    if (this.st.current === undefined && this.st.opening !== undefined) await this.finishOpening(true);
    if (this.st.current !== undefined) return this.log(`train ${this.st.current.n} is open: one train at a time`);
    if (this.st.landing !== undefined) return this.log('the last train is still being checked as landed');
    const plan = await this.plan();
    if (plan.ordered.length === 0) return this.log('nothing is eligible');
    if (this.hold || !(await this.runnersAvailable())) return this.log('cut waits for the hold file or busy runners');
    await this.cutTrain({
      cut: true,
      kind: 'manual',
      members: plan.ordered.slice(0, this.cfg.maxSize),
      why: 'cut by a lead',
      clearReviewHold: true,
    });
    await this.board();
  }

  // ───────────────────────── no train: should one be cut ─────────────────────────

  private async plan(includeCurrent = false): Promise<{
    readonly ordered: readonly PrInfo[];
    readonly blocked: number;
    readonly waiting: readonly { readonly pr: number; readonly reason: string; readonly on: readonly number[] }[];
    readonly why: ReadonlyMap<number, string>;
    readonly needsRetarget: readonly { readonly pr: PrInfo; readonly parent: number }[];
  }> {
    const inTrain = new Set(includeCurrent ? [] : (this.st.current?.members.map(m => m.pr) ?? []));
    const classified = classifyPrs(this.snap.prs, this.cfg.base, this.st, inTrain);
    const outside = [
      ...new Set(
        classified.eligible
          .flatMap(pr => this.depsOf(pr))
          .filter(dep => !classified.eligible.some(e => e.number === dep)),
      ),
    ];
    const merged = new Set<number>();
    if (outside.length > 0) for (const [n, s] of await this.statesOf(outside)) if (s.state === 'MERGED') merged.add(n);
    const placed = order(classified.eligible, merged, this.depsOf);
    return {
      ordered: placed.ordered,
      blocked: placed.waiting.length,
      waiting: placed.waiting,
      why: classified.why,
      needsRetarget: classified.needsRetarget,
    };
  }

  /** Reads only: the plan and what the cutter would do about it now. */
  private async evaluate(): Promise<{
    readonly plan: Awaited<ReturnType<Run['plan']>>;
    readonly decision: CutDecision;
  }> {
    const plan = await this.plan();
    const reviewing = this.snap.prs.filter(pr => pr.baseRef === this.cfg.base && hasLabel(pr, LABEL.reviewing)).length;
    const express = plan.ordered.some(pr => hasLabel(pr, LABEL.hotfix))
      ? expressMembers(plan.ordered, this.cfg.base, this.snap.prs, this.cfg.maxSize)
      : [];
    let decision = decideCut({
      config: this.cfg,
      now: this.now,
      ordered: plan.ordered,
      blocked: plan.blocked,
      reviewing,
      holdFile: this.hold,
      state: this.st,
      express,
    });
    if (decision.cut) {
      const queued = await this.p.namespace.oldestQueuedMinutes();
      decision = afterBusyCheck(decision, queued, this.cfg);
      this.patch({
        namespaceBusySince:
          queued > this.cfg.busy.namespaceQueuedMinutes
            ? (this.st.namespaceBusySince ?? this.now.toISOString())
            : undefined,
      });
    }

    this.waiting = { decision, ordered: plan.ordered, why: plan.why };
    return { plan, decision };
  }

  private async runnersAvailable(): Promise<boolean> {
    const queued = await this.p.namespace.oldestQueuedMinutes();
    const busy = queued > this.cfg.busy.namespaceQueuedMinutes;
    this.patch({ namespaceBusySince: busy ? (this.st.namespaceBusySince ?? this.now.toISOString()) : undefined });
    return !busy;
  }

  async consider(): Promise<void> {
    if (this.st.landing !== undefined)
      return this.log(`train ${this.st.landing.n} merged; waiting for its members to read MERGED before cutting again`);
    const first = await this.plan();
    await this.retarget(first.needsRetarget);
    for (const w of first.waiting)
      if (w.reason === 'dependency')
        await this.commentOnce(`dep:${w.pr}:${w.on.join(',')}`, w.pr, say.waitingOnDependency(w.pr, w.on));
    const { plan, decision } = await this.evaluate();
    if (decision.cut) return this.cutTrain(decision);
    this.log(`no cut: ${decision.reason} — ${decision.detail}`);
    this.patch({
      reviewHoldSince: decision.reviewHoldSince ?? (decision.clearReviewHold ? undefined : this.st.reviewHoldSince),
      // The follow-on lasts while the night does, or while PRs remain; a day with an empty queue ends it.
      ...(plan.ordered.length === 0 &&
      plan.blocked === 0 &&
      inDay(this.now, { zone: this.cfg.timeZone, from: this.cfg.day.from, to: this.cfg.day.to })
        ? { followOn: false }
        : {}),
    });
  }

  /** What the last `consider` decided, for the status lines and the stale-ready clock. */
  waiting:
    | { readonly decision: CutDecision; readonly ordered: readonly PrInfo[]; readonly why: ReadonlyMap<number, string> }
    | undefined;

  /** A stacked PR: Depends-On first (so the edge survives), then retarget; its Ready CI must rerun green before it rides. */
  private async retarget(items: readonly { readonly pr: PrInfo; readonly parent: number }[]): Promise<void> {
    for (const { pr, parent } of items) {
      await this.p.gh.editPr(pr.number, { body: withDependsOn(pr.body, parent) });
      await this.p.gh.editPr(pr.number, { base: this.cfg.base });
      this.patch({ retargeted: { ...this.st.retargeted, [String(pr.number)]: this.now.toISOString() } });
      await this.commentOnce(
        `retarget:${pr.number}:${parent}`,
        pr.number,
        say.retargeted(pr.number, parent, this.cfg.base),
      );
    }
  }

  // ───────────────────────── alarms and the board ─────────────────────────

  async alarms(): Promise<void> {
    const a = this.cfg.alarms;
    const breaches: Breach[] = [];
    const train = this.st.current;
    if (train === undefined && this.waiting !== undefined && this.waiting.ordered.length > 0) {
      const night = !this.waiting.decision.cut && this.waiting.decision.nightWait === true;
      if (!night)
        breaches.push({
          key: 'stale-ready',
          since: this.waiting.ordered.map(pr => pr.readyAt ?? pr.createdAt).sort()[0] as string,
          thresholdMinutes: a.staleReadyMinutes,
          message: `${this.waiting.ordered.length} eligible PR(s) have waited with no train open (${this.waiting.decision.cut ? 'cutting' : this.waiting.decision.reason})`,
        });
    }
    if (train !== undefined) {
      const pr = this.snap.trains.find(t => t.number === train.prNumber);
      if (pr !== undefined && pr.fullCi.state === 'none' && pr.trainCi.state === 'none')
        breaches.push({
          key: `checks-not-started:${train.n}:${train.headSha}`,
          since: train.pushedAt,
          thresholdMinutes: a.checksNotStartedMinutes,
          message: `train ${train.n} (${train.prUrl}) has started no checks since it was pushed`,
        });
      if (train.phase !== 'green')
        breaches.push({
          key: `train-running:${train.n}`,
          since: train.cutAt,
          thresholdMinutes: a.trainRunningMinutes,
          message: `train ${train.n} (${train.prUrl}) has been open too long (${train.phase})`,
        });
      if (train.phase === 'green' && train.greenAt !== undefined)
        breaches.push({
          key: `green-unmerged:${train.n}`,
          since: train.greenAt,
          thresholdMinutes: a.greenUnmergedMinutes,
          message: `train ${train.n} has been green and unmerged: ${say.landCommand()}`,
        });
      if (train.phase === 'fixing' && train.fix !== undefined)
        breaches.push({
          key: `fix-deadline:${train.n}:${train.fix.pr}`,
          since: train.fix.deadline,
          thresholdMinutes: 0,
          message: `the fix deadline for #${train.fix.pr} on train ${train.n} has passed`,
        });
    }
    if (this.st.namespaceBusySince !== undefined)
      breaches.push({
        key: 'namespace-busy',
        since: this.st.namespaceBusySince,
        thresholdMinutes: a.namespaceBusyMinutes,
        message: 'the paid runners have been full: no train can be cut',
      });
    const landing = this.st.landing;
    if (landing !== undefined)
      breaches.push({
        key: `member-not-merged:${landing.n}`,
        since: landing.mergedAt,
        thresholdMinutes: a.memberNotMergedMinutes,
        message: `train ${landing.n} merged but a member does not read MERGED`,
      });
    const due = dueAlarms(breaches, this.st.alarms, this.now);
    this.patch({ alarms: due.sent });
    for (const alarm of due.send) await this.notify('blocker', alarm.message);
  }

  private async setBoardLine(line: string): Promise<void> {
    if (line === this.st.lastPhaseLine) return;
    this.patch({ lastPhaseLine: line });
    if (this.cfg.board.task !== '') await this.p.fy.boardStatus(this.cfg.board.task, line);
    else this.log(`board: ${line}`);
  }

  async board(): Promise<void> {
    const train = this.st.current;
    if (train !== undefined) return this.setBoardLine(trainLine(train, this.cfg, this.st.history));
    if (this.st.landing !== undefined || this.waiting === undefined) return; // `afterLand` writes "landed" once the members read MERGED
    const ordered = this.waiting.ordered;
    const next = nextCutBy(this.cfg, this.now, ordered, false);
    const rule =
      ordered.length === 0
        ? `at ${this.cfg.day.minReady} ready, else ${clockText(next, this.cfg.timeZone)}`
        : clockText(next, this.cfg.timeZone);
    const line = idleLine(ordered.length, rule);
    // The idle line changes with the count, not with the clock: keep what is written to when the count or rule changes.
    return this.setBoardLine(line);
  }

  // ───────────────────────── reading ─────────────────────────

  statusLines(): string[] {
    const train = this.st.current;
    if (train === undefined) return [this.st.lastPhaseLine ?? 'no train'];
    return [
      trainLine(train, this.cfg, this.st.history),
      `  ${train.prUrl}`,
      `  members: ${train.members.map(m => `#${m.pr}`).join(' ')}; ETA basis: median ${Math.round(etaMinutes(this.st.history, this.cfg))} min`,
    ];
  }

  /** One line for one PR (`status --pr <n>`): where is it, and what would it do next. */
  async statusOf(pr: number): Promise<string> {
    const train = this.st.current;
    if (train !== undefined && train.members.some(m => m.pr === pr))
      return `in train ${train.n} (${trainLine(train, this.cfg, this.st.history).replace(/^train \d+: /u, '')}): ${train.prUrl}`;
    const info = this.prOf(pr);
    if (info === undefined) {
      const [state] = await this.p.gh.prStates([pr]);
      return state === undefined ? `#${pr} not found` : `#${pr} is ${state.state.toLowerCase()}`;
    }
    if (hasLabel(info, LABEL.ejected) && !hasLabel(info, LABEL.ready))
      return `ejected from a train: fix the failing files, then run: ${say.proveCommand(pr)}`;
    if (!hasLabel(info, LABEL.ready)) return `not ready: run task ci:prove, push, then: ${say.readyCommand(pr)}`;
    await this.evaluate();
    const why = this.waiting?.why.get(pr);
    if (why !== undefined) return `waiting: ${why}`;
    const decision = this.waiting?.decision;
    if (decision === undefined) return `#${pr} is eligible`;
    return waitingLine(decision, this.waiting?.ordered.length ?? 0, this.cfg);
  }
}

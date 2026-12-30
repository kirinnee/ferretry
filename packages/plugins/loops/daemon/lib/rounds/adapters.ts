/**
 * THE RUNNER'S ADAPTERS (E10): each port of `ports.ts` over the plugin that answers it. They hold no state and decide nothing; a
 * port that cannot be answered (a plugin that is off) THROWS, so a tick leaves the run where it was and says so, never reading a
 * missing answer as "no" (a run is stopped only on a fact, never on an absence).
 */
import { type BoardApi, type TaskView, livePrs } from '@ferretry/plugin-board/contract';
import {
  type FerretId,
  type FerretsApi,
  RESUME_LEFT_TO_WARDEN,
  STOP_DECLINED,
  STOP_LAUNCH_MOVED,
} from '@ferretry/core-ferrets/contract';
import { clipLines } from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { RuntimeHere } from './round-roles-source.ts';
import type { PlacementApi } from '@ferretry/plugin-terminals/contract';
import { ApiError, type ChildHandle, type Clock, type RootHandle, type SpawnPort } from '@ferretry/kernel/contract';
import { createHash } from 'node:crypto';
import { milliseconds, err, ok, type Result } from '@ferretry/std';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  type MachineLoopCeiling,
  type ProjectLoopSettings,
} from '../../../contract/index.ts';
import type { Reconciler } from '../reconcile.ts';
import { leadStandingOf } from '../lead-standing.ts';
import type { RoundFamily } from './run-family.ts';
import { standingAfterRestart } from './restart-wait.ts';
import { ownerWordsOf } from './owner-words.ts';
import type {
  CommandResult,
  CommandSnapshot,
  RoleStanding,
  RoundBoard,
  RoundCi,
  RoundCommands,
  RoundFerrets,
  RoundGit,
  RoundLimits,
  RoundMakers,
  RoundWake,
  TaskFacts,
} from './ports.ts';

const present = <T>(what: string, value: T | undefined): T => {
  if (value === undefined) throw new Error(`${what} is not running`);
  return value;
};

// ── the board ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const REVIEW_TAGS = ['security', 'data'] as const;

/** What the runner reads of a task view: the Work block's facts, flattened. */
export const factsOf = (view: TaskView): TaskFacts => {
  const work = view.work;
  const triage = work?.triage;
  const deadline = work?.deadline === undefined ? undefined : Date.parse(work.deadline);
  return {
    task: view.id,
    title: view.title,
    branch: view.links.branch ?? undefined,
    project: view.projectId,
    stage: work?.stage,
    kind: work?.kind,
    size: triage?.size,
    risk: triage?.risk.level,
    reviewTags: REVIEW_TAGS.filter(tag => triage?.risk.tags.includes(tag) === true),
    performance:
      triage?.performance === undefined
        ? undefined
        : { params: triage.performance.params, mode: triage.performance.mode },
    specMarkdown: work?.spec?.markdown,
    // The identity of the spec a round was judged under is its Board VERSION and its text: a replacement spec with the same words is a
    // new spec (the old version's build and proof are history), and a rewrite of the same version is one too.
    specDigest:
      work?.spec?.markdown === undefined
        ? undefined
        : `${String(work.spec.version)}:${createHash('sha256').update(work.spec.markdown).digest('hex')}`,
    specApproved: work?.spec?.approved !== undefined,
    deadlineMs: deadline === undefined || Number.isNaN(deadline) ? undefined : deadline,
    prs: livePrs(view).map(pr => ({
      url: pr.url,
      repo: pr.repo,
      state: pr.state,
      headRef: pr.headRefName,
      revision: pr.changesRevision ?? pr.checksRevision,
    })),
    holder: view.assignee ?? view.owner,
  };
};

/** The approved spec VERSION a spec digest names (`factsOf` writes the digest as `<version>:<sha-256>`): the one thing the Board checks. */
const specVersionOf = (digest: string): number => {
  const version = Number(/^([1-9][0-9]*):/u.exec(digest)?.[1]);
  if (!Number.isSafeInteger(version)) throw new Error(`the spec digest ${digest.slice(0, 20)} names no spec version`);
  return version;
};

/** The Board's round operations, or a throw saying the Board (or its Work half) is not running. */
const roundWork = (api: BoardApi | undefined): NonNullable<BoardApi['work']> =>
  present("the Board's Work operations", api?.work);

export function boardAdapter(board: () => BoardApi | undefined): RoundBoard {
  return {
    facts: async task => {
      const view = await present('the Board', board()).card(task as never);
      return view === undefined ? undefined : factsOf(view);
    },
    words: async task => {
      const api = present('the Board', board());
      const view = await api.card(task as never);
      if (view === undefined) throw new Error(`${task} is gone from the board`);
      return await ownerWordsOf(view, async id => await api.card(id));
    },
    ownerSaidNoLoop: async task => await board()?.work?.ownerSaidNoLoop(task as never),
    // The outcome is the BOARD's to apply, through its own stage rules (waits, deadline, spec version). A Board that is off, or one
    // without the round operations, THROWS: the outbox row stays owed and is tried again, never read as "refused".
    built: async (task, sha, spec) => {
      const moved = await roundWork(board()).roundPassed(task as never, { sha, specVersion: specVersionOf(spec) });
      return moved.ok ? { moved: true } : { moved: false, reason: moved.error.message };
    },
    stage: async (task, trip) => {
      const moved = await roundWork(board()).roundTripped(task as never, trip);
      return moved.ok ? { moved: true } : { moved: false, reason: moved.error.message };
    },
    hold: async task => {
      const view = await present('the Board', board()).card(task as never);
      if (view === undefined) return undefined;
      const held = view.work?.ownerHold;
      // What the owner's answer wrote lives in the reason of the newest move or drop (`more rounds: <his words>`).
      const moved = [...view.history].reverse().find(event => event.type === 'staged' || event.type === 'dropped');
      return {
        stage: view.work?.stage,
        hold: held === undefined ? undefined : { ask: held.ask, words: held.words },
        lastReason: moved !== undefined && 'reason' in moved ? (moved.reason ?? undefined) : undefined,
        lastBy: moved?.actor,
        title: view.title,
        purpose: [view.premise, view.summary].find(words => words.trim() !== ''),
        owner: view.owner === 'owner' ? undefined : (view.owner as string | undefined),
      };
    },
    say: async (kind, words) => {
      await board()?.say?.(kind, words);
    },
    note: async (task, by, text) => {
      await board()?.act(by as FerretId, task as never, { action: 'note', text: clipLines(text, 2000) });
    },
  };
}

// ── ferrets ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Ferrets' own codes of a refusal that waiting never clears. Any other code (and a code this build does not know) is NOT certain. */
const CERTAIN_REFUSALS: ReadonlySet<string> = new Set([
  'harness_not_installed',
  'harness_no_member',
  'unservable_model',
  'folder',
  'state_home',
  'state_home_unresolved',
]);

/** What the look needs to know to wait for a restart's member: the clock, and whether a run names the ferret as one of its roles. */
export interface RestartWatch {
  readonly nowMs: () => number;
  readonly isMember: (ferret: string) => Promise<boolean>;
}

export function ferretsAdapter(ferrets: FerretsApi, restart?: RestartWatch): RoundFerrets {
  // When this daemon came up: only a restart's own settle (at or after this) can be waited for, never one terminal that died on a
  // running machine (nothing of ours brings that one back). Without a `restart` there is no waiting at all: today's behaviour.
  const bootedAtMs = restart?.nowMs();
  return {
    start: async request => {
      const started = await ferrets.start(
        {
          parent: request.lead as FerretId,
          role: 'helper',
          runtime: request.runtime,
          folder: request.folder,
          prompt: request.prompt,
          by: 'loop',
          options: { mode: 'auto', title: request.title },
        },
        { kind: 'agent', ferret: request.lead as FerretId },
        { requestId: request.requestId },
      );
      if (started.ok) return ok({ ferret: started.value });
      const sentence = started.error.reason;
      if ('over' in started.error && started.error.over === true) return err({ over: true as const, sentence });
      if (CERTAIN_REFUSALS.has(started.error.code)) return err({ certain: true as const, sentence });
      // The FIRST answer of a launch that failed carries no `over`: only the next ask of the same id hears it. Ferrets says exactly what
      // `over` means (`failed`: recorded stopped, `start_failed`, no terminal held), so the loop asks, and a launch that failed is then ONE
      // answer, not a refusal that wakes the lead. A read that fails or says anything else is today's answer: the next look hears `over`.
      // A loop's start never names a machine (Ferrets' port refuses a plugin that does), so a `failed` launch is always one of THIS machine, the only
      // kind the start gate itself calls `over`: there is no linked computer where the launch may still run.
      try {
        const held = await ferrets.reservationOf(request.requestId);
        if (held?.state === 'failed') return err({ over: true as const, sentence, launch: sentence });
      } catch {
        // Not read: the refusal stands as it was.
      }
      return err(sentence);
    },
    standing: async (ferret): Promise<RoleStanding> => {
      const summary = await ferrets.get(ferret as FerretId);
      if (summary === undefined) return 'gone';
      if (summary.state !== 'stopped') return 'live';
      // Only a member whose terminal vanished can still be on its way back. A person's stop, a limit, a crash or a clean end is final.
      // standing() is also asked about ferrets that are no role of any run (a lead's own helper): those are left exactly as they are.
      if (restart === undefined || bootedAtMs === undefined || summary.cause?.kind !== 'terminal_gone') return 'ended';
      if (!(await restart.isMember(ferret))) return 'ended';
      const endedAtMs = Date.parse(summary.stateAt);
      return await standingAfterRestart({
        cause: summary.cause.kind,
        endedAtMs,
        nowMs: restart.nowMs(),
        bootedAtMs,
        // Ferretry's resume writes its report at its END, so a final no for this ferret counts only then, and only a report made after
        // this ferret's end (never an older pass's). A ferret left to the Warden is on its way back: that is no "no".
        resumeSaidNo: async () => {
          const report = await ferrets.lastAutoResume?.().catch(() => undefined);
          return (
            report !== undefined &&
            report !== null &&
            Date.parse(report.at) >= endedAtMs &&
            report.skipped.some(each => each.sessionId === ferret && each.reason !== RESUME_LEFT_TO_WARDEN)
          );
        },
        stop: async () =>
          await ferrets.stop(ferret as FerretId, 'polite', 'it did not come back after its terminal ended'),
      });
    },
    stop: async (ferret, reason) => {
      await ferrets.stop(ferret as FerretId, 'polite', reason);
    },
    leadStanding: lead => leadStandingOf(ferrets, lead),
  };
}

/** Who lives, who was started below whom and by whom, for the end of a loop (`run-family.ts`). */
export function familyAdapter(
  ferrets: Pick<FerretsApi, 'list' | 'mayTouch' | 'causes' | 'handle' | 'stop'>,
): RoundFamily {
  return {
    living: async () =>
      (await ferrets.list({ live: true })).map(each => ({
        id: each.id,
        name: each.name,
        folder: each.folder,
        person: each.birth === 'person',
      })),
    below: (root, ferret) => ferrets.mayTouch(root as FerretId, ferret as FerretId),
    lastStart: async ferret => {
      const read = await ferrets.causes?.(ferret as FerretId);
      if (read?.kind !== 'read') return { kind: 'unknown', why: read?.kind ?? 'unavailable' };
      const starts = read.causes.filter(each => each.act !== 'stop');
      const asked = starts.findLast(
        ({ act, actor }) => act === 'start' || !['daemon', 'warden', 'reboot'].includes(actor.kind),
      );
      const last = asked ?? starts[0];
      if (last === undefined) return { kind: 'unknown', why: 'no start among its latest causes' };
      const { act, actor } = last;
      const machine = act === 'start' ? 'machine' : actor.kind === 'plugin' ? 'plugin' : 'recovered';
      return {
        kind: 'known',
        at: Date.parse(last.at),
        by: actor.kind === 'owner' ? 'owner' : actor.kind === 'ferret' ? { ferret: actor.id } : machine,
      };
    },
    stop: async (ferret, reason, still) => {
      const id = ferret as FerretId;
      const launch = await ferrets.handle(id);
      try {
        // One that waits to start has no launch to name: it is asked once more here, then its wait is cancelled.
        if (launch === undefined && !(await still())) return false;
        await ferrets.stop(id, 'polite', reason, launch === undefined ? undefined : { launch, confirm: still });
        return true;
      } catch (error) {
        // Somebody started it again between the look and the stop: the next look reads who.
        if (error instanceof ApiError && (error.code === STOP_DECLINED || error.code === STOP_LAUNCH_MOVED))
          return false;
        throw error;
      }
    },
  };
}

// ── CI ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const ciAdapter = (pulls: () => PullsApi | undefined): RoundCi => ({
  checksOn: async (project, repo, sha) => await present('Pulls', pulls()).checksOn(project, repo, sha),
  required: async (project, repo, branch) => await present('Pulls', pulls()).requiredChecks(project, repo, branch),
});

// ── who makes a runtime ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The maker of a runtime, from the Runtimes plugin's published catalogue: its model provider's catalogue id, else its harness. */
export const makersAdapter = (runtimes: () => RuntimesApi | undefined): RoundMakers => ({
  makerOf: async runtime => {
    const view = (await present('Runtimes', runtimes()).catalog()).find(each => each.id === runtime);
    return view === undefined ? undefined : (view.models?.catalog.id ?? view.harness);
  },
});

/** Every runtime on this machine and whether it can launch now; it throws while Runtimes is off or cannot say. */
export const runtimesHere = async (runtimes: () => RuntimesApi | undefined): Promise<readonly RuntimeHere[]> =>
  (await present('Runtimes', runtimes()).list()).map(each => ({ name: each.id, usable: each.launch.available }));

// ── waking a ferret ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const wakeAdapter = (
  conversation: () => ConversationApi | undefined,
  warn: (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>) => void,
): RoundWake => ({
  send: async (ferret, sendId, message) => {
    const sent = await conversation()?.send(
      ferret as FerretId,
      { kind: 'loops' },
      { message, sendId, label: 'action' },
    );
    if (sent === undefined) return false;
    if (!sent.ok) warn('a round message was refused', { ferret, code: sent.error.code });
    return sent.ok;
  },
});

// ── limits ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LimitSources {
  readonly reconciler: Pick<Reconciler, 'startGate'>;
  readonly machine: () => MachineLoopCeiling | undefined;
  readonly project: (project: string) => ProjectLoopSettings | undefined;
}

export const limitsAdapter = (sources: LimitSources): RoundLimits => ({
  gate: async project => await sources.reconciler.startGate(project),
  ceiling: project => ({
    machine: (sources.machine() ?? DEFAULT_MACHINE_LOOP_CEILING).concurrentRuns,
    project: (sources.project(project) ?? DEFAULT_PROJECT_LOOP_SETTINGS).concurrentRuns,
  }),
  // A project file that does not NAME `run.minutes` bounds no role (its own clock, 90 or 45 minutes, is the only one).
  roleMs: project => {
    const named = sources.project(project)?.run.minutes;
    return named === undefined ? Number.POSITIVE_INFINITY : named * 60_000;
  },
});

// ── git head and commands ───────────────────────────────────────────────────────────────────────────────────────────────

/** What is kept of a command's output: the LAST bytes (a log's news is at its end). */
const KEEP_TAIL_BYTES = 64 * 1024;
/** How long after a command is gone its pipes may stay open (a grandchild holding one) before they are given up. */
const PIPE_GRACE_MS = 1000;

const tailOf = (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader();
  let kept = new Uint8Array(0);
  const done = (async () => {
    try {
      for (;;) {
        const { done: finished, value } = await reader.read();
        if (finished) return;
        const joined = new Uint8Array(kept.length + value.length);
        joined.set(kept);
        joined.set(value, kept.length);
        kept = joined.length > KEEP_TAIL_BYTES ? joined.subarray(joined.length - KEEP_TAIL_BYTES) : joined;
      }
    } catch {
      // a stream that errors ends the reading: what was read is what there is
    }
  })();
  return {
    done,
    cancel: () => void reader.cancel().catch(() => undefined),
    text: (): string => new TextDecoder().decode(kept),
  };
};

export interface HostDeps {
  readonly spawn: SpawnPort;
  readonly clock: Clock;
  /** The lead's own work folder, as a fenced root handle. */
  readonly work: (ferret: FerretId) => RootHandle;
  /** Terminals' Placement: the argv to exec so a command runs inside the ferret's limits. Absent: a command is not run. */
  readonly placement: () => PlacementApi | undefined;
}

/** `folder` as a path under the lead's work root, or `undefined` when it is not the root or inside it. */
const underRoot = (root: RootHandle, folder: string): Result<string, string> => {
  const base = root.resolve('');
  if (!base.ok) return err('the lead has no work folder');
  if (folder === base.value) return root.resolve('');
  const prefix = `${base.value}/`;
  return folder.startsWith(prefix) ? root.resolve(folder.slice(prefix.length)) : err('outside the lead’s work folder');
};

export function gitAdapter(host: Pick<HostDeps, 'spawn' | 'work'>): RoundGit {
  return {
    head: async (lead, folder) => {
      const cwd = underRoot(host.work(lead as FerretId), folder);
      if (!cwd.ok) return cwd;
      // A read of the head only: the sealed environment, no hook, no spec text. The daemon's own reach is enough for it.
      const run = await host.spawn.run('git', ['rev-parse', '--verify', 'HEAD'], {
        cwd: cwd.value as never,
        sealed: true,
      });
      const sha = run.stdout.trim();
      return run.exitCode === 0 && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(sha)
        ? ok(sha)
        : err(`git could not read the head (${run.stderr.trim().slice(0, 200)})`);
    },
    // Reads only, in the sealed environment, from what this folder already knows (no fetch, no network): a remote branch that holds the
    // commit means it is pushed; the main branch (the remote's or the local one, whichever exist) holding it means it is in main. A
    // read that fails leaves its fact out: the lead is told only what git said.
    placed: async (lead, folder, sha) => {
      const cwd = underRoot(host.work(lead as FerretId), folder);
      if (!cwd.ok || !/^[0-9a-f]{40,64}$/u.test(sha)) return {};
      const git = async (args: readonly string[]) =>
        await host.spawn.run('git', args, { cwd: cwd.value as never, sealed: true }).catch(() => undefined);
      const remotes = await git([
        'for-each-ref',
        '--contains',
        sha,
        '--count=1',
        '--format=%(refname)',
        'refs/remotes',
      ]);
      const pushed = remotes?.exitCode === 0 ? remotes.stdout.trim() !== '' : undefined;
      const mains: boolean[] = [];
      for (const name of [
        'refs/remotes/origin/main',
        'refs/remotes/origin/master',
        'refs/heads/main',
        'refs/heads/master',
      ]) {
        const there = await git(['rev-parse', '--verify', '--quiet', `${name}^{commit}`]);
        if (there?.exitCode !== 0) continue;
        const holds = await git(['merge-base', '--is-ancestor', sha, name]);
        // 0: an ancestor (main holds it); 1: not one; anything else: git could not say.
        if (holds?.exitCode === 0) mains.push(true);
        else if (holds?.exitCode === 1) mains.push(false);
      }
      const mainHas = mains.length === 0 ? undefined : mains.includes(true);
      return { ...(pushed === undefined ? {} : { pushed }), ...(mainHas === undefined ? {} : { mainHas }) };
    },
  };
}

export function commandsAdapter(host: HostDeps): RoundCommands {
  const reaches = (lead: string, folder: string): boolean => underRoot(host.work(lead as FerretId), folder).ok;

  /** Runs one command as the lead in `cwd` (a resolved path under the lead's work root). */
  const runIn = async (lead: string, cwd: string, command: string, timeoutMs: number): Promise<CommandResult> => {
    const failed = (why: string): CommandResult => ({ exitCode: null, timedOut: false, tail: why });
    try {
      const argv = ['sh', '-c', command];
      // No Placement means no limits to run in: the command is NOT run (never in the daemon's own slice).
      const placement = host.placement();
      if (placement === undefined)
        return failed('the command was not run: the lead’s limits are not available (Terminals is off)');
      const placed = await placement.place(lead as FerretId, argv);
      if (!placed.ok || placed.value.length === 0)
        return failed(placed.ok ? 'the command could not be placed' : placed.error);
      const [program, ...args] = placed.value as readonly [string, ...string[]];
      // Sealed, as the lead, in its limits slice and its own process group: a kill reaches what the command started.
      const handle: ChildHandle = host.spawn.start(program, args, {
        cwd: cwd as never,
        sealed: true,
        forFerret: lead as FerretId,
        ownGroup: true,
      });
      const out = tailOf(handle.stdout);
      const err2 = tailOf(handle.stderr);
      let timedOut = false;
      const cancels: (() => void)[] = [];
      const kill = (signal: string): void => {
        try {
          handle.kill(signal);
        } catch {
          // already gone
        }
      };
      cancels.push(
        host.clock.after(milliseconds(timeoutMs), () => {
          timedOut = true;
          kill('SIGTERM');
          cancels.push(host.clock.after(milliseconds(PIPE_GRACE_MS), () => kill('SIGKILL')));
        }),
      );
      try {
        const exitCode = await handle.exited;
        const gave = Promise.withResolvers<'late'>();
        cancels.push(host.clock.after(milliseconds(PIPE_GRACE_MS), () => gave.resolve('late')));
        const drained = await Promise.race([
          Promise.all([out.done, err2.done]).then(() => 'drained' as const),
          gave.promise,
        ]);
        if (drained === 'late') {
          kill('SIGKILL');
          out.cancel();
          err2.cancel();
        }
        const text = `${out.text()}${err2.text() === '' ? '' : `\n${err2.text()}`}`.trim();
        return { exitCode, timedOut, tail: text };
      } finally {
        for (const cancel of cancels) cancel();
      }
    } catch (error) {
      return failed(`the command could not run: ${String(error).slice(0, 200)}`);
    }
  };

  return {
    reaches,
    open: async (lead, folder, sha) => {
      try {
        const root = host.work(lead as FerretId);
        const repo = underRoot(root, folder);
        if (!repo.ok) return repo;
        // A fresh directory under the lead's own work root, named by the commit it holds.
        const dir = root.resolve(`.fy-round-check-${sha.slice(0, 12)}-${crypto.randomUUID().slice(0, 8)}`);
        if (!dir.ok) return err(dir.error);
        const added = await host.spawn.run('git', ['worktree', 'add', '--detach', dir.value, sha], {
          cwd: repo.value as never,
          sealed: true,
        });
        if (added.exitCode !== 0)
          return err(`git could not check out ${sha.slice(0, 10)} (${added.stderr.trim().slice(0, 200)})`);
        const snapshot: CommandSnapshot = {
          run: async ({ command, timeoutMs }) => await runIn(lead, dir.value, command, timeoutMs),
          close: async () => {
            try {
              await host.spawn.run('git', ['worktree', 'remove', '--force', dir.value], {
                cwd: repo.value as never,
                sealed: true,
              });
            } catch {
              // the checkout is left for `git worktree prune`
            }
          },
        };
        return ok(snapshot);
      } catch (error) {
        return err(`the commit could not be checked out: ${String(error).slice(0, 200)}`);
      }
    },
  };
}

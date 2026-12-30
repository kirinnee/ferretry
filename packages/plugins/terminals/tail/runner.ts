/**
 * THE TMUX RUNNER OF A LINKED MACHINE (FT-24 part b): the daemon's own runner on a private socket of the host's state
 * folder. It does three things for one ferret by name (start, stop, is it alive) and takes no pane, path or command from
 * anybody but the kernel. There are no holds and no ferret limits there: what may run was settled by consent.
 */
import type { FerretId, RunnerHandle, RunSpec } from '@ferretry/core-ferrets/contract';
import type {
  ActPermit,
  ActRunner,
  LinkedPane,
  LinkedPanes,
  LinkedPanesFactory,
  LinkedStarted,
  SpawnPort,
} from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { KernelTmuxProcess, TMUX_PROGRAM } from '../daemon/adapters/tmux/kernel-tmux-process.ts';
import { paneProcessHost } from '../daemon/adapters/tmux/pane-process-host.ts';
import { TmuxRunner } from '../daemon/adapters/tmux/tmux-runner.ts';
import { promptLeft } from '../daemon/lib/tmux/prompt-left.ts';

/** A pane no server of ours ever has: a stop through it goes by the ferret's own session name. */
const NO_PANE = '%999999999' as RunnerHandle;

/** Every write of a prompt goes through an act. A linked machine holds nothing, so each one is let through. */
const unheld: ActRunner = async (_target, _op, fn) => ({
  ok: true,
  value: await fn(undefined as unknown as ActPermit),
});

/**
 * What every program here is run with: the port's own environment (the runner's handle of names is not one to open), and,
 * for tmux, no user `tmux.conf` — what that file runs is nobody's consent.
 */
const asPanes = (spawn: SpawnPort): SpawnPort => {
  const words = (program: string, args: readonly string[]) =>
    program === TMUX_PROGRAM ? ['-f', '/dev/null', ...args] : args;
  const own = <Options extends { readonly env?: unknown }>(options: Options | undefined): Options | undefined => {
    if (options === undefined) return undefined;
    const { env: _env, ...rest } = options;
    return rest as Options;
  };
  return {
    run: async (program, args, options) => await spawn.run(program, words(program, args), own(options)),
    runBytes: async (program, args, options) => await spawn.runBytes(program, words(program, args), own(options)),
    start: (program, args, options) => spawn.start(program, words(program, args), own(options)),
  };
};

export const linkedPanes: LinkedPanesFactory = ports => {
  const spawn = asPanes(ports.spawn);
  const runner = new TmuxRunner({
    tmux: new KernelTmuxProcess(spawn, ports.socketPath),
    spawn,
    socketPath: ports.socketPath,
    instantOf: seconds => instantFromEpochMs(seconds * 1_000),
    now: () => instantFromEpochMs(ports.now()),
    processes: paneProcessHost(spawn),
    sleep: ports.sleep,
    delivery: { act: unheld, sleep: ports.sleep, nowMs: ports.now },
  });

  const paneOf = async (ferret: string) => await runner.paneOf(ferret as FerretId);

  const stop: LinkedPanes['stop'] = async (ferret, how) => {
    const pane = await paneOf(ferret);
    const handle = pane === undefined || pane === 'gone' ? NO_PANE : pane;
    try {
      await runner.stop(handle, how, ferret as FerretId);
    } catch {
      return false;
    }
    return (await paneOf(ferret)) === 'gone';
  };

  /** Nothing of this ferret stays, or the caller is told that nobody can say. */
  const failed = async (ferret: string, why: string): Promise<LinkedStarted> => {
    if (await stop(ferret, 'now')) return { failed: why };
    throw new Error(`whether ferret ${ferret} runs cannot be told`);
  };

  const typed = async (handle: RunnerHandle, pane: LinkedPane, text: string): Promise<LinkedStarted> => {
    try {
      await runner.deliver(handle, { text }, pane.ferret as FerretId);
      return {};
    } catch (error) {
      return (await paneOf(pane.ferret)) === 'gone'
        ? await failed(pane.ferret, 'the harness ended as soon as it started')
        : { prompt: promptLeft(error) };
    }
  };

  const start = async (pane: LinkedPane): Promise<LinkedStarted> => {
    try {
      await spawn.run(TMUX_PROGRAM, ['-V']);
    } catch {
      return { failed: 'tmux is not installed on that machine' };
    }
    // Something of this ferret is already there, or nobody can say: neither is started over, and neither is ended.
    if ((await paneOf(pane.ferret)) !== 'gone') throw new Error(`ferret ${pane.ferret} may already be running`);
    const spec = {
      ferret: pane.ferret as FerretId,
      command: pane.command,
      cwd: pane.cwd,
      // Only the names: every program here is run with the spawn port's own environment (`asPanes`).
      env: { names: ports.environmentNames },
      execChain: pane.execChain,
      harness: pane.harness,
    } as unknown as RunSpec;
    const started = await runner.start(spec);
    if (!started.ok) return await failed(pane.ferret, 'tmux could not start the ferret on that machine');
    return pane.prompt === undefined ? {} : await typed(started.value.handle, pane, pane.prompt);
  };

  return {
    start,
    stop,
    alive: async ferret => {
      const found = await paneOf(ferret);
      return found === undefined ? undefined : found !== 'gone';
    },
  };
};

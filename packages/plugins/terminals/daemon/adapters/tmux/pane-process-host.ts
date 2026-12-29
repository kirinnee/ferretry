import { join } from 'node:path';
import type { SpawnPort } from '@ferretry/kernel/contract';
import {
  ferretSliceName,
  isAgentScope,
  safeUnitPart,
  sessionOfScope,
  unifiedCgroupPath,
} from '../../lib/cgroups/scope.ts';
import { hostPid, hostPlatform, open, processMayExist, readFile, signalProcess } from '../host/fs.ts';
import { procStatStartTicks } from '../../lib/protocol/process-incarnation.ts';
import { processIncarnationFor } from '../session/processes/process-incarnation.ts';
import { parseProcStat, processTreeFor } from '../session/processes/process-tree.ts';
import type { PaneProcessHost } from './tmux-runner.ts';
import type { ProcessSnapshot } from './session-tree-end.ts';

/** More parents than any real process chain has: a cycle or a hostile procfs cannot make the walk run for ever. */
const MAX_ANCESTORS = 64;

/** The nonce varies per launch; the ferret part must be the one the launch builder would emit. */
export function scopeBelongsTo(unit: string, ferret: string): boolean {
  return isAgentScope(unit) && sessionOfScope(unit) === safeUnitPart(ferret);
}

/** A scope's own manager metadata must agree on both its name and its per-ferret parent slice. */
export function ownedScopePath(unit: string, metadata: string, ferret: string): string | undefined {
  const properties = new Map(
    metadata.split('\n').map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
  const slice = properties.get('Slice') ?? '';
  const path = properties.get('ControlGroup') ?? '';
  if (properties.get('Id') !== unit || slice !== ferretSliceName(ferret) || !scopeBelongsTo(unit, ferret))
    return undefined;
  if (unifiedCgroupPath(`0::${path}`) !== path || path.split('/').at(-1) !== unit || path.split('/').at(-2) !== slice)
    return undefined;
  return path;
}

/**
 * This daemon and every parent of it, from `/proc/<pid>/stat`'s parent field where there is a procfs (Linux), else the
 * daemon and the one parent Node reports (`process.ppid`). A daemon started from inside a ferret's pane is a descendant of
 * that pane, and is exactly what a signal to a descendant must never reach. Init (1) is never a candidate either way.
 */
export async function protectedPidsOf(
  self: number = hostPid,
  procRoot: string | null = hostPlatform === 'linux' ? '/proc' : null,
  fallbackParent: number = process.ppid,
): Promise<readonly number[]> {
  const chain = [self];
  if (procRoot === null) return fallbackParent > 0 ? [self, fallbackParent] : chain;
  for (let pid = self; chain.length < MAX_ANCESTORS; ) {
    const stat = await readFile(join(procRoot, String(pid), 'stat'), 'utf8').catch(() => undefined);
    const parent = stat === undefined ? undefined : parseProcStat(stat)?.ppid;
    if (parent === undefined || parent <= 0 || chain.includes(parent)) break;
    chain.push(parent);
    pid = parent;
  }
  // A procfs that could not be read must not leave the direct parent unprotected.
  if (chain.length === 1 && fallbackParent > 0) chain.push(fallbackParent);
  return chain;
}

/** The one failure that proves a process gone; every other one is thrown on. */
function ifGone(error: unknown): undefined {
  if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  return undefined;
}

/**
 * Pin the proc directory before reading anything: both stat and membership then refer to the SAME incarnation, even if
 * its numeric PID is recycled between reads. An exited proc directory fails to read; it never resolves to the new PID.
 *
 * `undefined` means GONE (no such process, a zombie) and nothing else. A read that failed for any other reason (no free file handle, no
 * permission, a file that makes no sense) throws: whoever asks "does it still run?" must not hear "no". A group this daemon
 * cannot place (cgroup v1) is the empty string, which is no ferret's.
 */
async function processSnapshotOf(pid: number, procRoot = '/proc'): Promise<ProcessSnapshot | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 1) return undefined;
  const directory = await open(join(procRoot, String(pid)), 'r').catch(ifGone);
  if (directory === undefined) return undefined;
  try {
    const pinned = `/proc/self/fd/${directory.fd}`;
    const stat = await readFile(join(pinned, 'stat'), 'utf8');
    const parsed = parseProcStat(stat);
    const start = procStatStartTicks(stat);
    if (start === undefined || parsed === undefined) throw new Error(`could not read process ${String(pid)}`);
    if (['Z', 'X'].includes(parsed.state)) return undefined;
    const scope = unifiedCgroupPath(await readFile(join(pinned, 'cgroup'), 'utf8')) ?? '';
    // A process that left during the read is not an enumerated member either.
    if (procStatStartTicks(await readFile(join(pinned, 'stat'), 'utf8')) !== start) return undefined;
    return { pid, start, ppid: parsed.ppid, scope };
  } catch (error) {
    return ifGone(error);
  } finally {
    await directory.close();
  }
}

/** How much of a command is read. A command line can be megabytes long; what tells whose a program is stands among its first words. */
const COMMAND_BYTES = 64 * 1024;

/** The first {@link COMMAND_BYTES} of a process's command, its words apart by a space. */
async function commandHeadOf(pid: number, procRoot: string): Promise<string> {
  const file = await open(join(procRoot, String(pid), 'cmdline'), 'r');
  try {
    const bytes = Buffer.alloc(COMMAND_BYTES);
    let filled = 0;
    while (filled < bytes.length) {
      const { bytesRead } = await file.read(bytes, filled, bytes.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return bytes.toString('utf8', 0, filled).replaceAll('\0', ' ');
  } finally {
    await file.close();
  }
}

/** Enumerate identities, not bare PIDs, from an already resolved OWN scope. Every membership must match exactly. */
export async function scopeMembersOf(
  scope: string,
  procRoot = '/proc',
  cgroupRoot = '/sys/fs/cgroup',
): Promise<readonly ProcessSnapshot[]> {
  if (unifiedCgroupPath(`0::${scope}`) !== scope || !isAgentScope(scope.split('/').at(-1) ?? '')) return [];
  const procs = await readFile(join(cgroupRoot, scope, 'cgroup.procs'), 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  });
  const members: ProcessSnapshot[] = [];
  for (const word of procs.split('\n')) {
    const member = await processSnapshotOf(Number(word.trim()), procRoot);
    if (member !== undefined && member.scope === scope) members.push(member);
  }
  return members;
}

/** The machine reads and the one signal behind `TmuxRunner.identify` and `signalDescendant`. */
export function paneProcessHost(
  spawn: SpawnPort,
  platform: string = hostPlatform,
  procRoot = '/proc',
): PaneProcessHost {
  const incarnation = processIncarnationFor(platform, spawn);
  const tree = processTreeFor(spawn, platform);
  const scopePath = async (unit: string, ferret: string | undefined) => {
    if (ferret === undefined || !scopeBelongsTo(unit, ferret)) return undefined;
    const read = await spawn.run('systemctl', [
      '--user',
      'show',
      unit,
      '--property=Id',
      '--property=Slice',
      '--property=ControlGroup',
    ]);
    if (read.exitCode !== 0) {
      if (/could not be found|not loaded/iu.test(read.stderr)) return undefined;
      throw new Error(`could not read the recorded scope ${unit}, so its processes were not proved stopped`);
    }
    return ownedScopePath(unit, read.stdout, ferret);
  };
  return {
    startOf: async pid => {
      const start = await incarnation.startOf(pid);
      // Without a procfs the start comes from `ps`, which can fail while the process runs: that is no proof that it is gone.
      if (start === undefined && platform !== 'linux' && (await processMayExist(pid)))
        throw new Error(`could not read process ${String(pid)}`);
      return start;
    },
    tree: async root => await tree.tree(root),
    signal: signalProcess,
    protectedPids: async () => await protectedPidsOf(),
    ...(platform === 'linux'
      ? {
          processOf: async (pid: number) => await processSnapshotOf(pid, procRoot),
          commandOf: async (pid: number) => await commandHeadOf(pid, procRoot).catch(ifGone),
          ownedProcess: async (pid: number, ferret: string) => {
            const row = await processSnapshotOf(pid, procRoot);
            if (row === undefined) return undefined;
            const unit = row.scope.split('/').at(-1) ?? '';
            if (!scopeBelongsTo(unit, ferret) || row.scope.split('/').at(-2) !== ferretSliceName(ferret))
              return undefined;
            return (await scopePath(unit, ferret)) === row.scope ? row : undefined;
          },
          scopeMembers: async (unit: string, ferret?: string) => {
            const path = await scopePath(unit, ferret);
            return path === undefined ? [] : await scopeMembersOf(path);
          },
        }
      : {}),
  };
}

import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock, FencedPath, PublicWebPort, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import type { WatchSpec } from '../../contract/index.ts';
import { type ApprovedWatch, approvedWatch, bindingDigest } from '../../daemon/lib/watch/approval.ts';
import { type GithubReader, ProbeRunner } from '../../daemon/lib/watch/probes.ts';
import { spec as makeSpec, virtualClock } from './watch-rig.ts';

export const LEAD = 'fy-lead' as FerretId;

/** The lead's work folder as a root handle over a real folder (or a refusing one). */
export const folderRoot = (
  folder: string,
  files: {
    stat: (path: string) => Promise<{ kind: 'file' | 'directory'; size: number } | undefined>;
    read: (path: string) => Promise<string>;
    /** The name the disk gives a path (default: the same one, no link anywhere). */
    real?: (path: string) => Promise<string>;
  } = {
    stat: async () => undefined,
    read: async () => '',
  },
): RootHandle =>
  ({
    resolve: (relative: string) =>
      relative.includes('..') || relative.startsWith('/')
        ? err('outside')
        : ok(`${folder}${relative === '' ? '' : `/${relative}`}` as FencedPath),
    stat: files.stat,
    realPath: files.real ?? (async (path: string) => path),
    readText: files.read,
  }) as unknown as RootHandle;

export const approve = (watch: WatchSpec): ApprovedWatch => {
  const approved = approvedWatch({
    task: 'F1',
    state: 'active',
    spec: watch,
    lead: LEAD,
    folder: '/w',
    startedAt: 1,
    generation: 1,
    approvedDigest: bindingDigest({ spec: watch, lead: LEAD, folder: '/w', startedAt: 1, generation: 1 }),
  });
  if (approved === undefined) throw new Error('the test spec must be approvable');
  return approved;
};

export const probeRunner = (input: {
  spawn: SpawnPort;
  folder: string;
  root?: RootHandle;
  place?: (
    ferret: FerretId,
    command: readonly string[],
  ) => Promise<ReturnType<typeof ok<readonly string[]>> | ReturnType<typeof err<string>>>;
  github?: GithubReader;
  /** The clock the runner's deadline reads (default: one whose timers never fire). */
  clock?: Pick<Clock, 'after'>;
  /** The last question before a launch (default: yes). */
  confirm?: (approved: ApprovedWatch, folder: string) => Promise<'free' | 'look' | false>;
  /** The kernel's guarded reads of public pages (default: nothing may ask them). */
  web?: PublicWebPort['get'];
}) =>
  new ProbeRunner({
    spawn: input.spawn,
    commandName: ferret => `its/${ferret}`,
    clock: { ...virtualClock().clock, ...input.clock } as Clock,
    place: input.place ?? (async (_ferret, command) => ok(command)),
    work: () => input.root ?? folderRoot(input.folder),
    confirm: input.confirm ?? (async () => 'free' as const),
    web: {
      get:
        input.web ??
        (async () => {
          throw new Error('no page was to be read');
        }),
    },
    github: input.github,
  });

export const commandSpec = (target: string, timeoutSec = 5): WatchSpec =>
  makeSpec({ probe: { kind: 'command', target, timeoutSec }, rules: [{ kind: 'contains', text: 'ERROR' }] });

/** A clock whose `after` is the real one: for a probe over a real child, where the deadline must really fire. */
export const realTimers: Pick<Clock, 'after'> = {
  after: (delay, fn) => {
    const timer = setTimeout(fn, Number(delay));
    return () => clearTimeout(timer);
  },
};

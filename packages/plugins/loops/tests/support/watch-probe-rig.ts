import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { FencedPath, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import type { WatchSpec } from '../../contract/index.ts';
import { type ApprovedWatch, approvedWatch, specDigest } from '../../daemon/lib/watch/approval.ts';
import { type GithubReader, ProbeRunner } from '../../daemon/lib/watch/probes.ts';
import { spec as makeSpec, virtualClock } from './watch-rig.ts';

export const LEAD = 'fy-lead' as FerretId;

/** The lead's work folder as a root handle over a real folder (or a refusing one). */
export const folderRoot = (
  folder: string,
  files: {
    stat: (path: string) => Promise<{ kind: 'file' | 'directory'; size: number } | undefined>;
    read: (path: string) => Promise<string>;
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
    readText: files.read,
  }) as unknown as RootHandle;

export const approve = (watch: WatchSpec): ApprovedWatch => {
  const approved = approvedWatch({
    task: 'F1',
    state: 'active',
    spec: watch,
    lead: LEAD,
    approvedDigest: specDigest(watch),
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
}) =>
  new ProbeRunner({
    spawn: input.spawn,
    clock: virtualClock().clock,
    place: input.place ?? (async (_ferret, command) => ok(command)),
    work: () => input.root ?? folderRoot(input.folder),
    github: input.github,
  });

export const commandSpec = (target: string, timeoutSec = 5): WatchSpec =>
  makeSpec({ probe: { kind: 'command', target, timeoutSec }, rules: [{ kind: 'contains', text: 'ERROR' }] });

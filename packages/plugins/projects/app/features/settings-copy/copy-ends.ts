import { type DaemonReach, useEveryDaemon } from '@ferretry/app';
import { useMemo } from 'react';
import type { ProjectsClient } from '../../lib/client.ts';
import type { MachineChip, ProjectGroup } from '../../lib/machine-groups.ts';
import { copyTargets } from '../../lib/settings-copy.ts';

/** One machine's end of a copy: what its chip says and the client that reaches it. `press` asks for the unlock first. */
export interface CopyEnd {
  readonly chip: MachineChip;
  readonly client: ProjectsClient;
  readonly press: <T>(act: () => Promise<T>) => Promise<T | undefined>;
}

const direct = async <T>(act: () => Promise<T>): Promise<T | undefined> => await act();

/**
 * The two ends of a copy from `sourceDaemon`: the source with its client, and every other machine of the row that the shell
 * holds a client for. A machine with no client (the shell has no row for it) is not offered: there is no way to reach it.
 * `hereClient` is the page's own client, used for the machine the page is on.
 */
export const copyEndsOf = (
  group: ProjectGroup | undefined,
  sourceDaemon: string,
  hereDaemon: string,
  hereClient: ProjectsClient | undefined,
  reaches: readonly DaemonReach[],
): { readonly source: CopyEnd | undefined; readonly targets: readonly CopyEnd[] } => {
  const endOf = (chip: MachineChip): CopyEnd | undefined => {
    const reach = reaches.find(row => row.daemon === chip.daemon);
    if (reach !== undefined) return { chip, client: reach.client as ProjectsClient, press: reach.press };
    return chip.daemon === hereDaemon && hereClient !== undefined
      ? { chip, client: hereClient, press: direct }
      : undefined;
  };
  const sourceChip = group?.chips.find(chip => chip.daemon === sourceDaemon);
  const source = sourceChip === undefined ? undefined : endOf(sourceChip);
  const targets = copyTargets(group, sourceDaemon).flatMap(chip => {
    const end = endOf(chip);
    return end === undefined ? [] : [end];
  });
  return { source, targets };
};

/** The ends of a copy from the page's own machine, read from the shell's rows. */
export const useCopyEnds = (
  group: ProjectGroup | undefined,
  hereDaemon: string,
  hereClient: ProjectsClient | undefined,
) => {
  const reaches = useEveryDaemon();
  return useMemo(
    () => copyEndsOf(group, hereDaemon, hereDaemon, hereClient, reaches),
    [group, hereDaemon, hereClient, reaches],
  );
};

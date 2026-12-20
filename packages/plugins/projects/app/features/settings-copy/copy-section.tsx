/**
 * THE "COPY SETTINGS" SECTION of a project's Settings screen: send this project's settings to the same project on another
 * machine, where its owner reads the changes and confirms. The machines are the ones the project's row already shows.
 */
import { Button } from '@ferretry/app/ui';
import { useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { useMachineGroups } from '../../hooks/use-machine-groups.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import type { ProjectGroup } from '../../lib/machine-groups.ts';
import { ACCOUNT_NOT_COPIED } from '../../lib/settings-copy.ts';
import { projectsStoreFor } from '../../views/context.ts';
import { CopySettingsDialog } from './copy-dialog.tsx';
import { useCopyEnds } from './copy-ends.ts';

export const NO_OTHER_MACHINE =
  'This project is on no other machine you have paired. Add the same repository there first, then copy.';

export const COPY_SECTION_SUMMARY = 'Send to another machine';

export function CopySettingsSection({
  client,
  daemon,
  project,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
}) {
  const [open, setOpen] = useState(false);
  const groups = useMachineGroups(daemon, projectsStoreFor(client));
  const group = groups.find(row => row.chips.some(chip => chip.daemon === daemon && chip.project.id === project.id));
  const { source, targets } = useCopyEnds(group, daemon, client);
  if (source === undefined || targets.length === 0)
    return (
      <p className="m-0 text-ui text-muted" data-copy-settings-none="">
        {NO_OTHER_MACHINE}
      </p>
    );
  return (
    <div className="grid min-w-0 gap-sm" data-copy-settings-section="">
      <p className="m-0 text-ui text-muted">
        Send this project’s settings to {targets.map(end => end.chip.machine).join(', ')}. They wait there for you to
        confirm. {ACCOUNT_NOT_COPIED}
      </p>
      <Button
        variant="outline"
        className="min-h-control justify-self-start"
        onClick={() => setOpen(true)}
        data-copy-settings-open=""
      >
        Copy settings to…
      </Button>
      <CopySettingsDialog open={open} onClose={() => setOpen(false)} source={source} targets={targets} />
    </div>
  );
}

/** The dialog for a row the list drew: opened from the row's own "Copy settings to…" button. */
export function CopySettingsHost({
  group,
  daemon,
  client,
  onClose,
}: {
  readonly group: ProjectGroup;
  readonly daemon: string;
  readonly client: ProjectsClient;
  readonly onClose: () => void;
}) {
  const { source, targets } = useCopyEnds(group, daemon, client);
  if (source === undefined || targets.length === 0) return null;
  return <CopySettingsDialog open onClose={onClose} source={source} targets={targets} />;
}

/** Whether a row offers "Copy settings to…": this machine holds the project and another machine does too. */
export const offersCopy = (group: ProjectGroup | undefined, daemon: string | undefined): boolean =>
  group !== undefined &&
  daemon !== undefined &&
  group.chips.some(chip => chip.daemon === daemon) &&
  group.chips.length > 1;

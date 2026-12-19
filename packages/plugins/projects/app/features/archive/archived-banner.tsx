/** The line on an archived project's page, answer first, with the one way back. */
import { Button } from '@ferretry/app/ui';
import { Archive, ArchiveRestore, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { unarchiveProject } from './archive-api.ts';
import { ARCHIVED_BANNER_LINE } from './archive-model.ts';

export interface ArchivedBannerProps {
  readonly client: ProjectsClient;
  readonly project: ProjectInfo;
  /** The daemon took the project out of the archive: the page reads the registry again. */
  readonly onUnarchived: () => void;
}

export function ArchivedBanner({ client, project, onUnarchived }: ArchivedBannerProps) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const back = (): void => {
    setBusy(true);
    setRefusal(null);
    unarchiveProject(client, project.id).then(
      () => {
        setBusy(false);
        onUnarchived();
      },
      (cause: unknown) => {
        setBusy(false);
        setRefusal(reasonOf(cause));
      },
    );
  };
  return (
    <section className="kt-panel grid gap-sm p-panel" role="status" data-project-archived="">
      <h2 className="m-0 flex items-center gap-xs text-title font-semibold text-muted">
        <Archive size={16} aria-hidden="true" />
        Archived
      </h2>
      <p className="m-0 text-ui text-muted">{ARCHIVED_BANNER_LINE}</p>
      {refusal === null ? null : (
        <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-project-archived-refusal="">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          {refusal}
        </p>
      )}
      <Button
        variant="primary"
        className="min-h-control justify-self-start"
        busy={busy}
        onClick={back}
        data-unarchive=""
      >
        <ArchiveRestore size={14} aria-hidden="true" />
        Unarchive project
      </Button>
    </section>
  );
}

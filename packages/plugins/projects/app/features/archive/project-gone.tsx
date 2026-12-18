/** The page for a project id the daemon no longer holds: "gone" when it was deleted, "unavailable" when the daemon never held it. */
import { Loading } from '@ferretry/app/ui';
import { useEffect, useState } from 'react';
import type { ProjectsClient } from '../../lib/client.ts';
import { readIsGone } from './archive-api.ts';

export interface ProjectGoneProps {
  readonly client: ProjectsClient;
  readonly projectId: string;
  readonly onOpenProjects: () => void;
}

export function ProjectGone({ client, projectId, onOpenProjects }: ProjectGoneProps) {
  // `null` is "not asked yet": the page says nothing it does not know.
  const [gone, setGone] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void readIsGone(client, projectId).then(answer => {
      if (alive) setGone(answer);
    });
    return () => {
      alive = false;
    };
  }, [client, projectId]);
  if (gone === null) return <Loading kind="page" label="Checking this project…" />;
  return (
    <main className="grid gap-panel p-panel" data-project-detail={gone ? 'gone' : 'missing'}>
      <section className="kt-panel grid gap-sm p-panel" role="status">
        <h1 className="m-0 font-display text-title font-bold">{gone ? 'Project deleted' : 'Project unavailable'}</h1>
        <p className="m-0 text-ui text-muted">
          {gone
            ? 'This project was deleted, so this link is gone for good. Its id is never used again. Its folder and files were not touched.'
            : 'This daemon no longer holds that project. The bookmark was kept so you can see what changed.'}
        </p>
        <button className="kt-btn w-fit" type="button" onClick={onOpenProjects}>
          View registered projects
        </button>
      </section>
    </main>
  );
}

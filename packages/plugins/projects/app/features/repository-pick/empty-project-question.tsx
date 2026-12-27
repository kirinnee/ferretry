/**
 * A PROJECT WITHOUT A REPOSITORY opens on one question: "Which repositories belong here?", with the list under it. A project record
 * with no repositories is also one that was never looked at, so the folder is looked at ONCE first (the same scan the repositories
 * list runs): a folder that holds a repository never shows the empty question. It owns no tab and no page.
 */
import { useEffect, useRef, useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { readRepos } from '../project-setup/read-repos.ts';
import { StepWait } from '../project-setup/step-wait.tsx';
import { ChooseFromGithub } from './choose-from-github.tsx';

export function EmptyProjectQuestion({
  client,
  project,
  onChanged,
}: {
  readonly client: ProjectsClient;
  readonly project: ProjectInfo;
  /** The daemon found or cloned something: the page reads the registry again (and this question goes). */
  readonly onChanged: () => void;
}) {
  const [looked, setLooked] = useState(false);
  const kept = useRef(onChanged);
  kept.current = onChanged;
  useEffect(() => {
    let live = true;
    const done = (): void => {
      if (live) setLooked(true);
    };
    readRepos(client, project.id, () => undefined).then(() => {
      done();
      if (live) kept.current();
    }, done);
    return () => {
      live = false;
    };
  }, [client, project.id]);
  if (!looked)
    return (
      <div data-project-question="looking">
        <StepWait active label="Looking for repositories…" />
      </div>
    );
  return (
    <section
      className="grid gap-sm rounded-panel border border-border-strong bg-surface-2 p-panel"
      data-project-question="empty"
    >
      <h2 className="m-0 text-title font-semibold text-fg">Which repositories belong here?</h2>
      <ChooseFromGithub client={client} project={project} onCloned={onChanged} initiallyOpen />
    </section>
  );
}

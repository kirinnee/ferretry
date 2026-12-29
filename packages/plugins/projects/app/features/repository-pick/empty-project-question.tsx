/**
 * A PROJECT WITHOUT A REPOSITORY opens on one question: "Which repositories belong here?", with the list under it. A project record
 * with no repositories is also one that was never looked at, so the folder is looked at ONCE first (the same scan the repositories
 * list runs): a folder that holds a repository never shows the empty question. It owns no tab and no page.
 *
 * The block LIVES ON while copies of the project are next, copying or not copied (the first copy that is here gives the project a
 * repository, which would otherwise unmount the rows of the others and their Try again): the caller keeps it mounted while `onWorking`
 * says so, and a reloaded page finds the daemon's jobs again (`resume`).
 */
import { useEffect, useRef, useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { readRepos } from '../project-setup/read-repos.ts';
import { StepWait } from '../project-setup/step-wait.tsx';
import { ChooseFromGithub } from './choose-from-github.tsx';
import type { UnfinishedCopies } from './use-unfinished-copies.ts';

const LOOKING_WORDS = 'Looking for repositories…';

export function EmptyProjectQuestion({
  client,
  daemon,
  project,
  onChanged,
  onWorking,
  onPasteLink,
  resume,
  wait,
}: {
  readonly wait?: (ms: number) => Promise<void>;
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  /** The daemon found or copied something: the page reads the registry again. */
  readonly onChanged: () => void;
  /** True while any copy is not yet here: the caller keeps this block on screen. */
  readonly onWorking: (working: boolean, anyHere: boolean) => void;
  /** "Paste a link": the caller goes to the field for it (under More). */
  readonly onPasteLink: () => void;
  readonly resume: UnfinishedCopies | null;
}) {
  const hasRepository = (project.repos ?? []).length > 0 || (project.extraRepos ?? []).length > 0;
  // A press was made on this visit and its copies have ended (all here): the block says it is done, with its rows, until the page is left.
  const [phase, setPhase] = useState<'idle' | 'working' | 'added'>('idle');
  const track = (working: boolean, anyHere: boolean): void => {
    setPhase(now => (working ? 'working' : now === 'working' ? (anyHere ? 'added' : 'idle') : now));
    onWorking(working, anyHere);
  };
  // Looked at once, and only while the project has no repository yet.
  const [looked, setLooked] = useState(hasRepository);
  const kept = useRef(onChanged);
  kept.current = onChanged;
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at once, when this block first stands (the scan itself changes `hasRepository`).
  useEffect(() => {
    if (hasRepository) return undefined;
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
      <div className="grid gap-xs [&_.fy-loading__label]:sr-only" data-project-question="looking">
        {/* The sentence stands from the start; the loader below draws only the ring (its label is for readers), so the words never stand twice. */}
        <p className="m-0 text-meta text-muted" data-project-looking="">
          {LOOKING_WORDS}
        </p>
        <StepWait active label={LOOKING_WORDS} />
      </div>
    );
  return (
    <section
      className="grid gap-sm rounded-panel border border-border-strong bg-surface-2 p-panel"
      data-project-question={hasRepository ? 'adding' : 'empty'}
    >
      <h2 className="m-0 text-title font-semibold text-fg">
        {phase === 'added'
          ? 'Repositories added'
          : hasRepository || phase === 'working' || resume !== null
            ? 'Adding repositories'
            : 'Which repositories belong here?'}
      </h2>
      <ChooseFromGithub
        client={client}
        daemon={daemon}
        project={project}
        onCloned={onChanged}
        initiallyOpen={!hasRepository}
        resume={resume}
        onWorking={track}
        wait={wait}
        onPasteLink={onPasteLink}
      />
    </section>
  );
}

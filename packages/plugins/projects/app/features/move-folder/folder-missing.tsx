/**
 * "FOLDER NOT FOUND" (Projects design, "Folder moved"): the folder a project was registered at is not on this machine any more.
 * The page says so once, answer first, and offers the one way out: "Moved it? Point to the new folder" opens the folder picker,
 * and the chosen folder is sent to `POST /v1/projects/:id/move`. The project keeps its id, board and settings. A refusal is
 * shown in the daemon's own words; the home folder is asked about with its two choices, as at registration, and a folder with
 * another repository than the project's is asked about the same way: the daemon's sentence names both, then "Move anyway" or
 * "Pick another folder".
 */
import { FolderSearch } from 'lucide-react';
import { useRef, useState } from 'react';
import type { MoveProjectAnswer, ProjectInfo } from '../../../contract/index.ts';
import { HomeFolderWarning } from '../../views/home-folder-warning.tsx';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { isDifferentRepoRefusal, isHomeFolderRefusal, moveProject } from '../../lib/projects-api.ts';
import { FolderPicker } from '../folder-explorer/folder-picker.tsx';

export interface FolderMissingProps {
  readonly client: ProjectsClient;
  readonly project: ProjectInfo;
  /** The daemon moved the project: the page reads the registry again. */
  readonly onMoved: (answer: MoveProjectAnswer) => void;
}

export function FolderMissing({ client, project, onMoved }: FolderMissingProps) {
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // The folder the daemon asked about as the home folder: the person may say yes to exactly that one.
  const [homeAsk, setHomeAsk] = useState<string | null>(null);
  // The folder whose repository is not the project's, with the daemon's sentence naming both: the person may say yes to exactly that one.
  const [differentAsk, setDifferentAsk] = useState<{ readonly folder: string; readonly sentence: string } | null>(null);

  const accepted = useRef<{ folder: string; home?: boolean; different?: boolean }>({ folder: '' });
  const move = async (folder: string, confirm: { home?: boolean; different?: boolean } = {}): Promise<void> => {
    accepted.current = { ...(accepted.current.folder === folder ? accepted.current : {}), folder, ...confirm };
    const { folder: _folder, ...confirmations } = accepted.current;
    setBusy(true);
    setRefusal(null);
    setHomeAsk(null);
    setDifferentAsk(null);
    try {
      const answer = await moveProject(client, project.id, folder, confirmations);
      setPicking(false);
      onMoved(answer);
    } catch (cause) {
      if (isHomeFolderRefusal(cause)) setHomeAsk(folder);
      else if (isDifferentRepoRefusal(cause)) setDifferentAsk({ folder, sentence: reasonOf(cause) });
      else setRefusal(reasonOf(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="kt-panel grid gap-sm p-panel" role="status" data-folder-missing="">
      <h2 className="m-0 flex items-center gap-xs text-title font-semibold text-warn">
        <FolderSearch size={16} aria-hidden="true" />
        Folder not found
      </h2>
      <p className="m-0 text-ui text-muted">
        {project.name} was set up at <span className="mono break-all text-fg">{project.path}</span>, and that folder is
        not on this machine now.
      </p>
      {refusal === null ? null : (
        <p className="m-0 text-meta text-err" role="alert" data-folder-missing-refusal="">
          {refusal}
        </p>
      )}
      {homeAsk === null ? null : (
        <HomeFolderWarning
          busy={busy}
          onPickInside={() => setHomeAsk(null)}
          onUseAnyway={() => void move(homeAsk, { home: true })}
        />
      )}
      {differentAsk === null ? null : (
        <div className="grid gap-xs" role="alert" data-folder-different-repo="">
          <p className="m-0 text-meta leading-base text-warn">{differentAsk.sentence}</p>
          <div className="flex flex-wrap items-center gap-sm">
            <button
              type="button"
              className="kt-btn min-h-control"
              data-variant="primary"
              data-folder-different-pick=""
              disabled={busy}
              onClick={() => setDifferentAsk(null)}
            >
              Pick another folder
            </button>
            <button
              type="button"
              className="kt-btn min-h-control"
              data-folder-different-anyway=""
              disabled={busy}
              onClick={() => void move(differentAsk.folder, { different: true })}
            >
              Move anyway
            </button>
          </div>
        </div>
      )}
      {picking ? (
        <div className="grid gap-sm" data-folder-missing-picker="">
          <FolderPicker client={client} chooseLabel="Use this folder" onChoose={folder => void move(folder)} />
          <button
            type="button"
            className="kt-btn min-h-control justify-self-start"
            disabled={busy}
            onClick={() => setPicking(false)}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="kt-btn min-h-control justify-self-start"
          data-variant="primary"
          onClick={() => setPicking(true)}
          data-folder-missing-move=""
        >
          Moved it? Point to the new folder
        </button>
      )}
    </section>
  );
}

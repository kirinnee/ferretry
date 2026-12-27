import { useAppHook } from '@ferretry/app';
import { FERRETS_FILE_READER_HOOK, FERRETS_PLUGIN, isFerretsFileReader } from '@ferretry/core-ferrets/contract';
import type { ReactNode } from 'react';
import { RouteLink } from '@ferretry/app/ui';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import type { FerretRow } from '../../lib/ferrets.ts';
import { projectPath } from '../../lib/paths.ts';
import { tabHref } from '../project-page/tabs-model.ts';
import { AskFerretMenu } from './ask-ferret-menu.tsx';
import { type FileAddress, fileHref } from './file-address.ts';

/** Said where the viewer is not offered: no second reader is drawn by this plugin. */
export const NO_VIEWER_WORDS = 'Files cannot be opened here: this machine has no file viewer.';

/** The repository a file lies in, when the project holds more than one: the deepest repository folder that contains it. */
export const repositoryOf = (project: Pick<ProjectInfo, 'repos'>, path: string): string | undefined => {
  const repos = project.repos ?? [];
  if (repos.length < 2) return undefined;
  const containing = repos
    .map(repo => repo.path)
    .filter(repo => repo === '.' || path === repo || path.startsWith(`${repo}/`))
    .toSorted((left, right) => right.length - left.length);
  const found = containing[0];
  return found === undefined ? undefined : found === '.' ? 'the project’s own repository' : found;
};

/**
 * ONE PROJECT FILE, OPEN IN THE PROJECT'S FILES TAB (no ferret needed). The viewer is Ferrets' own (`ferrets.file-reader`, a
 * hook this plugin only ASKS for): read only, with marked lines and Copy, and this page adds "Ask a ferret about this" beside
 * them. Where Ferrets does not offer the viewer the page says so and reads nothing itself.
 */
export function ProjectFileView({
  client,
  daemon,
  project,
  address,
  ferrets,
  onNavigate,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly address: FileAddress;
  readonly ferrets: readonly FerretRow[];
  readonly onNavigate: (to: string) => void;
}) {
  const provided = useAppHook(daemon, FERRETS_FILE_READER_HOOK, FERRETS_PLUGIN);
  const reader = isFerretsFileReader(provided) ? provided : undefined;
  const projectHref = projectPath(daemon, project.id);
  const repository = repositoryOf(project, address.path);
  const active = ferrets.filter(ferret => ferret.state !== 'stopped');
  return (
    <div className="grid gap-sm" data-project-file={address.path}>
      <div className="flex flex-wrap items-center justify-between gap-xs">
        <RouteLink
          to={tabHref(projectHref, 'files')}
          onNavigate={onNavigate}
          className="w-fit text-accent underline-offset-4 hover:underline"
          data-project-file-back=""
        >
          Back to the files
        </RouteLink>
        {repository !== undefined && (
          <span className="text-meta text-muted" data-project-file-repository="">
            In the repository {repository}
          </span>
        )}
      </div>
      {reader === undefined ? (
        <p className="m-0 text-ui text-muted" role="status" data-project-file-no-viewer="">
          {NO_VIEWER_WORDS}
        </p>
      ) : (
        (reader.render({
          projectId: project.id,
          path: address.path,
          ...(address.selection === undefined ? {} : { selection: address.selection }),
          onSelect: selection => onNavigate(fileHref(projectHref, address.path, selection)),
          renderAsk: about => (
            <AskFerretMenu
              client={client}
              daemon={daemon}
              folder={project.path}
              ferrets={active}
              about={about}
              onNavigate={onNavigate}
            />
          ),
        }) as ReactNode)
      )}
    </div>
  );
}

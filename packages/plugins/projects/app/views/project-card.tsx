/**
 * ONE REGISTERED PROJECT, drawn so it reads as something you can open ("i couldn't tell that was a project").
 *
 * A card: an icon, the name as the title, a meta line, when it was last active, and two icon buttons at the end (pin,
 * start a ferret). The whole face is the link to the project page (the title link's `::after` covers it, see
 * `project-card.css`), so a click anywhere on it opens the project; the buttons sit above the cover. The folder's full
 * path is a tooltip only. The start icon opens New ferret with this folder prefilled (`startFerretHref`, S8's one start
 * path), so this card starts nothing itself. A card whose folder is gone offers "Find the folder" (the project page's
 * move flow) instead of a start.
 *
 * Without a project id or a route builder (a suite or a harness frame) the title is plain text and there is no link;
 * without `daemon` and `onNavigate` there is no start button, because there is nowhere to send it.
 */
import { RouteLink } from '@ferretry/app/ui';
import { Folder, GitBranch, Pin, PinOff, Play } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ProjectInfo } from '../../contract/index.ts';
import { relativeTime } from '../lib/folders.ts';
import type { MachineChip, ProjectGroup } from '../lib/machine-groups.ts';
import { showsChips } from '../lib/machine-groups.ts';
import { projectPath } from '../lib/paths.ts';
import { startFerretHref } from '../lib/start-href.ts';
import { isArchived } from '../features/archive/archive-model.ts';

/** `/a/b/` -> `b`; the last folder name of a path, or the path when it has none. */
const lastSegment = (path: string): string => path.replace(/\/+$/u, '').split('/').at(-1) || path;

/** `https://github.com/owner/name(.git)` -> `owner/name`; anything else is the host and path it names. */
const remoteName = (remote: string): string => {
  try {
    const url = new URL(remote);
    return `${url.host === 'github.com' ? '' : `${url.host}/`}${url.pathname.replace(/^\/+|\.git$|\/+$/gu, '')}`;
  } catch {
    return remote;
  }
};

/** The meta line: the repository when one is known, else the folder's name; then the active ferrets when there are any. */
export const projectCardMeta = (project: ProjectInfo, activeFerrets: number): string => {
  const remotes = (project.repos ?? []).flatMap(repo => (repo.remote === undefined ? [] : [repo.remote]));
  const first = remotes.at(0);
  const where =
    first === undefined
      ? lastSegment(project.path)
      : remotes.length > 1
        ? `${remoteName(first)} + ${remotes.length - 1} more`
        : remoteName(first);
  return activeFerrets > 0 ? `${where} · ${activeFerrets} ${activeFerrets === 1 ? 'ferret' : 'ferrets'}` : where;
};

/** "Active 3h ago": when the project last had activity, or nothing when it has none or the clock is not given. */
export const projectCardActivity = (project: ProjectInfo, now: number): string | undefined =>
  project.lastActivity === undefined || now <= 0 ? undefined : `Active ${relativeTime(project.lastActivity, now)}`;

/** What a chip says: the machine, and for one that does not answer, when it was last heard from. */
export const chipLabel = (chip: MachineChip, now: number): string => {
  const base = chip.reachable
    ? chip.machine
    : `${chip.machine} · ${chip.lastSeenAt === null ? 'offline' : `seen ${relativeTime(chip.lastSeenAt, now)}`}`;
  return isArchived(chip.project) ? `${base} · archived` : base;
};

/**
 * THE MACHINES THAT HOLD THIS PROJECT: one chip each, this machine's first. A chip opens that machine's own project (its
 * board stays there). One that does not answer is greyed and still opens: its page says the machine is away.
 */
function MachineChips({
  group,
  now,
  onNavigate,
}: {
  readonly group: ProjectGroup;
  readonly now: number;
  readonly onNavigate?: ((to: string) => void) | undefined;
}) {
  const navigate = onNavigate === undefined ? {} : { onNavigate };
  return (
    <ul className="fy-pc__machines" aria-label="Machines with this project" data-project-machines="">
      {group.chips.map(chip => (
        <li key={chip.daemon}>
          <RouteLink
            to={projectPath(chip.daemon, chip.project.id)}
            {...navigate}
            className="kt-badge fy-pc__chip"
            data-tone={chip.here ? 'accent' : undefined}
            data-machine-chip={chip.machine}
            data-reachable={chip.reachable ? 'true' : 'false'}
            data-archived={isArchived(chip.project) ? 'true' : undefined}
            title={chip.here ? `This machine (${chip.machine})` : `Open on ${chip.machine}`}
          >
            <span className="kt-badge__text">{chipLabel(chip, now)}</span>
          </RouteLink>
        </li>
      ))}
    </ul>
  );
}

export function ProjectCard({
  project,
  activeFerrets,
  daemon,
  href,
  onNavigate,
  group,
  now = 0,
  folderMissing = false,
  pinned = false,
  onTogglePin,
  onCopySettings,
  addToChat,
}: {
  readonly project: ProjectInfo;
  /** Ferrets working in this project that are not stopped. */
  readonly activeFerrets: number;
  readonly daemon?: string | undefined;
  /** The project page's route, when it can be built. */
  readonly href?: string | undefined;
  readonly onNavigate?: ((to: string) => void) | undefined;
  /** The same project on every machine that holds it; its chips are drawn when it is on more than this machine. */
  readonly group?: ProjectGroup | undefined;
  /** The clock a greyed chip's age is read against. */
  readonly now?: number;
  /** The folder this card was registered at is not on this machine now (the project's page offers to point at the new one). */
  readonly folderMissing?: boolean;
  /** This device pins it: the card says so, and the pin button unpins. */
  readonly pinned?: boolean;
  /** Pins or unpins it on this device. Absent, the card draws no pin button. */
  readonly onTogglePin?: (() => void) | undefined;
  /** Opens "Copy settings to…" for this row. Given only where this machine and another both hold the project. */
  readonly onCopySettings?: (() => void) | undefined;
  /** "Add to chat" for this row (Conversation's action), given only for a project this machine holds. */
  readonly addToChat?: ReactNode;
}) {
  const archived = isArchived(project);
  const Icon = project.git === undefined && (project.repos ?? []).length === 0 ? Folder : GitBranch;
  const navigate = onNavigate === undefined ? {} : { onNavigate };
  const activity = projectCardActivity(project, now);
  const canStart = !archived && !folderMissing && daemon !== undefined && onNavigate !== undefined;
  const canFind = folderMissing && !archived && href !== undefined;
  const trailing = onTogglePin !== undefined || canStart;
  return (
    <li
      className={archived ? 'fy-pc fy-pc--archived' : 'fy-pc'}
      data-project-archived={archived ? '' : undefined}
      data-project-pinned={pinned ? '' : undefined}
      data-project-card={project.name}
      data-registered-project={project.path}
      title={project.path}
    >
      <span className="fy-pc__icon" aria-hidden="true">
        <Icon size={20} />
      </span>
      <div className="fy-pc__text">
        <h3 className="fy-pc__title">
          {href === undefined ? (
            project.name
          ) : (
            <RouteLink to={href} {...navigate} className="fy-pc__link">
              {project.name}
            </RouteLink>
          )}
          {archived && (
            <span className="kt-badge ml-xs align-middle" data-project-archived-chip="">
              Archived
            </span>
          )}
        </h3>
        <p className="fy-pc__meta">{projectCardMeta(project, activeFerrets)}</p>
        {activity === undefined ? null : (
          <p className="fy-pc__meta" data-project-activity="">
            {activity}
          </p>
        )}
        {folderMissing && (
          <p className="fy-pc__meta">
            <span className="kt-badge" data-tone="warn" data-project-folder-missing="">
              Folder not found
            </span>
          </p>
        )}
        {group !== undefined && showsChips(group) ? (
          <MachineChips group={group} now={now} onNavigate={onNavigate} />
        ) : null}
      </div>
      {!trailing ? null : (
        <div className="fy-pc__trail">
          {onTogglePin === undefined ? null : (
            <button
              type="button"
              className="kt-btn fy-pc__icon-btn"
              data-variant="ghost"
              aria-pressed={pinned}
              aria-label={`${pinned ? 'Unpin' : 'Pin'} ${project.name}`}
              data-project-pin={pinned ? 'on' : 'off'}
              onClick={onTogglePin}
            >
              {pinned ? <PinOff size={18} aria-hidden="true" /> : <Pin size={18} aria-hidden="true" />}
            </button>
          )}
          {!canStart ? null : (
            <button
              type="button"
              className="kt-btn fy-pc__icon-btn"
              data-variant="ghost"
              aria-label={`Start a ferret in ${project.name}`}
              data-project-start=""
              title="Start a ferret here"
              onClick={() => onNavigate(startFerretHref(daemon, project.path))}
            >
              <Play size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {addToChat === undefined ? null : <div className="fy-pc__actions">{addToChat}</div>}
      {!canFind && (onCopySettings === undefined || archived) ? null : (
        <div className="fy-pc__actions">
          {!canFind ? null : (
            <RouteLink to={href} {...navigate} className="kt-btn" data-variant="primary" data-project-find-folder="">
              Find the folder
            </RouteLink>
          )}
          {onCopySettings === undefined || archived ? null : (
            <button className="kt-btn" type="button" onClick={onCopySettings} data-copy-settings-row="">
              Copy settings to…
            </button>
          )}
        </div>
      )}
    </li>
  );
}

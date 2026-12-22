/**
 * THE PROJECTS HUB — one daemon's registry, and every way to add to it.
 *
 * Presentational on purpose. It holds the draft and whether the form is open,
 * reads no store and knows no transport, so the screenshot harness and the unit
 * tier drive exactly the component production mounts rather than an approximation
 * of it. `projects-page.tsx` is the thin half that binds the stores to it.
 *
 * ONE DOMINANT ACTION. The registry is what a returning reader came for, so it is
 * what loads first and the form is a disclosure above it rather than a wall in
 * front of it. Confirming a discovery is a second, quieter action that never
 * needs the form at all — the whole point of a discovery is that its path is
 * already known.
 *
 * THREE READINGS OF THE REGISTRY, NEVER TWO. `null` projects with a settled
 * status is unread, `[]` is a daemon that registers nothing, and an error is a
 * read that failed — and a failed refresh keeps the folders it already had on
 * screen with the failure stated beside them, because a blanked list reads as
 * "this daemon registers nothing" and that is a different, wrong answer. A failed
 * READ also does not disable writing: the form and the discovery list work
 * whether or not the list beside them could be re-read.
 *
 * THE DRAFT IS CLEARED BY A SUCCESS AND BY NOTHING ELSE. Not by a refusal, not by
 * switching modes, not by collapsing the form. `onRegister` answers `false` for a
 * refusal, and that is the whole protocol between this component and its caller.
 */

import type {
  ProjectInfo,
  ProjectRegistration,
  ProjectsConnectAccount,
  RegisterProjectRequest,
} from '../../contract/index.ts';
import { ChoiceCards } from '@ferretry/app';
import { FolderOpen, GitBranch, Plus, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { SuggestionStopReason } from '../../contract/index.ts';
import type { ProjectGroup } from '../lib/machine-groups.ts';
import { projectPath } from '../lib/paths.ts';
import { pinKey, pinnedFirst } from '../features/project-switch/switch-model.ts';
import type { SuggestedRow } from '../lib/suggestions-model.ts';
import type { ProjectsSlice } from '../lib/projects-store.ts';
import { CreateProjectFlow } from '../features/create-project/create-project-flow.tsx';
import type { CreateDraft } from '../features/create-project/create-project-model.ts';
import type { ProjectsClient } from '../lib/client.ts';
import { activeProjectFerrets, type FerretRow, projectFerrets } from '../lib/ferrets.ts';
import { archivedCount, inView, type ProjectsView } from '../features/archive/archive-model.ts';
import { BringBackOffer } from '../features/archive/bring-back-offer.tsx';
import { AddProjectForm } from './add-project-form.tsx';
import { useMissingFolders } from '../features/move-folder/use-missing-folders.ts';
import { CopySettingsHost, offersCopy } from '../features/settings-copy/copy-section.tsx';
import { AddProjectToChat } from '../features/add-to-chat/add-project-to-chat.tsx';
import { ProjectCard } from './project-card.tsx';
import { ProjectSuggestions } from './project-suggestions.tsx';

import { Loading } from '@ferretry/app/ui';
import {
  confirmDiscoveryRequest,
  emptyProjectRegistrationDraft,
  type ProjectRegistrationDraft,
  type ProjectRegistrationStatus,
} from '../lib/registration-model.ts';

interface ProjectsHubProps {
  readonly slice: ProjectsSlice;
  /** The one suggested-folders list (the daemon's scan and the folders ferrets used); `null` = nothing read. */
  readonly suggestions: readonly SuggestedRow[] | null;
  /** Why nothing could be read, when that is what happened. */
  readonly suggestionsError: string | null;
  /** The daemon is looking through the home folder now. */
  readonly scanning?: boolean;
  /** The last look did not see everything, and why. */
  readonly stoppedBy?: SuggestionStopReason;
  /** "Not now" on one suggested folder. */
  readonly onNotNow?: (path: string) => void;
  /** "Look again". */
  readonly onLookAgain?: () => void;
  /** The ferret list the page read, for each card's "N ferrets"; `null`/absent = unread, so no count is claimed. */
  readonly ferrets?: readonly FerretRow[] | null;
  /** The daemon this registry belongs to: where a card's "Start a ferret here" goes. Without it the card has no start button. */
  readonly daemon?: string;
  /**
   * The registered list as ROWS ACROSS MACHINES: the same project on two machines is one row with a chip each (owner Q3).
   * Absent, the list is this machine's own projects, one row each, with no chips.
   */
  readonly groups?: readonly ProjectGroup[];
  readonly status: ProjectRegistrationStatus | null;
  /**
   * Sends one request and answers whether the daemon accepted it. `true` is the
   * only thing that clears the draft, and this never rejects — a refusal is a
   * state the reader is shown, not an exception a render has to survive.
   */
  readonly onRegister: (request: RegisterProjectRequest) => Promise<boolean>;
  /** Clears a settled status, so a notice cannot outlive the thing it describes. */
  readonly onDismiss: () => void;
  /** The daemon-scoped UUID route for a registered project. */
  readonly projectHref?: (projectId: string) => string;
  /**
   * In-app navigation for that route. Without it the row is still a real
   * `<a href>` — the deep link resolves — but a primary click leaves through the
   * document, remounting every store and discarding the hub's own draft. The
   * router is not reached for here on purpose: the hub is rendered by suites and
   * harness frames that have none.
   */
  readonly onNavigate?: (to: string) => void;
  readonly now: number;
  /**
   * The daemon's client. Given, "Add project" opens the Create-a-project flow (explorer, GitHub accounts, keys); without
   * it the plain form below is drawn, which is what the suites and harness frames that have no daemon mount.
   */
  readonly client?: ProjectsClient;
  /** Git accounts' connect card for the flow, when this machine has it. */
  readonly connectAccount?: ProjectsConnectAccount;
  /** This device's pins (project keys) and the act of pinning or unpinning one. Absent, the cards draw no pin button. */
  readonly pins?: { readonly keys: readonly string[]; readonly toggle: (key: string) => void };
  /** Whether the add form starts open (a caller that came to add a project: the first-run stepper's "Create a project"). */
  readonly initiallyOpen?: boolean;
}

const FORM_ID = 'add-project-form';

/** One drawn row: the record it opens, and the machines behind it when the list was grouped. */
interface ListedProject {
  readonly key: string;
  readonly project: ProjectInfo;
  readonly group: ProjectGroup | undefined;
  /** The record is on the machine this page reads. */
  readonly here: boolean;
}

/** Where a row opens: this machine's project by the page's own builder, another machine's by its own address. */
const rowHref = (
  group: ProjectGroup | undefined,
  id: string,
  projectHref: ((projectId: string) => string) | undefined,
): string | undefined =>
  group !== undefined && !group.primary.here
    ? projectPath(group.primary.daemon, id)
    : projectHref === undefined
      ? undefined
      : projectHref(id);

/** The empty state's two ways in: each opens the create stepper on its own first page. */
const FIRST_PROJECT = [
  {
    id: 'folder',
    title: 'A folder on this machine',
    line: 'Use a folder that is already here, or make a new one.',
    icon: <FolderOpen size={18} aria-hidden="true" />,
  },
  {
    id: 'clone',
    title: 'Clone a repository',
    line: 'Download a repository into a folder you pick.',
    icon: <GitBranch size={18} aria-hidden="true" />,
  },
] as const;

/** What just happened, said in a way a reader can act on. */
function RegisteredNotice({
  status,
  onDismiss,
}: {
  readonly status: ProjectRegistrationStatus | null;
  readonly onDismiss: () => void;
}) {
  if (status?.phase !== 'registered') return null;
  return (
    <div
      className="flex flex-wrap items-start gap-sm rounded-panel border border-ok-border bg-ok-bg px-panel py-2"
      data-project-registered={status.project.id}
      role="status"
    >
      <div className="min-w-0 flex-1">
        <p className="m-0 text-ui font-medium text-fg">
          {status.alreadyRegistered ? 'Already registered' : 'Registered'} — {status.project.name}
        </p>
        <p className="mono m-0 break-all text-meta leading-tight text-muted">{status.project.path}</p>
        {status.alreadyRegistered && (
          <p className="m-0 mt-0.5 text-meta leading-base text-muted">
            This daemon already held this folder, so nothing was created and the original record was returned.
          </p>
        )}
      </div>
      <button type="button" className="kt-btn kt-btn--sm shrink-0" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

export function ProjectsHub({
  slice,
  suggestions,
  suggestionsError,
  scanning = false,
  stoppedBy,
  onNotNow = () => undefined,
  onLookAgain = () => undefined,
  ferrets,
  daemon,
  groups,
  status,
  onRegister,
  onDismiss,
  projectHref,
  onNavigate,
  now,
  client,
  connectAccount,
  pins,
  initiallyOpen = false,
}: ProjectsHubProps) {
  const [draft, setDraft] = useState<ProjectRegistrationDraft>(emptyProjectRegistrationDraft);
  const [open, setOpen] = useState(initiallyOpen);
  const [source, setSource] = useState<CreateDraft['source']>('folder');
  // The main list holds what is in use; the Archived filter holds what was set aside (Projects design, "Archived").
  const [view, setView] = useState<ProjectsView>('active');
  // A confirmed discovery is a project that already exists but has not been through its steps: once the daemon accepts it,
  // the steps open at Repos for it (B5-19 S11). `confirmed` is the folder just sent; the registered status names the record.
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [finishing, setFinishing] = useState<ProjectRegistration | null>(null);
  // The row whose "Copy settings to…" is open.
  const [copying, setCopying] = useState<ProjectGroup | null>(null);
  useEffect(() => {
    if (confirmed === null || status?.phase !== 'registered') return;
    if (status.request.kind !== 'confirmed-discovery' || status.request.path !== confirmed) return;
    setConfirmed(null);
    if (!status.alreadyRegistered) setFinishing(status.project);
  }, [confirmed, status]);
  const projects = slice.projects;
  // The rows drawn: across machines when the caller grouped them, else this machine's own, one row each.
  const rows: readonly ListedProject[] =
    groups !== undefined
      ? groups.map(group => ({ key: group.key, project: group.primary.project, group, here: group.primary.here }))
      : (projects ?? []).map(project => ({ key: project.id, project, group: undefined, here: true }));
  const unread = projects === null && rows.length === 0;
  const archivedN = archivedCount(rows);
  // The filter is gone once nothing is archived, so a reader is never left looking at an empty Archived view.
  const showing: ProjectsView = archivedN === 0 ? 'active' : view;
  // This machine's own rows whose folder is gone: the row says so, and its page offers to point at the new folder.
  const missingFolders = useMissingFolders(
    client,
    rows.filter(row => row.here).map(row => row.project),
  );
  // A row's pin is the one key the switch sheet and the phone shortcuts read: the machine the row opens (this one's copy when it
  // has one), never "any chip's". So a pin reads the same on the hub, the sheet and the shortcuts, and pinning adds one entry.
  const keyOf = (row: ListedProject): string =>
    pinKey(row.group?.primary.daemon ?? daemon ?? '', row.group?.primary.project.id ?? row.project.id);
  const pinPlace = (row: ListedProject): number => pins?.keys.indexOf(keyOf(row)) ?? -1;
  const toggleRow = (row: ListedProject): void => pins?.toggle(keyOf(row));
  const listed = pinnedFirst(inView(rows, showing), pinPlace);
  const loading = slice.status === 'idle' || slice.status === 'loading';

  const submit = (request: RegisterProjectRequest): void => {
    void onRegister(request).then(accepted => {
      if (!accepted) return;
      setDraft(emptyProjectRegistrationDraft);
      setOpen(false);
    });
  };

  const heading = open && client !== undefined ? 'h2' : 'h1';
  const Heading = heading;
  const startCreate = (next: CreateDraft['source']): void => {
    setSource(next);
    setOpen(true);
  };

  return (
    // Its own scroller: the page host gives it a fixed height and clips, so a phone could not reach the
    // discoveries below the fold.
    <section className="h-full min-h-0 overflow-y-auto p-panel" aria-labelledby="projects-heading">
      <div className="mx-auto grid w-full max-w-[960px] content-start gap-panel">
        <header className="flex flex-wrap items-start justify-between gap-md">
          <div className="grid min-w-0 gap-xs">
            <Heading className="m-0 font-display text-display font-bold tracking-display" id="projects-heading">
              Projects
            </Heading>
            <p className="m-0 max-w-prose text-ui leading-base text-muted">
              The folders your machines know by name. A project on several machines is one row: tap a machine to open it
              there. Folders that hold repos are suggested below. Nothing becomes a project until you tap it.
            </p>
          </div>
          <button
            type="button"
            className="kt-btn min-h-control shrink-0"
            data-variant={open ? undefined : 'primary'}
            aria-expanded={open}
            aria-controls={FORM_ID}
            onClick={() => (open ? setOpen(false) : startCreate('folder'))}
          >
            <Plus size={14} aria-hidden="true" />
            Add project
          </button>
        </header>
        {open && (
          <div id={FORM_ID} className="max-w-[640px]">
            {client === undefined ? (
              <AddProjectForm
                draft={draft}
                onDraftChange={setDraft}
                onSubmit={submit}
                onCancel={() => setOpen(false)}
                status={status}
              />
            ) : (
              <CreateProjectFlow
                client={client}
                initialSource={source}
                {...(daemon === undefined ? {} : { daemon })}
                {...(connectAccount === undefined ? {} : { connectAccount })}
                status={status}
                onRegister={onRegister}
                onClose={() => setOpen(false)}
                {...(projectHref === undefined ? {} : { projectHref })}
                {...(onNavigate === undefined ? {} : { onNavigate })}
              />
            )}
          </div>
        )}

        {finishing !== null && client !== undefined && (
          <CreateProjectFlow
            client={client}
            existing={finishing}
            status={status}
            onRegister={onRegister}
            onClose={() => setFinishing(null)}
            {...(daemon === undefined ? {} : { daemon })}
            {...(connectAccount === undefined ? {} : { connectAccount })}
            {...(projectHref === undefined ? {} : { projectHref })}
            {...(onNavigate === undefined ? {} : { onNavigate })}
          />
        )}

        <RegisteredNotice status={status} onDismiss={onDismiss} />

        {/* A suggested folder that a deleted project had: nothing was made; the board comes back or a new project starts. */}
        {status?.phase === 'refused' &&
          status.bringBack !== undefined &&
          status.request.kind === 'confirmed-discovery' && (
            <BringBackOffer
              deleted={status.bringBack}
              onChoose={restore => {
                void onRegister({ ...status.request, restore }).then(accepted => {
                  if (accepted) setConfirmed(status.request.path);
                });
              }}
            />
          )}

        {slice.status === 'error' && (
          <p className="m-0 flex items-start gap-sm text-ui text-err" role="alert">
            <TriangleAlert className="mt-0.5 shrink-0" size={16} aria-hidden="true" />
            Could not read this daemon’s project registry: {slice.error}
          </p>
        )}

        {unread && loading ? (
          <Loading kind="page" label="Loading registered projects…" />
        ) : (
          <section className="grid gap-sm" aria-labelledby="registered-projects-heading">
            <h2
              className="m-0 flex items-center gap-xs text-title font-semibold text-fg"
              id="registered-projects-heading"
            >
              <FolderOpen className="text-muted" size={16} aria-hidden="true" />
              {showing === 'archived' ? 'Archived' : 'Registered'}
              {!unread && rows.length > 0 && (
                <span className="rounded-control bg-surface-2 px-1.5 py-0.5 text-meta font-medium text-muted">
                  {listed.length}
                </span>
              )}
            </h2>
            {archivedN > 0 && (
              <fieldset className="m-0 flex flex-wrap items-center gap-xs border-0 p-0" data-projects-filter="">
                <legend className="sr-only">Which projects to show</legend>
                <button
                  type="button"
                  className="kt-tab"
                  aria-pressed={showing === 'active'}
                  data-projects-filter-active=""
                  onClick={() => setView('active')}
                >
                  In use
                </button>
                <button
                  type="button"
                  className="kt-tab"
                  aria-pressed={showing === 'archived'}
                  data-projects-filter-archived=""
                  onClick={() => setView('archived')}
                >
                  Archived ({archivedN})
                </button>
              </fieldset>
            )}
            {unread ? (
              <p className="m-0 text-meta leading-base text-faint" data-registered-state="unread">
                Ferretry has not read this registry, so it cannot say what is in it.
              </p>
            ) : rows.length === 0 ? (
              <div className="grid gap-sm" data-registered-state="empty">
                <p className="m-0 text-meta leading-base text-faint">No projects registered yet. Start with one:</p>
                {client === undefined ? null : (
                  <ChoiceCards
                    label="Add your first project"
                    options={FIRST_PROJECT}
                    value={null}
                    onChange={id => startCreate(id === 'clone' ? 'clone' : 'folder')}
                  />
                )}
              </div>
            ) : listed.length === 0 ? (
              <p className="m-0 text-meta leading-base text-faint" data-registered-state="all-archived">
                Every project is archived. Open the Archived filter to bring one back.
              </p>
            ) : (
              <ul className="fy-pcards" data-project-cards="">
                {listed.map(({ key, project, group, here }) => (
                  <ProjectCard
                    activeFerrets={
                      // Ferrets were read from THIS machine: a copy on another machine claims no count.
                      !here || ferrets === null || ferrets === undefined
                        ? 0
                        : activeProjectFerrets(projectFerrets(project, projects ?? [], ferrets)).length
                    }
                    daemon={group === undefined ? daemon : group.primary.daemon}
                    href={rowHref(group, project.id, projectHref)}
                    key={key}
                    onNavigate={onNavigate}
                    folderMissing={here && missingFolders.has(project.id)}
                    project={project}
                    group={group}
                    now={now}
                    pinned={pinPlace({ key, project, group, here }) >= 0}
                    onTogglePin={pins === undefined ? undefined : () => toggleRow({ key, project, group, here })}
                    onCopySettings={
                      client !== undefined && offersCopy(group, daemon) && group !== undefined
                        ? () => setCopying(group)
                        : undefined
                    }
                    addToChat={
                      here && client !== undefined && daemon !== undefined ? (
                        <AddProjectToChat client={client} daemon={daemon} project={project} projects={projects ?? []} />
                      ) : undefined
                    }
                  />
                ))}
              </ul>
            )}
          </section>
        )}

        {copying !== null && client !== undefined && daemon !== undefined ? (
          <CopySettingsHost group={copying} daemon={daemon} client={client} onClose={() => setCopying(null)} />
        ) : null}

        {/* Below the registry, so it is drawn only once the registry is: a block already on screen under a loader would be carried
            up or down by the registry's own late answer. Drawn last, nothing is under it for ITS late answer to move. */}
        {!(unread && loading) && (
          <ProjectSuggestions
            rows={suggestions}
            unreadReason={suggestionsError}
            status={status}
            scanning={scanning}
            stoppedBy={stoppedBy}
            onNotNow={onNotNow}
            onLookAgain={onLookAgain}
            onConfirm={path => {
              void onRegister(confirmDiscoveryRequest(path)).then(accepted => {
                if (accepted) setConfirmed(path);
              });
            }}
            now={now}
          />
        )}
      </div>{' '}
    </section>
  );
}

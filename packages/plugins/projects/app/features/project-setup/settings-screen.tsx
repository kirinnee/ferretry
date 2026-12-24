/**
 * A PROJECT'S SETTINGS SCREEN (B5-19 S11): every answer the setup wizard asked for, changeable later on one screen.
 *
 * The sections are the wizard's own bodies (Repos, GitHub, Defaults) in a panel with their own Save, plus Name (rename) and
 * Remove. A desktop draws them all, two columns; a phone folds each to a one-line summary and opens one at a time.
 * Each section saves only itself:
 * a name typed in one does not travel with the Save of another, and a failed save keeps the person's edit with the
 * daemon's sentence beside it.
 */
import { useAppHook, usePluginOffered } from '@ferretry/app';
import { Button, useLayoutMode } from '@ferretry/app/ui';
import { ArrowLeft } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isProjectsConnectAccount,
  type MergeConsentSetting,
  type ProjectInfo,
  type ProjectReposAnswer,
  PROJECTS_CONNECT_ACCOUNT_HOOK,
  type RemoveProjectRequest,
  projectSettingsPath,
} from '../../../contract/index.ts';
import { projectsStoreFor } from '../../views/context.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { projectPath, projectSettingsScreenPath, projectsPath } from '../../lib/paths.ts';
import { ProjectSwitchHeading } from '../project-switch/project-switch-heading.tsx';
import { readRemovalPreview, removeProject, renameProject } from '../../lib/projects-api.ts';
import { saveDefaultRuntime, saveHomeProfile, saveMergeSetting } from '../../lib/settings-api.ts';
import { COPY_SECTION_SUMMARY, CopySettingsSection } from '../settings-copy/copy-section.tsx';
import { ProposalCard } from '../settings-copy/proposal-card.tsx';
import { ExtraReposSection } from '../extra-repos/extra-repos-section.tsx';
import { RepoOrderSection } from './repo-order-section.tsx';
import { listedRepos } from './repo-order-model.ts';
import { GithubPanel } from './github-panel.tsx';
import { SectionPanel, SaveBar, useSave } from './section-panel.tsx';
import { DefaultsSection } from './sections/defaults-section.tsx';
import { HomeProfileSection } from './sections/home-profile-section.tsx';
import { homeProfileSummary, profileProblem } from './home-profile-model.ts';
import { MergingSection } from './sections/merging-section.tsx';
import { heldWords, mergeSummary } from './merging-model.ts';
import { inForceOf, useMergeConsent, waitingOf } from './use-merge-consent.ts';
import { useConfigFileChanges } from '../../lib/use-config-file-changes.ts';
import { NameSection } from './sections/name-section.tsx';
import { RemoveSection } from './sections/remove-section.tsx';
import { ArchiveSection } from '../archive/archive-section.tsx';
import {
  archiveProject,
  cleanWorktrees,
  type CleanableWorktree,
  readCleanable,
  readRunning,
  unarchiveProject,
} from '../archive/archive-api.ts';
import { outsideAskFor } from './outside-home.ts';
import { type ReposState, ReposSection } from './sections/repos-section.tsx';
import { defaultsSummary, githubSummary, nameVerdict, reposLine, SECTION_TITLES } from './settings-model.ts';
import { readRepos } from './read-repos.ts';
import { useProjectSettings } from './use-project-settings.ts';
import {
  BoardFilePanel,
  LoopsFilePanel,
  PullsFilePanel,
  ToolsFilePanel,
} from './domain-files/domain-files-section.tsx';
import { DOMAIN_FILES, MCP_LINE, NO_PROJECT_FILE_LINE } from './domain-files/domain-files-model.ts';

export interface ProjectSettingsProps {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly onNavigate: (to: string) => void;
}

export function ProjectSettings({ client, daemon, project, onNavigate }: ProjectSettingsProps) {
  const folded = useLayoutMode() === 'drawer';
  const [openId, setOpenId] = useState<string | null>(null);
  const store = projectsStoreFor(client);
  const refresh = useCallback(() => store.refresh().catch(() => undefined), [store]);
  const connectProvided = useAppHook(daemon, PROJECTS_CONNECT_ACCOUNT_HOOK);
  const connectAccount = isProjectsConnectAccount(connectProvided) ? connectProvided : undefined;
  const saved = useProjectSettings(client, project.id);
  // Bumped when copied settings were applied: the domain panels read their files again without being remounted.
  const [appliedCopies, setAppliedCopies] = useState(0);
  const reloadSaved = saved.reload;
  // What is in FORCE for merging, read by this screen (not by the section, which is not mounted while it is folded).
  const consent = useMergeConsent(client, project.id);
  const reloadConsent = consent.reload;
  const onCopiedApplied = useCallback(() => {
    reloadSaved();
    // Copied settings applied here may have changed the consent too: what is in force is read again, the old answer forgotten.
    reloadConsent(true);
    setAppliedCopies(known => known + 1);
  }, [reloadSaved, reloadConsent]);
  const toggle = (id: string) => () => setOpenId(known => (known === id ? null : id));
  const loopsOffered = usePluginOffered(daemon, DOMAIN_FILES.loops.plugin);
  const toolsOffered = usePluginOffered(daemon, DOMAIN_FILES.tools.plugin);
  const pullsOffered = usePluginOffered(daemon, DOMAIN_FILES.pulls.plugin);
  const boardOffered = usePluginOffered(daemon, DOMAIN_FILES.board.plugin);
  const panel = (id: string, title: string, summary: string, body: ReactNode) => (
    <SectionPanel id={id} title={title} summary={summary} folded={folded} open={openId === id} onToggle={toggle(id)}>
      {body}
    </SectionPanel>
  );

  // NAME. The typed value is the screen's, so folding the section on a phone does not lose it.
  const [typed, setTyped] = useState(project.name);
  // The name the daemon holds: what the record says, and what a rename was last answered, so "Saved" does not wait for the
  // registry to be read again (a read that fails leaves the old record, and the rename still happened).
  const [daemonName, setDaemonName] = useState(project.name);
  useEffect(() => setDaemonName(project.name), [project.name]);
  const nameSave = useSave();
  const verdict = nameVerdict(typed, daemonName);
  const rename = (): void => {
    if (!verdict.changed || verdict.problem !== null) return;
    nameSave.run(async () => {
      const answer = await renameProject(client, project.id, verdict.name);
      setDaemonName(answer.name);
      setTyped(verdict.name);
      await refresh();
    });
  };

  // REPOS. What the registry already holds is drawn at once; "Scan again" walks the folder (a job, with live counts). A
  // project whose record holds no repos was never scanned (only the create wizard scans, registering does not), so it
  // opens with a scan instead of drawing an empty record. Decided once, on open: a scan that finds nothing must not loop.
  const [scanOnOpen] = useState(() => (project.repos ?? []).length === 0);
  const [scans, setScans] = useState(0);
  const [reposState, setReposState] = useState<ReposState>('ready');
  const held = useRef(project.repos ?? []);
  held.current = project.repos ?? [];
  const readSaved = useCallback(
    (): Promise<ProjectReposAnswer> => Promise.resolve({ repos: [...held.current], truncated: false }),
    [],
  );
  const readScan = useCallback(
    (onProgress: Parameters<typeof readRepos>[2]) => readRepos(client, project.id, onProgress),
    [client, project.id],
  );
  const onReposState = useCallback(
    (state: ReposState) => {
      setReposState(state);
      if (state === 'ready' && (scans > 0 || scanOnOpen)) void refresh();
    },
    [refresh, scans, scanOnOpen],
  );

  // MERGE ORDER. What the settings file saves, then the repos a scan found and nobody named.
  const savedOrder = saved.reading.phase === 'ready' ? saved.reading.settings.repos?.order : undefined;
  const repoOrder = useMemo(() => listedRepos(project.repos, savedOrder), [project.repos, savedOrder]);

  // DEFAULTS. The runtime picked ('' is the machine's) against the one the file names.
  const [runtime, setRuntime] = useState('');
  const [savedRuntime, setSavedRuntime] = useState('');
  // The pick the daemon holds for the owner's confirm: picking the one in effect again is then a change (it withdraws the waiting one).
  const [waitingRuntime, setWaitingRuntime] = useState<string | null>(null);
  const [adopting, setAdopting] = useState(false);
  const defaultsSave = useSave();
  const outsideAsk = useMemo(() => outsideAskFor(client, project.path), [client, project.path]);
  const whose = useMemo(
    () => ({ id: project.id, name: project.name, path: project.path, repos: project.repos, git: project.git }),
    [project.id, project.name, project.path, project.repos, project.git],
  );
  const saveRuntime = (): void =>
    defaultsSave.run(async () => {
      const written = await saveDefaultRuntime(client, project.id, runtime);
      if (written !== 'held') setSavedRuntime(runtime);
      setWaitingRuntime(written === 'held' ? runtime : null);
      saved.reload();
      return written;
    });

  // HOME PROFILE. The browser profile picked ('' is the machine's) against the one the file names; saved by this section alone.
  const fileProfile = saved.reading.phase === 'ready' ? (saved.reading.settings.browser?.homeProfile ?? '') : undefined;
  const [profile, setProfile] = useState('');
  const profileSave = useSave();
  // The file's own value is the starting point once it has been read, and again after a save lands.
  useEffect(() => {
    if (fileProfile !== undefined) setProfile(fileProfile);
  }, [fileProfile]);
  const profileFault = profileProblem(profile);
  const saveProfile = (): void => {
    profileSave.run(async () => {
      const written = await saveHomeProfile(client, project.id, profile);
      saved.reload();
      return written;
    });
  };

  // MERGING (owner, Q4). What is in force and what the file says are read as ONE round (use-merge-consent.ts), so "waiting" only ever
  // compares two answers of the same round. The radios start from what is IN FORCE and choose nothing while that is unknown; a choice
  // that waits for the owner's confirm stands BESIDE them as "Waiting for you". `choice` is only what the person clicked or just
  // saved: a read never sets it back.
  const inForce = inForceOf(consent.round);
  const waitingMerge = waitingOf(consent.round);
  const [choice, setChoice] = useState<MergeConsentSetting | null>(null);
  const merge: MergeConsentSetting | null = choice ?? inForce ?? null;
  // A choice that is what is in force, with nothing waiting, is not a click any more (a save landed, or it was clicked back).
  useEffect(() => {
    if (choice !== null && choice === inForce && waitingMerge === null) setChoice(null);
  }, [choice, inForce, waitingMerge]);
  // The choice a held save was made with, for the words under the bar.
  const [heldChoice, setHeldChoice] = useState<MergeConsentSetting | null>(null);
  // The round that was on screen when that save was held: the "no second save" guard counts only until a round READ AFTER the save is
  // there; from then on `waitingMerge` decides (a held Always dropped elsewhere can be saved again).
  const [heldAtRound, setHeldAtRound] = useState<typeof consent.round | null>(null);
  // The choice an APPLIED save sent: while what is in force is unknown (slow, or its read failed) it is the one thing known, so
  // saving it again is no change, and any other choice can still be saved.
  const [appliedChoice, setAppliedChoice] = useState<MergeConsentSetting | null>(null);
  const mergeSave = useSave();
  const resetMergeSave = mergeSave.reset;
  const mergeSaveState = mergeSave.state;
  const saveMerge = (pick: MergeConsentSetting): void =>
    mergeSave.run(async () => {
      const written = await saveMergeSetting(client, project.id, pick);
      setHeldChoice(written === 'held' ? pick : null);
      setHeldAtRound(written === 'held' ? consent.round : null);
      setAppliedChoice(written === 'held' ? null : pick);
      // Held: not in force, so the radios go back to what is. Applied: the choice is what the PUT said, and "In force now" says
      // "Checking…" (never the old value) until the round has been read again.
      setChoice(written === 'held' ? null : pick);
      reloadConsent(written !== 'held');
      saved.reload();
      return written;
    });
  // The file moved (a confirm made elsewhere, `fy`, a ferret, another device): the round is read again. The words of this page's own
  // save ("Saved", the held words) stay until the next click or save, whenever the frame arrives.
  useConfigFileChanges(client, projectSettingsPath(project.id), () => {
    reloadConsent(false);
    saved.reload();
  });

  // ARCHIVE. Cleaning merged worktrees first is Tidy's act on the rows it listed; a failed cleanup stops before anything is archived.
  const archiving = useSave();
  const archive = (clean: readonly CleanableWorktree[]): void =>
    archiving.run(async () => {
      await cleanWorktrees(client, project.id, clean);
      await archiveProject(client, project.id);
      await refresh();
    });
  const unarchive = (): void =>
    archiving.run(async () => {
      await unarchiveProject(client, project.id);
      await refresh();
    });
  const loadCleanable = useCallback(() => readCleanable(client, project.id), [client, project.id]);
  const loadRunning = useCallback(() => readRunning(client, project.id), [client, project.id]);

  // REMOVE.
  const removal = useSave();
  const remove = (request: RemoveProjectRequest): void =>
    removal.run(async () => {
      await removeProject(client, project.id, request);
      await refresh();
      onNavigate(projectsPath(daemon));
    });

  const savedRuntimeName =
    saved.reading.phase === 'ready' ? (saved.reading.settings.defaults?.runtime ?? '') : undefined;

  return (
    <main
      className="grid h-full min-h-0 content-start gap-panel overflow-y-auto p-panel"
      data-project-settings={project.id}
    >
      <div className="grid min-w-0 gap-xs border-b border-border-strong pb-panel">
        <button
          className="w-fit text-meta text-muted hover:text-fg"
          type="button"
          onClick={() => onNavigate(projectPath(daemon, project.id))}
        >
          <ArrowLeft size={14} aria-hidden="true" /> Back to {project.name}
        </button>
        <h1 className="m-0 font-display text-display font-bold tracking-display">Settings</h1>
        <ProjectSwitchHeading
          as="p"
          client={client}
          daemon={daemon}
          project={project}
          target={id => projectSettingsScreenPath(daemon, id)}
          onNavigate={onNavigate}
          className="m-0 text-ui text-muted"
        />
      </div>
      <ProposalCard client={client} projectId={project.id} onApplied={onCopiedApplied} />
      <div className="grid min-w-0 content-start gap-panel lg:grid-cols-2" data-settings-sections="">
        <div className="grid min-w-0 content-start gap-panel">
          {panel(
            'name',
            SECTION_TITLES.name,
            project.name,
            <>
              <NameSection
                value={typed}
                onChange={setTyped}
                verdict={verdict}
                onSubmit={rename}
                disabled={nameSave.state.phase === 'saving'}
              />
              <SaveBar
                section="name"
                state={nameSave.state}
                changed={verdict.changed && verdict.problem === null}
                onSave={rename}
              />
            </>,
          )}
          {panel(
            'repos',
            SECTION_TITLES.repos,
            reposLine(project.repos?.length),
            <>
              <ReposSection
                key={scans}
                read={scans === 0 && !scanOnOpen ? readSaved : readScan}
                onState={onReposState}
                outside={outsideAsk}
              />
              <Button
                variant="outline"
                className="min-h-control justify-self-start"
                disabled={reposState === 'scanning'}
                onClick={() => setScans(known => known + 1)}
                data-repos-rescan=""
              >
                Scan again
              </Button>
              <ExtraReposSection client={client} project={project} onChanged={() => void refresh()} />
              <RepoOrderSection client={client} projectId={project.id} order={repoOrder} onSaved={saved.reload} />
              <p className="m-0 text-meta text-muted">
                To clone another repo into this project, use Repositories on the project page.
              </p>
            </>,
          )}
          {panel(
            'github',
            SECTION_TITLES.github,
            githubSummary(project.accounts?.length),
            <GithubPanel
              key={project.id}
              client={client}
              project={project}
              connectAccount={connectAccount}
              onLinked={() => void refresh()}
            />,
          )}
        </div>
        <div className="grid min-w-0 content-start gap-panel">
          {panel(
            'defaults',
            SECTION_TITLES.defaults,
            defaultsSummary(savedRuntimeName),
            <>
              <DefaultsSection
                client={client}
                project={whose}
                daemon={daemon}
                value={runtime}
                onChange={setRuntime}
                onLoaded={setSavedRuntime}
                onBusy={setAdopting}
              />
              <SaveBar
                section="defaults"
                state={defaultsSave.state}
                changed={runtime !== (waitingRuntime ?? savedRuntime)}
                blocked={adopting}
                onSave={saveRuntime}
              />
            </>,
          )}
          {panel(
            'browser',
            SECTION_TITLES.browser,
            homeProfileSummary(fileProfile),
            <>
              <HomeProfileSection
                client={client}
                value={profile}
                onChange={setProfile}
                disabled={fileProfile === undefined || profileSave.state.phase === 'saving'}
              />
              <SaveBar
                section="browser"
                state={profileSave.state}
                changed={fileProfile !== undefined && profile.trim() !== fileProfile && profileFault === null}
                onSave={saveProfile}
              />
            </>,
          )}
          {panel(
            'merging',
            SECTION_TITLES.merging,
            mergeSummary(inForce),
            <>
              <MergingSection
                value={merge}
                onChange={pick => {
                  setChoice(pick);
                  if (pick !== heldChoice) setHeldChoice(null);
                  if (mergeSaveState.phase !== 'saving') resetMergeSave();
                }}
                round={consent.round}
                waiting={waitingMerge}
                inForce={inForce}
                onKeep={() => {
                  if (inForce !== undefined) saveMerge(inForce);
                }}
                disabled={mergeSaveState.phase === 'saving'}
              />
              <SaveBar
                section="merging"
                state={mergeSaveState}
                heldNote={heldWords(heldChoice ?? merge ?? 'ask')}
                changed={
                  choice !== null &&
                  choice !== waitingMerge &&
                  !(heldChoice !== null && consent.round === heldAtRound && choice === heldChoice) &&
                  // Saved here while what is in force could not be read: the false "Saved" goes by itself once the file says something else
                  // THAT IS IN FORCE. A file that only WAITS (`pending`) says what is not in force: it changes nothing here.
                  !(
                    inForce === undefined &&
                    choice === appliedChoice &&
                    (consent.round.phase === 'reading' ||
                      consent.round.file?.pending === true ||
                      (consent.round.file?.merge ?? choice) === choice)
                  ) &&
                  (inForce === undefined || choice !== inForce || waitingMerge !== null)
                }
                onSave={() => (merge === null ? undefined : saveMerge(merge))}
              />
            </>,
          )}
          {loopsOffered &&
            panel(
              'loops',
              DOMAIN_FILES.loops.title,
              DOMAIN_FILES.loops.blurb,
              <LoopsFilePanel client={client} projectId={project.id} reloadKey={appliedCopies} />,
            )}
          {toolsOffered &&
            panel(
              'tools',
              DOMAIN_FILES.tools.title,
              DOMAIN_FILES.tools.blurb,
              <ToolsFilePanel client={client} projectId={project.id} reloadKey={appliedCopies} />,
            )}
          {pullsOffered &&
            panel(
              'pulls',
              DOMAIN_FILES.pulls.title,
              DOMAIN_FILES.pulls.blurb,
              <PullsFilePanel
                client={client}
                daemon={daemon}
                projectId={project.id}
                onNavigate={onNavigate}
                reloadKey={appliedCopies}
              />,
            )}
          {boardOffered &&
            panel(
              'board',
              DOMAIN_FILES.board.title,
              DOMAIN_FILES.board.blurb,
              <BoardFilePanel client={client} projectId={project.id} />,
            )}
          <p className="m-0 text-meta text-muted" data-domain-files-gap="">
            {NO_PROJECT_FILE_LINE} {MCP_LINE}
          </p>
          {panel(
            'copy',
            SECTION_TITLES.copy,
            COPY_SECTION_SUMMARY,
            <CopySettingsSection client={client} daemon={daemon} project={project} />,
          )}
          {panel(
            'archive',
            SECTION_TITLES.archive,
            project.archivedAt === undefined ? 'Hide this project' : 'Archived',
            <ArchiveSection
              name={project.name}
              archivedAt={project.archivedAt}
              state={archiving.state}
              loadCleanable={loadCleanable}
              loadRunning={loadRunning}
              onArchive={archive}
              onUnarchive={unarchive}
            />,
          )}
          {panel(
            'remove',
            SECTION_TITLES.remove,
            'Forget this project',
            <RemoveSection
              name={project.name}
              state={removal.state}
              loadPreview={() => readRemovalPreview(client, project.id)}
              onRemove={remove}
            />,
          )}
        </div>
      </div>
    </main>
  );
}

/**
 * CREATE A PROJECT: Where → Name → Repos → GitHub → Defaults → Done, as a real stepper (`StepPageFrame`, one page per step) in
 * a sheet on a desktop and a full page on a phone. A project that already exists joins at Repos (`existing`).
 *
 * The folder is registered when the name step is confirmed; everything after that works on a project that already exists,
 * so leaving at any step leaves a real, usable project and never half of one. There is no Back past the registration.
 * GitHub is one step (the person picks the project's account by hand) and is skippable.
 *
 * The registration itself is the page's (`onRegister`, with its status): the page fences a write to the daemon it was
 * issued against, and this flow does not reimplement that. The flow advances when the page reports the project registered.
 */
import { InstantSchema } from '@ferretry/std';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ProjectRef,
  ProjectRepo,
  ProjectRegistration,
  ProjectsConnectAccount,
  RegisterProjectRequest,
  RestoreChoice,
  FolderReposAnswer,
} from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { saveProjectSettings } from '../../lib/settings-api.ts';
import type { ProjectRegistrationStatus } from '../../lib/registration-model.ts';
import type { ScanProgress } from '../project-setup/repos-model.ts';
import { readRepos } from '../project-setup/read-repos.ts';
import { CreateSheet } from './create-sheet.tsx';
import {
  CREATE_STEPS,
  type CreateDraft,
  type CreateStep,
  createProgress,
  createVerdict,
  emptyCreateDraft,
  firstStep,
} from './create-project-model.ts';
import { DefaultsStep } from './defaults-step.tsx';
import { DoneStep } from './done-step.tsx';
import { setProjectAccounts } from './accounts-api.ts';
import { reasonOf } from '../../lib/client.ts';
import { FolderStep } from './folder-step.tsx';
import { FolderMakeStep } from '../folder-repos/folder-make-step.tsx';
import { GithubStep } from './github-step.tsx';
import { NameStep } from './name-step.tsx';
import { ReposStep } from './repos-step.tsx';
import { useGitAccounts } from './use-git-accounts.ts';

export interface CreateProjectFlowProps {
  readonly client: ProjectsClient;
  /** Git accounts' connect card, when this machine has it (the page reads the hook). */
  readonly connectAccount?: ProjectsConnectAccount;
  readonly status: ProjectRegistrationStatus | null;
  /** Sends the registration; `false` is a refusal (the status says why). */
  readonly onRegister: (request: RegisterProjectRequest) => Promise<boolean>;
  readonly onClose: () => void;
  /** The daemon the project is on: "Start a ferret here" and the machine-settings link need it. */
  readonly daemon?: string;
  readonly projectHref?: (projectId: string) => string;
  readonly onNavigate?: (to: string) => void;
  /** Which way the first page starts: an existing folder, or a repository to clone. */
  readonly initialSource?: CreateDraft['source'];
  /** A project that already exists (made without the wizard): the steps start at Repos for it. */
  readonly existing?: ProjectRegistration;
}

export function CreateProjectFlow({
  client,
  connectAccount,
  status,
  onRegister,
  onClose,
  daemon,
  projectHref,
  onNavigate,
  initialSource = 'folder',
  existing,
}: CreateProjectFlowProps) {
  const [step, setStep] = useState<CreateStep>(firstStep(existing !== undefined));
  // "Make this folder a project?": the page after Where → Next for a folder that is there already (a clone goes on to Name).
  const [making, setMaking] = useState(false);
  // The account shown on the make page (what the press links), the link under way, and why it failed (the project stands).
  const [makeAccount, setMakeAccount] = useState<string | undefined>(undefined);
  const madeRequest = useRef<RegisterProjectRequest | null>(null);
  // What the make page showed when it was pressed: kept for the way back after a failed link (nothing is read anew, the account stays).
  const [shown, setShown] = useState<{ answer: FolderReposAnswer; account: string | undefined } | undefined>(undefined);
  const [linking, setLinking] = useState(false);
  const [linkProblem, setLinkProblem] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState<CreateDraft>({ ...emptyCreateDraft, source: initialSource });
  const [registering, setRegistering] = useState<RegisterProjectRequest | null>(null);
  const [project, setProject] = useState<ProjectRegistration | null>(existing ?? null);
  // What the Repos step found: the GitHub step reads from it whether any repo is on GitHub.
  const [found, setFound] = useState<readonly ProjectRepo[]>([]);
  // Defaults: the runtime picked ('' is the machine's), the one the project's file names, and the worktrees adopted.
  const [runtime, setRuntime] = useState('');
  // The name the picked runtime was shown by (the stored name is what is saved and sent).
  const [runtimeName, setRuntimeName] = useState('');
  const [savedRuntime, setSavedRuntime] = useState('');
  const [adopted, setAdopted] = useState(0);
  const [linked, setLinked] = useState<readonly string[]>([]);
  const accounts = useGitAccounts(client);
  const progress = createProgress(step, CREATE_STEPS);

  /** Links the project to the account shown; only a link that worked moves on. A failed link keeps the project and says so. */
  const link = useCallback(
    async (made: ProjectRegistration, account: string): Promise<void> => {
      setLinking(true);
      setLinkProblem(undefined);
      try {
        await setProjectAccounts(client, made.id, [account]);
        setLinked([account]);
        setMaking(false);
        setStep('repos');
      } catch (cause) {
        // The project stands: the make page shows it and offers the link again (or going on without), wherever the person was.
        setLinkProblem(reasonOf(cause));
        setMaking(true);
        setStep('where');
      } finally {
        setLinking(false);
      }
    },
    [client],
  );

  // The page reports the registration; this flow moves on only for the request it sent.
  useEffect(() => {
    if (registering === null || status?.phase !== 'registered' || status.request !== registering) return;
    setProject(status.project);
    setRegistering(null);
    if (makeAccount !== undefined) {
      void link(status.project, makeAccount);
      return;
    }
    setMaking(false);
    setStep('repos');
  }, [registering, status, makeAccount, link]);

  // Refused FOR THE REQUEST THE MAKE PAGE SENT (the whole home, a deleted project, a folder inside another): the Name page carries those warnings and offers.
  // An answer the page abandoned (a re-paired client) is not a refusal: the make page stays, with the draft.
  useEffect(() => {
    if (!making || status?.phase !== 'refused' || status.request !== madeRequest.current) return;
    madeRequest.current = null;
    setRegistering(null);
    setMaking(false);
    setStep('name');
  }, [making, status]);

  const read = useCallback(
    (onProgress: (progress: ScanProgress) => void) =>
      readRepos(client, project?.id ?? '', onProgress).then(answer => {
        setFound(answer.repos);
        return answer;
      }),
    [client, project?.id],
  );
  const openInstead = (other: Pick<ProjectRef, 'id'>): void => {
    const href = projectHref?.(other.id);
    if (href !== undefined) onNavigate?.(href);
    onClose();
  };

  // Reaching Done is the setup being finished: the project's settings file says so, which is what takes the "finish setting up"
  // banner away. Bookkeeping, not part of the person's work: a daemon that refuses it leaves the banner, and the project is as usable.
  const finished = step === 'done' ? project?.id : undefined;
  useEffect(() => {
    if (finished === undefined) return;
    const completedAt = InstantSchema.parse(new Date().toISOString());
    saveProjectSettings(client, finished, settings => ({
      ...settings,
      setup: { ...settings.setup, completedAt },
    })).catch(() => undefined);
  }, [client, finished]);

  const create = (confirmHome = false, restore?: RestoreChoice): void => {
    // A registration or the link after it is under way: a second press registers nothing again.
    if (registering !== null || linking) return;
    const { request: drafted } = createVerdict(draft);
    if (drafted === null) return;
    // "Use my home folder anyway" is the person's word, sent only with the request for the folder they were warned about.
    // "Bring back the board" or "Start fresh" is the answer to the daemon's offer, sent with the same request it was made for.
    const confirmed: RegisterProjectRequest =
      confirmHome && drafted.kind === 'existing-folder' ? { ...drafted, confirmHome: true } : drafted;
    const request: RegisterProjectRequest = restore === undefined ? confirmed : { ...confirmed, restore };
    setRegistering(request);
    if (making) madeRequest.current = request;
    void onRegister(request).then(accepted => {
      if (!accepted) setRegistering(null);
    });
  };

  return (
    <CreateSheet onClose={onClose}>
      <div data-create-project={step} className="flex min-h-0 flex-1 flex-col [&>.fy-spf]:flex-1">
        {step === 'where' && making && draft.folder !== null && (
          <FolderMakeStep
            client={client}
            folder={draft.folder}
            progress={progress}
            onBack={() => {
              setMakeAccount(undefined);
              setShown(undefined);
              setMaking(false);
            }}
            onMake={(account, answer) => {
              setShown({ answer, account });
              setMakeAccount(account);
              create();
            }}
            onRelink={account => project !== null && void link(project, account)}
            onSkipLink={() => {
              setLinkProblem(undefined);
              setMakeAccount(undefined);
              setMaking(false);
              setStep('repos');
            }}
            busy={registering !== null || linking}
            linkProblem={linkProblem}
            kept={linkProblem === undefined ? undefined : shown}
            onOpenProject={id => openInstead({ id })}
          />
        )}
        {step === 'where' && !making && (
          <FolderStep
            client={client}
            draft={draft}
            progress={progress}
            onDraftChange={setDraft}
            onNext={() => {
              setMakeAccount(undefined);
              if (draft.source === 'folder') setMaking(true);
              else setStep('name');
            }}
          />
        )}
        {step === 'name' && (
          <NameStep
            draft={draft}
            progress={progress}
            onDraftChange={setDraft}
            status={status}
            onBack={() => {
              setMakeAccount(undefined);
              setStep('where');
            }}
            onCreate={create}
            onOpenInstead={openInstead}
          />
        )}
        {step === 'repos' && project !== null && (
          <ReposStep
            name={project.name}
            progress={progress}
            read={read}
            {...(project.contains === undefined ? {} : { contains: project.contains })}
            onNext={() => setStep('github')}
          />
        )}
        {step === 'github' && project !== null && (
          <GithubStep
            client={client}
            connectAccount={connectAccount}
            project={project}
            repos={found}
            progress={progress}
            accounts={accounts}
            onLinked={ids => {
              setLinked(ids);
              accounts.reload();
            }}
            onNext={() => setStep('defaults')}
          />
        )}
        {step === 'defaults' && project !== null && (
          <DefaultsStep
            client={client}
            project={project}
            {...(daemon === undefined ? {} : { daemon })}
            progress={progress}
            runtime={runtime}
            onRuntimeChange={setRuntime}
            onRuntimeName={setRuntimeName}
            saved={savedRuntime}
            onLoaded={setSavedRuntime}
            onAdopted={setAdopted}
            onNext={() => setStep('done')}
          />
        )}
        {step === 'done' && project !== null && (
          <DoneStep
            project={{ ...project, accounts: linked.length > 0 ? [...linked] : project.accounts }}
            progress={progress}
            accounts={accounts}
            {...(daemon === undefined ? {} : { daemon })}
            runtime={runtime}
            {...(runtimeName === '' ? {} : { runtimeName })}
            adopted={adopted}
            {...(projectHref === undefined ? {} : { projectHref })}
            {...(onNavigate === undefined ? {} : { onNavigate })}
            onClose={onClose}
          />
        )}
      </div>
    </CreateSheet>
  );
}

/**
 * CREATE A PROJECT: Where → Name → Repos → GitHub → Defaults → Done, as a real stepper (`StepPageFrame`, one page per step) in
 * a sheet on a desktop and a full page on a phone. A project that already exists joins at Repos (`existing`).
 *
 * The folder is registered when the name step is confirmed; everything after that works on a project that already exists,
 * so leaving at any step leaves a real, usable project and never half of one. There is no Back past the registration.
 * GitHub is one step with two pages (accounts, then push keys); both are skippable.
 *
 * The registration itself is the page's (`onRegister`, with its status): the page fences a write to the daemon it was
 * issued against, and this flow does not reimplement that. The flow advances when the page reports the project registered.
 */
import { InstantSchema } from '@ferretry/std';
import { useCallback, useEffect, useState } from 'react';
import type {
  ProjectRef,
  ProjectRegistration,
  ProjectsConnectAccount,
  RegisterProjectRequest,
} from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { saveProjectSettings } from '../../lib/settings-api.ts';
import type { ProjectRegistrationStatus } from '../../lib/registration-model.ts';
import type { ScanProgress } from '../project-setup/repos-model.ts';
import { readRepos } from '../project-setup/read-repos.ts';
import { AccountsStep } from './accounts-step.tsx';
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
import { FolderStep } from './folder-step.tsx';
import { KeysStep } from './keys-step.tsx';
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
  // GitHub is one step with two pages: who the project pushes as, then the keys that need.
  const [github, setGithub] = useState<'accounts' | 'keys'>('accounts');
  const [draft, setDraft] = useState<CreateDraft>({ ...emptyCreateDraft, source: initialSource });
  const [registering, setRegistering] = useState<RegisterProjectRequest | null>(null);
  const [project, setProject] = useState<ProjectRegistration | null>(existing ?? null);
  const [selected, setSelected] = useState<readonly string[]>([]);
  // Defaults: the runtime picked ('' is the machine's), the one the project's file names, and the worktrees adopted.
  const [runtime, setRuntime] = useState('');
  const [savedRuntime, setSavedRuntime] = useState('');
  const [adopted, setAdopted] = useState(0);
  const [linked, setLinked] = useState<readonly string[]>([]);
  const accounts = useGitAccounts(client);
  const progress = createProgress(step, CREATE_STEPS);

  // The page reports the registration; this flow moves on only for the request it sent.
  useEffect(() => {
    if (registering === null || status?.phase !== 'registered' || status.request !== registering) return;
    setProject(status.project);
    setRegistering(null);
    setStep('repos');
  }, [registering, status]);

  const read = useCallback(
    (onProgress: (progress: ScanProgress) => void) => readRepos(client, project?.id ?? '', onProgress),
    [client, project?.id],
  );
  const openInstead = (other: ProjectRef): void => {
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

  const create = (): void => {
    const { request } = createVerdict(draft);
    if (request === null) return;
    setRegistering(request);
    void onRegister(request).then(accepted => {
      if (!accepted) setRegistering(null);
    });
  };

  return (
    <CreateSheet onClose={onClose}>
      <div data-create-project={step} className="flex min-h-0 flex-1 flex-col [&>.fy-spf]:flex-1">
        {step === 'where' && (
          <FolderStep
            client={client}
            draft={draft}
            progress={progress}
            onDraftChange={setDraft}
            onNext={() => setStep('name')}
          />
        )}
        {step === 'name' && (
          <NameStep
            draft={draft}
            progress={progress}
            onDraftChange={setDraft}
            status={status}
            onBack={() => setStep('where')}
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
        {step === 'github' && project !== null && github === 'accounts' && (
          <AccountsStep
            client={client}
            connectAccount={connectAccount}
            projectId={project.id}
            progress={progress}
            accounts={accounts}
            selected={selected}
            onSelectedChange={setSelected}
            onLinked={ids => {
              setLinked(ids);
              accounts.reload();
              setGithub('keys');
            }}
            onSkip={() => setStep('defaults')}
          />
        )}
        {step === 'github' && github === 'keys' && (
          <KeysStep
            client={client}
            progress={progress}
            accounts={accounts}
            linked={linked}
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

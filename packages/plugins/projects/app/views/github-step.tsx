/**
 * THE SETUP FLOW'S "CONNECT GITHUB" PAGE (`projects.github`, a device page BEFORE "Your first ferret"): the SAME
 * "Connect a GitHub account" card the Create-a-project flow and the Git accounts tab draw (`projects.connect-account`: the
 * consent words, the code to type at GitHub, the quiet polls, the passkey press), not a copy and not a second sign-in. The
 * flow draws the title, the footer ("Skip for now" is its Later button) and the loading cover; this page draws only the body.
 *
 * - It shows the accounts already connected (logins only: a token never reaches a browser) and the card to add another.
 * - A machine that wants the passkey before it LISTS the accounts never walls the page: the card to connect is always
 *   there, and the list is one quiet "confirm" button below it.
 * - Several accounts can be connected one after the other. No account is linked to a project here: there is none yet, and the first
 *   project (New project, Your first ferret) offers the connected accounts, picked by hand and never ticked for the person.
 * - No GitHub account at all: a link to GitHub's own sign-up; Ferretry never makes an account.
 * - Git accounts off on this machine: the page says so and the way out is still "Skip for now".
 */
import { daemonOfClient, useAppHook } from '@ferretry/app';
import { ConfirmToSee, ExternalLink } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  isProjectsConnectAccount,
  PROJECTS_CONNECT_ACCOUNT_HOOK,
  type ProjectsConnectAccount,
} from '../../contract/index.ts';
import { ConnectCard } from '../features/create-project/connect-card.tsx';
import { useGitAccounts } from '../features/create-project/use-git-accounts.ts';
import type { ProjectsClient } from '../lib/client.ts';
import { GITHUB_SIGNUP_URL } from '../features/project-setup/github-model.ts';

export interface GithubStepProps {
  readonly step: StepHost | undefined;
  readonly client: ProjectsClient;
  /** Git accounts' connect card, when this machine has it. */
  readonly connectAccount: ProjectsConnectAccount | undefined;
}

export function GithubStep({ step, client, connectAccount }: GithubStepProps) {
  const accounts = useGitAccounts(client);
  const host = useRef(step);
  host.current = step;
  // Accounts connected on this page, for the words below when the machine will not list them without the passkey.
  const [justConnected, setJustConnected] = useState(0);

  // The page is drawn once the first read has answered either way: a refusal or a failure never holds the cover.
  const answered = accounts.accounts !== null || accounts.error !== null;
  useEffect(() => {
    if (answered) host.current?.ready();
  }, [answered]);

  // With nothing connected there is nothing for Next to answer: the footer's one exit is "Skip for now" (it returns when one is).
  const nothingConnected = answered && (accounts.accounts ?? []).length === 0 && justConnected === 0;
  useEffect(() => {
    if (!nothingConnected) return;
    const held = host.current;
    held?.holdNext?.(true);
    return () => held?.holdNext?.(false);
  }, [nothingConnected]);

  const connected = (): void => {
    setJustConnected(count => count + 1);
    accounts.reload();
  };
  const rows = accounts.accounts ?? [];
  return (
    <div className="grid gap-md" data-projects-step="github">
      <p className="m-0 text-ui text-muted">
        Ferrets push and sign commits as a GitHub account. Connect one or several here, or skip and do it later from
        Settings or a project&apos;s own page.
      </p>
      {rows.length > 0 ? (
        <div className="grid gap-xs" data-github-accounts="">
          <p className="m-0 text-meta text-muted">Connected accounts</p>
          <ul className="m-0 grid list-none divide-y divide-border-soft p-0" aria-label="Connected GitHub accounts">
            {rows.map(account => (
              <li key={account.id} data-github-account={account.id}>
                <span className="flex min-h-control items-center text-ui">@{account.login}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : accounts.accounts !== null ? (
        <p className="m-0 text-meta text-faint" data-github-empty="">
          No GitHub account is connected on this machine yet.
        </p>
      ) : null}
      <p className="m-0 text-meta text-muted" data-github-signup="">
        No GitHub account at all?{' '}
        <ExternalLink href={GITHUB_SIGNUP_URL} className="text-accent underline">
          Create one on GitHub
        </ExternalLink>
        , then come back and connect it.
      </p>
      <ConnectCard provided={connectAccount} connected={rows.length || justConnected} onConnected={connected} />
      {accounts.stepUp ? (
        <div data-github-step-up="">
          <ConfirmToSee
            line={
              justConnected > 0
                ? 'Connected. This machine wants your passkey before it lists its GitHub accounts.'
                : 'Connected one before? This machine wants your passkey before it lists its GitHub accounts.'
            }
            onConfirm={accounts.confirm}
          />
        </div>
      ) : (
        accounts.error !== null && (
          <p className="m-0 flex items-start gap-xs text-meta text-warn" role="status" data-github-error="">
            <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
            Could not read the connected accounts: {accounts.error}
          </p>
        )
      )}
    </div>
  );
}

/** The panel Projects places in `onboarding.step` for `projects.github`: this machine's connect card is read here. */
export function createGithubStep(client: PluginClient): AppComponent<PanelProps> {
  const daemon = daemonOfClient(client);
  return function GithubStepPanel(props: PanelProps) {
    const provided = useAppHook(daemon ?? '', PROJECTS_CONNECT_ACCOUNT_HOOK);
    return (
      <GithubStep
        step={props.step}
        client={client}
        connectAccount={isProjectsConnectAccount(provided) ? provided : undefined}
      />
    );
  };
}

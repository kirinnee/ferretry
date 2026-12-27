/**
 * THE SETUP FLOW'S "CONNECT GITHUB" PAGE (`projects.github`, a device page BEFORE "Your first ferret"): the SAME
 * "Connect a GitHub account" card the Create-a-project flow and the Git accounts tab draw (`projects.connect-account`: the
 * consent words, the code to type at GitHub, the quiet polls, the passkey press), not a copy and not a second sign-in. The
 * flow draws the title, the footer ("Skip for now" is its Later button) and the loading cover; this page draws only the body.
 *
 * - It shows the accounts already connected (logins only: a token never reaches a browser) as the same rows New project picks from, and the card to add another.
 * - A machine that wants the passkey before it LISTS the accounts never walls the page: the card to connect is always
 *   there, and the list is one quiet "confirm" button below it.
 * - Several accounts can be connected one after the other. No account is linked to a project here: there is none yet, and the first
 *   project made by New project offers the connected accounts, picked by hand and never ticked for the person. The first
 *   ferret's own project links no account: it is picked on the project's page.
 * - No GitHub account at all: the card itself links to GitHub's own sign-up.
 * - Git accounts off on this machine: the page says so and the way out is still "Skip for now".
 */
import { daemonOfClient, useAppHook } from '@ferretry/app';
import { ConfirmToSee } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { Check, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  isProjectsConnectAccount,
  PROJECTS_CONNECT_ACCOUNT_HOOK,
  type ProjectsConnectAccount,
} from '../../contract/index.ts';
import { ConnectCard } from '../features/create-project/connect-card.tsx';
import { accountOption } from '../features/project-setup/sections/github-section.tsx';
import { useGitAccounts } from '../features/create-project/use-git-accounts.ts';
import type { ProjectsClient } from '../lib/client.ts';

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
  // A computer that already lists accounts, on a visit where none was connected here: the page passes itself over, before it draws.
  // A list that wants the passkey or a failed read draws the page as it is; whoever connected one here (kept in the step's memory,
  // so Back brings the page back) keeps seeing it.
  const passes =
    accounts.accounts !== null &&
    accounts.accounts.length > 0 &&
    justConnected === 0 &&
    step?.segment.connectedHere !== true;
  useEffect(() => {
    if (!answered) return;
    if (passes) host.current?.notNeeded();
    else host.current?.ready();
  }, [answered, passes]);

  // With nothing connected there is nothing for Next to answer: the footer's one exit is "Skip for now" (it returns when one is).
  const nothingConnected = answered && (accounts.accounts ?? []).length === 0 && justConnected === 0;
  useEffect(() => {
    if (!nothingConnected) return;
    const held = host.current;
    held?.holdNext?.(true);
    return () => held?.holdNext?.(false);
  }, [nothingConnected]);

  const connected = (): void => {
    host.current?.remember({ connectedHere: true });
    setJustConnected(count => count + 1);
    accounts.reload();
  };
  const rows = accounts.accounts ?? [];
  return (
    <div className="grid gap-md" data-projects-step="github">
      <p className="m-0 text-ui text-muted">
        Ferrets push and sign commits as a GitHub account. Connect one or several, or skip it. You pick one for each
        project, on the project&apos;s page.
      </p>
      {rows.length > 0 ? (
        // The look of New project's account row (letter, name, tick), drawn as a plain list item: nothing here is a control, a screen
        // reader hears a list of accounts, and a press changes nothing because there is nothing to press.
        <div className="fy-cl" data-choice-list="" data-mode="static" data-github-accounts="">
          <div className="fy-cl__groups">
            <div className="fy-cl__group">
              <ul className="fy-cl__list m-0 list-none p-0" aria-label="Connected GitHub accounts">
                {rows.map(account => {
                  const option = accountOption(account);
                  return (
                    <li className="fy-cl__item" key={account.id} data-github-account={account.id}>
                      <div className="fy-cl__row" data-selected="true" style={{ cursor: 'default' }}>
                        <span className="fy-cl__icon" aria-hidden="true">
                          {option.icon}
                        </span>
                        <span className="fy-cl__text">
                          <span className="fy-cl__head-line">
                            <span className="fy-cl__title">{option.title}</span>
                          </span>
                          <span className="fy-cl__value" style={{ color: 'var(--muted)' }}>
                            {option.value}
                          </span>
                        </span>
                        <span className="fy-cl__tick" aria-hidden="true">
                          <Check size={14} strokeWidth={3} />
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </div>
      ) : accounts.accounts !== null ? (
        <p className="m-0 text-meta text-faint" data-github-empty="">
          No GitHub account is connected on this machine yet.
        </p>
      ) : null}
      <div className={rows.length > 0 ? 'mt-3' : undefined} data-github-connect="">
        <ConnectCard provided={connectAccount} connected={rows.length || justConnected} onConnected={connected} />
      </div>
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

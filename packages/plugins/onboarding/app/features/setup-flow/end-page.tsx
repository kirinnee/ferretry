/**
 * THE LAST PAGE: a real ending, not a box. The ferret on the frame's ledge cheers when everything is done (and thinks while
 * the machine is still being read). The body is the two borderless checklists (this machine, this device;
 * `setup-summary.tsx`), then the way on:
 * ONE primary button (the footer's "Open this machine") and the two ways to start work as secondary buttons, all three
 * ONE width (`end-page.css`): a project, or a conversation without one. Those two buttons and the sentence about working
 * projectless are the Home card's (`../stepper/project-action.ts`), so the words never differ between the two places.
 * Either one missing (its plugin is paused) leaves the other; both missing leaves just the way to the machine's Home.
 */
import { daemonHomeHref, daemonSettingsHref, StepPageFrame, useOptionalRouter, useScreenHref } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { PAST_CONVERSATIONS_LINE } from '@ferretry/plugin-runtimes/contract';

import './end-page.css';
import type { Unsaved } from './use-setup-flow.ts';
import { type ReactNode, useMemo } from 'react';
import type { SummaryStep } from '../../views/steps-screen.tsx';
import type { RuntimesRead } from './runtimes-made.ts';
import type { StandingRow } from '../permissions/permissions-model.ts';
import { DefaultsSummary } from './defaults-summary.tsx';
import { leftToFinish, SetupSummary } from './setup-summary.tsx';
import { RouterLink } from '../../views/steps-screen.tsx';
import { addProjectHref, continueConversationHref, projectAction } from '../stepper/project-action.ts';

/** The step whose page is an offer on this page rather than a default (`projects.github`: an account is the person's to connect). */
const GITHUB_OFFER = 'projects.github';

/** "Connect GitHub": an offer, never applied for the person. It goes to the one place accounts are connected. */
function GithubOffer({ daemon }: { readonly daemon: string }): ReactNode {
  return (
    <section className="fy-end__start" data-flow-end-offer="github" aria-label="Offer">
      <h2 className="fy-end__heading">Connect GitHub</h2>
      <p className="fy-end__note">Optional. Lets your ferrets open pull requests and read private repositories.</p>
      <RouterLink href={daemonSettingsHref(daemon, 'git-accounts', 'accounts')} data-flow-end-offer-link="github">
        Connect GitHub ›
      </RouterLink>
    </section>
  );
}

export function EndPage({
  daemon,
  opens,
  onBack,
  summary,
  unsaved = [],
  runtimesRead = 'made',
  onRetry,
  offers = [],
  permissionsStanding,
  optionalTools,
  lateInstalls,
  onTakeOver,
}: {
  readonly daemon: string;
  /** Where project setup left the person (the project it registered): the way on is then "Open <project>", not a second project button. */
  readonly opens?: { readonly label: string; readonly href: string } | undefined;
  readonly onBack: (() => void) | undefined;
  readonly summary: readonly SummaryStep[];
  /** Answers the machine did not take: each is named, with its own Try again. */
  readonly unsaved?: readonly Unsaved[];
  readonly onRetry?: (key: string) => void;
  /** The offers this page makes, by step key (`projects.github`): a card each, drawn after the summary. */
  readonly offers?: readonly string[];
  /** Where the machine's runtime check stands: until it has answered (or when it could not), the heading claims nothing. */
  readonly runtimesRead?: RuntimesRead;
  /** What the permission files say now, when the Permissions question was left unanswered (read by the flow, never assumed). */
  readonly permissionsStanding?: StandingRow | undefined;
  /** The one line about optional tools this machine lacks (read by the flow; absent when none is missing or the read failed). */
  readonly optionalTools?: string | undefined;
  /** What to do for a tool that was still installing when the person went on (see `late-install.ts`). */
  readonly lateInstalls?: string | undefined;
  /** A Change link of a default's row was followed. */
  readonly onTakeOver?: (key: string) => void;
}): ReactNode {
  const router = useOptionalRouter();
  const screenHref = useScreenHref();
  const action = useMemo(() => {
    const go = (href: string | undefined) => (href === undefined ? undefined : () => router?.navigate(href));
    const projects = screenHref(daemon, 'projects', 'projects');
    return projectAction(
      opens === undefined ? go(projects === undefined ? undefined : addProjectHref(projects)) : undefined,
      go(continueConversationHref(screenHref, daemon)),
    );
  }, [daemon, opens, router, screenHref]);
  const left = useMemo(() => leftToFinish(summary), [summary]);
  // The runtime check decides "ready": while it is out (steps pending) or when it failed, the page says only that it is done.
  const failedRead = runtimesRead === 'unread' && summary.some(step => step.plugin === 'runtimes');
  const unsure = summary.some(step => step.state === 'pending') || failedRead;
  const heading = unsure
    ? { title: 'Done', line: failedRead ? "Could not check this machine's runtimes." : 'Checking this machine…' }
    : left.length === 0
      ? { title: "You're set.", line: 'Your machine is ready.' }
      : { title: 'Setup is partly done', line: `Still to finish: ${left.join(', ')}.` };
  const home = (): void => router?.navigate(opens?.href ?? daemonHomeHref(daemon));
  return (
    <StepPageFrame
      title={heading.title}
      line={heading.line}
      pose={unsure ? 'think' : left.length === 0 ? 'cheer' : 'sit'}
      {...(onBack === undefined ? {} : { back: { onClick: onBack } })}
      next={{ label: opens?.label ?? 'Open this machine', onClick: home }}
    >
      <div className="fy-end" data-flow-end="">
        {unsaved.length === 0 ? null : (
          <div className="fy-sf-unsaved fy-sf-unsaved--end" data-flow-unsaved="">
            <p role="alert" className="fy-sf-note">
              {unsaved.length === 1 ? 'This answer was not saved:' : `${unsaved.length} answers were not saved:`}
            </p>
            <ul className="fy-sf-unsaved__list">
              {unsaved.map(item => (
                <li key={item.step.key} data-flow-unsaved-step={item.step.key}>
                  <span>{item.step.title}</span>
                  <Button size="sm" onClick={() => onRetry?.(item.step.key)} data-flow-retry-save={item.step.key}>
                    Try again
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <SetupSummary daemon={daemon} steps={summary} />
        <p className="fy-end__note" data-flow-end-conversations="">
          {PAST_CONVERSATIONS_LINE}
        </p>
        <DefaultsSummary daemon={daemon} steps={summary} standing={permissionsStanding} onTakeOver={onTakeOver} />
        {lateInstalls === undefined ? null : (
          <p className="fy-end__note" role="status" data-flow-end-late-installs="">
            {lateInstalls}
          </p>
        )}
        {optionalTools === undefined ? null : (
          <p className="fy-end__note" data-flow-end-optional-tools="">
            {commandInCode(optionalTools)}
          </p>
        )}
        {offers.includes(GITHUB_OFFER) ? <GithubOffer daemon={daemon} /> : null}
        {action === undefined ? null : (
          <section className="fy-end__start" data-flow-end-start="" aria-label="Start with">
            <div className="fy-end__actions">
              <Button onClick={action.run} data-flow-end-project="">
                {action.label}
              </Button>
              {action.alternative === undefined ? null : (
                <Button onClick={action.alternative.run} data-flow-end-alternative="">
                  {action.alternative.label}
                </Button>
              )}
            </div>
            {action.note === undefined ? null : (
              <details className="fy-end__more" data-flow-end-note="">
                <summary>Without a project?</summary>
                <p className="fy-end__note">{action.note}</p>
              </details>
            )}
          </section>
        )}
      </div>
    </StepPageFrame>
  );
}

/** A sentence that names `fy onboard --check`: the command is set in code, as every other page sets a command, and never broken across lines. */
const COMMAND = 'fy onboard --check';
function commandInCode(text: string): ReactNode {
  const at = text.indexOf(COMMAND);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <code className="whitespace-nowrap" data-flow-end-command="">
        {COMMAND}
      </code>
      {text.slice(at + COMMAND.length)}
    </>
  );
}

/**
 * THE LAST PAGE: a real ending, not a box. The ferret on the frame's ledge cheers when everything is done (and thinks while
 * the machine is still being read). The body is the two borderless checklists (this machine, this device;
 * `setup-summary.tsx`), then the way on:
 * ONE primary button (the footer's "Open this machine") and the two ways to start work as secondary buttons, all three
 * ONE width (`end-page.css`): a project, or a conversation without one. Those two buttons and the sentence about working
 * projectless are the Home card's (`../stepper/project-action.ts`), so the words never differ between the two places.
 * Either one missing (its plugin is paused) leaves the other; both missing leaves just the way to the machine's Home.
 * ONE plain line, with no question and no switch, says that ferrets may move to the machine's logins by themselves and where it is turned off (the
 * login's own page): it stands here, with no press, in place of a notice that used to come later.
 */
import {
  daemonHomeHref,
  daemonSettingsHref,
  PanelSlot,
  StepPageFrame,
  useInstallOffer,
  useOptionalRouter,
  useScreenHref,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { ONBOARDING_STEP_SLOT } from '../../../contract/index.ts';
import { PAST_CONVERSATIONS_LINE } from '@ferretry/plugin-runtimes/contract';
import { MOVES_BY_THEMSELVES_LEAD, MOVES_BY_THEMSELVES_LINK, MOVES_BY_THEMSELVES_TAIL } from '../../lib/moves-line.ts';

import './end-page.css';
import type { Unsaved } from './use-answers.ts';
import { type ReactNode, useMemo, useRef } from 'react';
import type { SummaryStep } from '../../views/steps-screen.tsx';
import type { RuntimesRead } from './runtimes-made.ts';
import type { StandingRow } from '../permissions/permissions-model.ts';
import { DefaultsSummary, stepName } from './defaults-summary.tsx';
import { leftToFinish, SetupSummary } from './setup-summary.tsx';
import { RouterLink } from '../../views/steps-screen.tsx';
import { addProjectHref, continueConversationHref, projectAction } from '../stepper/project-action.ts';

/** The step whose page is an offer on this page rather than a default (`projects.github`: an account is the person's to connect). */
const GITHUB_OFFER = 'projects.github';

/** The subject of the Warden's offer card (a panel of the `onboarding.step` slot that is not a step): a card, never a page. */
const WARDEN_OFFER_SUBJECT = 'warden.offer';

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

/**
 * "Install Ferretry": one small section, no page of its own, only on a phone that can do it (the browser held an offer: Install and
 * Skip) or an iPhone or iPad (where to tap: Got it), and never when it is installed or was put away before. Any answer puts it away
 * for good on this device, and the Home page's line with it (the shell's `useInstallOffer` is one answer for both places).
 */
function InstallOffer(): ReactNode {
  const offer = useInstallOffer();
  if (offer.kind === null) return null;
  return (
    <section className="fy-end__start" data-flow-end-offer="install" aria-label="Install the app">
      <h2 className="fy-end__heading">Install Ferretry</h2>
      <p className="fy-end__note">
        {offer.kind === 'ios-hint'
          ? 'Tap Share, then Add to Home Screen.'
          : 'Open it from your home screen, full screen.'}
      </p>
      <div className="fy-end__actions">
        {offer.kind === 'prompt' ? (
          <>
            <Button onClick={() => void offer.install()} data-install-accept="">
              Install
            </Button>
            <Button onClick={offer.dismiss} data-install-dismiss="">
              Skip
            </Button>
          </>
        ) : (
          <Button onClick={offer.dismiss} data-install-dismiss="">
            Got it
          </Button>
        )}
      </div>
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
  retrying = false,
  away = false,
  machine = 'This machine',
  onLeave,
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
  /** Answers the machine did not take: each is named as the setup names it, with one button that sends them all again. */
  readonly unsaved?: readonly Unsaved[];
  readonly onRetry?: () => void;
  /** Try again was pressed and has not begun yet. */
  readonly retrying?: boolean;
  /** The machine has not been online for a while: the page says so, and what is left goes on by itself when it is back. */
  readonly away?: boolean;
  /** The machine's name: on a phone, "this machine" could be the phone. */
  readonly machine?: string | undefined;
  /** The page is left by one of its buttons. */
  readonly onLeave?: () => void;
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
  const leave = useRef(onLeave);
  leave.current = onLeave;
  const action = useMemo(() => {
    const go = (href: string | undefined) =>
      href === undefined
        ? undefined
        : () => {
            leave.current?.();
            router?.navigate(href);
          };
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
  // Only while something still needs the machine: a setup that is all saved stays "You're set."
  const waiting = away && (unsure || unsaved.length > 0);
  const notSaved = [...new Set(unsaved.map(item => stepName(item.step)))];
  const heading = waiting
    ? {
        title: `${machine} does not answer`,
        line:
          unsaved.length > 0
            ? 'It is offline. Stay on this page: your answers are saved as soon as it is back.'
            : 'It is offline. This page goes on by itself when it is back.',
      }
    : unsaved.length > 0 && !failedRead
      ? { title: 'Setup is partly done', line: 'Some of your answers are not saved yet.' }
      : unsure
        ? { title: 'Done', line: failedRead ? "Could not check this machine's runtimes." : 'Checking this machine…' }
        : left.length === 0
          ? { title: "You're set.", line: 'Your machine is ready.' }
          : { title: 'Setup is partly done', line: `Still to finish: ${left.join(', ')}.` };
  const home = (): void => {
    onLeave?.();
    router?.navigate(opens?.href ?? daemonHomeHref(daemon));
  };
  return (
    <StepPageFrame
      title={heading.title}
      line={heading.line}
      pose={unsure || waiting ? 'think' : left.length === 0 && unsaved.length === 0 ? 'cheer' : 'sit'}
      {...(onBack === undefined ? {} : { back: { onClick: onBack } })}
      next={{ label: opens?.label ?? 'Open this machine', plain: waiting, onClick: home }}
    >
      <div className="fy-end" data-flow-end="">
        {unsaved.length === 0 ? null : (
          <div className="fy-sf-unsaved fy-sf-unsaved--end" data-flow-unsaved="">
            <p role="alert" className="fy-sf-note">
              {notSaved.length === 1 ? 'This answer was not saved:' : `${notSaved.length} answers were not saved:`}
            </p>
            <ul className="fy-sf-unsaved__list">
              {notSaved.map(name => (
                <li key={name} data-flow-unsaved-step={name}>
                  {name}
                </li>
              ))}
            </ul>
            {waiting ? null : (
              <Button size="sm" busy={retrying} onClick={onRetry} data-flow-retry-save="">
                {notSaved.length === 1 ? 'Try again' : 'Try all again'}
              </Button>
            )}
          </div>
        )}
        <SetupSummary daemon={daemon} steps={summary} />
        <p className="fy-end__note" data-flow-end-conversations="">
          {PAST_CONVERSATIONS_LINE}
        </p>
        <p className="fy-end__note" data-flow-end-moves="">
          {MOVES_BY_THEMSELVES_LEAD}
          <RouterLink href={daemonSettingsHref(daemon, 'logins', 'logins')} data-flow-end-moves-link="">
            {MOVES_BY_THEMSELVES_LINK}
          </RouterLink>
          {MOVES_BY_THEMSELVES_TAIL}
        </p>
        <DefaultsSummary
          daemon={daemon}
          steps={summary}
          standing={permissionsStanding}
          still={waiting || unsaved.length > 0}
          onTakeOver={onTakeOver}
        />
        <PanelSlot daemon={daemon} slot={ONBOARDING_STEP_SLOT} subject={WARDEN_OFFER_SUBJECT} props={{}} />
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
        <InstallOffer />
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

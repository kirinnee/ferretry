/**
 * EXPRESS, AFTER THE FIRST ANSWER: "Connect GitHub" on the same page flow, never before the first ferret spoke.
 *
 * The card is Git accounts' own, read by NAME through the app hook `projects.connect-account` (Projects provides what Git
 * accounts offers it); Onboarding imports nothing of either plugin. Without a provider the page says so and Back is
 * the way out. Back returns to the last page. No account is linked to a project here: there is no choice to make before
 * a project exists, and the New project page offers the connected accounts, picked by hand.
 */
import { useAppHook } from '@ferretry/app';
import { type ComponentType, createElement, type ReactNode, useState } from 'react';
import { Page, progressAt } from './pages.tsx';

/** The hook's name, as Projects declares it. */
const CONNECT_ACCOUNT_HOOK = 'projects.connect-account';

interface CardProps {
  readonly connected: number;
  readonly onConnected: (accountId: string) => void;
}

/** A provided value is a card only when it has a `panel` function. */
const cardOf = (value: unknown): ComponentType<CardProps> | undefined =>
  typeof value === 'object' && value !== null && typeof (value as { panel?: unknown }).panel === 'function'
    ? (value as { panel: ComponentType<CardProps> }).panel
    : undefined;

export function ConnectGithubPage({
  daemon,
  onBack,
}: {
  readonly daemon: string;
  readonly onBack: () => void;
}): ReactNode {
  const card = cardOf(useAppHook(daemon, CONNECT_ACCOUNT_HOOK));
  const [count, setCount] = useState(0);
  return (
    <Page
      title="Connect GitHub"
      line="Ferrets push and open pull requests as a GitHub account. You can connect more than one. You pick the account for each project."
      page="express.github"
      pose="think"
      progress={progressAt(3)}
      back={{ onClick: onBack }}
      next={{ label: 'Done', onClick: onBack }}
    >
      <div className="fy-ex-stack" data-express-github="">
        {card === undefined ? (
          <p className="fy-ex-small" data-express-github-none="">
            Connecting a GitHub account is not available on this machine. Turn on the Git accounts plugin to connect
            one.
          </p>
        ) : (
          createElement(card, { connected: count, onConnected: () => setCount(known => known + 1) })
        )}
      </div>
    </Page>
  );
}

/**
 * Onboarding's per-machine views: the steps screen (`/d/<machine>/onboarding/steps`: every step the plugins declared,
 * each with the panels they contributed to the `onboarding.step` slot) and the Setup tab in the machine's Settings,
 * which is the way back to it for a machine that still has steps to look at.
 */

import { daemonOfClient, SettingGroup, SettingRow, useOptionalRouter, useRead } from '@ferretry/app';
import { Button, Loading } from '@ferretry/app/ui';
import { endpointsClient, type PluginClient, type ScreenProps, type SettingsProps } from '@ferretry/kernel/manifest';
import { type MouseEvent, type ReactNode, useEffect, useMemo, useRef } from 'react';
import {
  OnboardingChanged,
  OnboardingEndpoints,
  type OnboardingView,
  sideOf,
  type StepState,
} from '../../contract/index.ts';
import { setupFlowHref } from '../features/setup-flow/flow-href.ts';
import { ONBOARDING_WAIT_MS } from '../features/setup-flow/page-frame.tsx';
import { WaitLine } from '../features/setup-flow/wait-line.tsx';

type Reading =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly view: OnboardingView };

/** Reads the steps now and again whenever any step changes anywhere; a failed read says so and can be tried again. */
function useOnboardingView(client: PluginClient): { readonly reading: Reading; readonly retry: () => void } {
  const api = useMemo(() => endpointsClient(OnboardingEndpoints, client), [client]);
  const { value, error, reload, refresh } = useRead(call => api.view(call), [api]);
  useEffect(() => client.subscribe(OnboardingChanged, () => void refresh()), [client, refresh]);
  // A failed refresh keeps the steps already drawn; only a first read that fails says so.
  const reading: Reading =
    value !== undefined
      ? { kind: 'ready', view: value }
      : error !== undefined
        ? { kind: 'failed' }
        : { kind: 'loading' };
  return { reading, retry: () => void reload() };
}

/** A link that moves with the router (no page load) where there is one, and is a plain link elsewhere. */
export function RouterLink({
  href,
  children,
  button,
  className,
  onFollow,
  ...marks
}: {
  readonly href: string;
  readonly children: ReactNode;
  /** Drawn as a real button (the app's bordered 44px one): a link that goes to a place, looking like what it is for. */
  readonly button?: true;
  /** Replaces the link's own classes (a row that is itself the link). */
  readonly className?: string;
  /** Called when the link is followed (a click on it, a new tab and a middle click included). */
  readonly onFollow?: () => void;
  readonly [mark: `data-${string}` | `aria-${string}`]: string;
}): ReactNode {
  const router = useOptionalRouter();
  const go = (event: MouseEvent<HTMLAnchorElement>): void => {
    onFollow?.();
    if (router === null || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    router.navigate(href);
  };
  return (
    <a
      href={href}
      onClick={go}
      onAuxClick={event => {
        if (event.button === 1) onFollow?.();
      }}
      className={
        className ??
        (button === true ? 'kt-btn min-h-11 px-4 no-underline' : 'inline-flex min-h-11 items-center text-cell')
      }
      {...marks}
    >
      {children}
    </a>
  );
}

/** A step, as the closing summary reads it (the page titles of a plugin's many pages are never listed: they say nothing out of context). */
export interface SummaryStep {
  readonly plugin: string;
  readonly id: string;
  readonly title: string;
  /** The progress bar's name for the step's plugin ("Claude Code"): what the summary calls a machine step. */
  readonly group: string;
  readonly state: StepState;
  /** A machine step is set up ON the machine; a client step is this device's own (named by its title: "Passkey"). */
  readonly phase?: 'daemon' | 'client';
  /** `false`: the step is never asked; its own default answered it (`OnboardingDecl.asked`), so it is listed as set for the person, with a Change link. */
  readonly asked?: false;
  /** This run answered the step (any answer): what an earlier run did is not this. */
  readonly ranHere?: true;
  /** A save the page registered ran and resolved in this run (and nobody took the row over since): only then may its row say what the default is. */
  readonly appliedHere?: true;
}

/** Where a machine's setup is: the flow, which resumes at the first page still to answer. */
export const stepsHref = (daemon: string): string => setupFlowHref(daemon);

/**
 * `/d/<machine>/onboarding/steps` (and v4's `/d/<machine>/setup`): the old scrolling list of every step, now a way into the
 * setup flow (`onboarding/setup`), which draws the same steps one page at a time. A bookmark or an old link lands there.
 */
export function createStepsScreen(client: PluginClient) {
  return function StepsScreen(_props: ScreenProps): ReactNode {
    const daemon = daemonOfClient(client);
    const router = useOptionalRouter();
    // Once: the router object changes with every route, and a second navigate would loop while this screen is still mounted.
    const sent = useRef(false);
    useEffect(() => {
      if (daemon === undefined || router === null || sent.current) return;
      sent.current = true;
      router.navigate(setupFlowHref(daemon), { replace: true });
    }, [daemon, router]);
    return <Loading delayMs={ONBOARDING_WAIT_MS} kind="page" label="Opening the setup…" />;
  };
}

/**
 * The machine's Settings › Setup tab: how many steps still wait for an answer, and the way to the steps screen. It is
 * the entry for a machine that was paired but not set up, since nothing else links to the steps.
 */
export function createSetupTab(client: PluginClient) {
  return function SetupTab(_props: SettingsProps): ReactNode {
    const daemon = daemonOfClient(client);
    const { reading, retry } = useOnboardingView(client);
    if (daemon === undefined) return null;
    if (reading.kind === 'loading') return <WaitLine mark="data-setup-reading">Looking at the setup steps…</WaitLine>;
    if (reading.kind === 'failed')
      return (
        <div className="flex flex-col items-start gap-2" data-onboarding-read-failed="">
          <p role="alert" className="m-0 text-cell text-muted">
            Could not read the setup steps from this machine.
          </p>
          <Button type="button" size="sm" onClick={retry} data-onboarding-retry="">
            Try again
          </Button>
        </div>
      );
    const daemonSteps = reading.view.steps.filter(step => sideOf(step) === 'daemon');
    const pending = daemonSteps.filter(step => step.state === 'pending').length;
    // A machine that is already set up but has no step answers recorded (every step `pending`) is not "waiting" (as the opener).
    const waiting = reading.view.complete || (reading.view.setUp && pending === daemonSteps.length) ? 0 : pending;
    return (
      <section className="min-w-0" data-onboarding-setup-tab={waiting}>
        <SettingGroup label="Setup steps">
          <SettingRow
            name="This machine"
            hint={
              waiting === 0
                ? 'Every setup step on this machine has an answer.'
                : waiting === 1
                  ? '1 setup step on this machine has not been looked at yet.'
                  : `${waiting} setup steps on this machine have not been looked at yet.`
            }
            control={() => (
              <RouterLink href={stepsHref(daemon)} data-onboarding-open-steps="">
                {waiting === 0 ? 'Review the setup steps' : 'Open the setup steps'}
              </RouterLink>
            )}
          />
        </SettingGroup>
      </section>
    );
  };
}

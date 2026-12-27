/**
 * THE SETUP FLOW SCREEN (`/d/<machine>/onboarding/setup`): every plugin's declared steps as ONE multi-page stepper, drawn
 * alone (the screen declares `chrome: 'none'`: no drawer, no bottom nav, no side column) over the living background.
 *
 * It decides nothing about any plugin's page: `flow-model.ts` walks them, `use-setup-flow.ts` records the answers, and
 * `page-frame.tsx` draws one page under its loading cover.
 */
import { daemonHomeHref, daemonSettingsHref, PanelSlot, useOptionalRouter } from '@ferretry/app';
import { Button, LivingBackground, Loading } from '@ferretry/app/ui';
import { endpointsClient, type PluginClient, type ScreenProps } from '@ferretry/kernel/manifest';
import { ONBOARDING_STEP_SLOT, OnboardingEndpoints } from '../../../contract/index.ts';
import { ToolInstallProgressSchema, type ToolInstallProgress } from '@ferretry/plugin-runtimes/contract';
import { optionalGapsLine } from '../host-tools/host-tools-model.ts';
import { closingInstallWords, notInstalledKeys, stillInstallingKeys } from './late-install.ts';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CHECKING, type StandingRow } from '../permissions/permissions-model.ts';
import { readStandingAfterWrites } from '../permissions/permissions-panel.tsx';
import { DefaultsHost } from './defaults-host.tsx';
import { stepName } from './defaults-summary.tsx';
import { EndPage } from './end-page.tsx';
import { NextPagePrefetch } from './next-page-prefetch.tsx';
import { endFinishing, finishingOf, keepFinishing, PROJECTS_PLUGIN } from './finishing.ts';
import { leaveNotSaved } from './not-saved.ts';
import { endWalkedSteps } from './walked-steps.ts';
import { type FlowDeps, useSetupFlow } from './use-setup-flow.ts';
import { Opening, OPENING_WAIT_MS } from './opening.tsx';
import { FlowPage, ONBOARDING_WAIT_MS } from './page-frame.tsx';
import { ExpressFlow } from '../express/express-flow.tsx';
import { pickWith } from '../express/express-model.ts';
import { AGENTS_KEY, END, pickedOf } from './flow-model.ts';
import './flow.css';

/**
 * Every page of the flow opens at its top. The shell's main area (not the flow) owns the scroll, so a long page left
 * scrolled (Voice with every engine shown) carried its offset onto the next page and drew the End heading above the fold.
 * On each arrival the scroll of every scrolling ancestor, and of the window, goes back to 0 before the page paints.
 */
function resetScroll(from: HTMLElement | null): void {
  for (let el = from; el !== null; el = el.parentElement) if (el.scrollTop !== 0) el.scrollTop = 0;
  if (window.scrollY !== 0) window.scrollTo(0, 0);
}

/** How long the closing page waits for the permission files to be read before it says it could not. */
const STANDING_WAIT_MS = 10_000;

export function createSetupFlow(client: PluginClient, deps: FlowDeps = {}) {
  return function SetupFlow(_props: ScreenProps): ReactNode {
    const flow = useSetupFlow(client, deps);
    const root = useRef<HTMLDivElement>(null);
    // One arrival per page visit (the key of the page and which visit of it), so a re-render alone never moves the scroll.
    const here = `${flow.at}:${flow.visit}`;
    const arrivedAt = useRef<string | undefined>(undefined);
    useLayoutEffect(() => {
      if (arrivedAt.current === here) return;
      arrivedAt.current = here;
      resetScroll(root.current);
    }, [here]);
    // The first ferret (projects' last step) said where its conversation is: once the closing steps have settled their
    // defaults and the machine has answered every record, the flow goes there instead of drawing the end page. A record the machine
    // refused keeps the end page, with its retry. A machine that does not answer never holds the person: after OPENING_WAIT_MS, or
    // when they press "Open the ferret", the flow goes there anyway and what is not saved is said there (not-saved.ts).
    const router = useOptionalRouter();
    // The Permissions question left unanswered: the closing page says what the files say now (read once, only then).
    const left = flow.summary.some(
      step =>
        step.plugin === 'onboarding' &&
        step.id === 'permissions' &&
        (step.state === 'later' || step.state === 'pending'),
    );
    const [standing, setStanding] = useState<StandingRow | undefined>(undefined);
    // A layout effect: the old row is cleared before the first paint of the closing page, never shown for a frame.
    useLayoutEffect(() => {
      if (flow.at !== END || !left) return;
      let current = true;
      // An earlier reading is never left standing while a new one is taken; a daemon that does not answer is said after 10 s.
      setStanding(CHECKING);
      // A write the page left out is waited for (the row says "Checking" until it has ended, landed or failed), then the files are read.
      void readStandingAfterWrites(client, STANDING_WAIT_MS).then(row => current && setStanding(row));
      return () => {
        current = false;
      };
    }, [flow.at, left]);
    // The optional tools this machine lacks are one line here, not a page: read once on arrival, and silent when it cannot be read.
    const [optionalTools, setOptionalTools] = useState<string | undefined>(undefined);
    useEffect(() => {
      if (flow.at !== END) return;
      let current = true;
      endpointsClient(OnboardingEndpoints, client)
        .hostTools({ quiet: true })
        .then(
          view => current && setOptionalTools(optionalGapsLine(view)),
          () => current && setOptionalTools(undefined),
        );
      return () => {
        current = false;
      };
    }, [flow.at]);
    // A tool still installing when the person went on: the closing page says where to sign in (read once, from what the daemon still knows).
    // Said only for a tool whose sign-in was NOT answered in this run, and gone again when nothing is remembered (going back clears it).
    const stillKeys = stillInstallingKeys(flow.memoryOf('onboarding')).join(',');
    const notKeys = notInstalledKeys(flow.memoryOf('onboarding')).join(',');
    const signedInHere = flow.summary.some(
      step =>
        step.plugin === 'onboarding' &&
        step.id === 'sign-in' &&
        step.ranHere === true &&
        (step.state === 'done' || step.state === 'found'),
    );
    const [lateInstalls, setLateInstalls] = useState<string | undefined>(undefined);
    useEffect(() => {
      if (flow.at !== END) return;
      let current = true;
      const say = (progress: ToolInstallProgress | null): void => {
        if (!current) return;
        const labels = new Map((flow.flow?.harnesses ?? []).map(harness => [harness.key, harness.label]));
        const labelOf = (key: string): string => labels.get(key) ?? key;
        const hereKeys = new Set(
          (flow.flow?.harnesses ?? []).filter(harness => harness.install?.found === true).map(harness => harness.key),
        );
        setLateInstalls(
          closingInstallWords({
            // A tool that has landed since still needs its sign-in said, so `still` is kept; one ticked and left out is not said once it is here
            // (that list is read when the setup opens).
            still: stillKeys === '' ? [] : stillKeys.split(','),
            here: hereKeys,
            notInstalled: notKeys === '' ? [] : notKeys.split(','),
            signedInHere,
            progress,
            labelOf,
          }),
        );
      };
      if (stillKeys === '' || signedInHere) {
        say(null);
        return () => {
          current = false;
        };
      }
      client.call('GET /v1/runtimes/machine/tools/install/progress', { quiet: true }).then(
        answer => say(ToolInstallProgressSchema.parse(answer)),
        () => say(null),
      );
      return () => {
        current = false;
      };
    }, [flow.at, stillKeys, notKeys, signedInHere, flow.flow]);
    const { openHref, firstFerretId } = flow.memoryOf(PROJECTS_PLUGIN);
    const opening = typeof firstFerretId === 'string' && typeof openHref === 'string' ? openHref : undefined;
    const goes = opening !== undefined && router !== null && flow.unsaved.length === 0;
    const waits = goes && flow.at === END;
    const opened = useRef(false);
    const planned = flow.loading === 'ready';
    const stillOpen = new Map(flow.notSaved.map(step => [step.key, stepName(step)]));
    const open = (): void => {
      if (router === null || opening === undefined || opened.current) return;
      opened.current = true;
      endWalkedSteps();
      if (flow.target !== undefined) {
        // Before the plan is read (a page drawn anew) nothing is known here: what the page before it still had open is said.
        leaveNotSaved(flow.target, planned ? stillOpen : (finishingOf(flow.target)?.open ?? stillOpen));
        endFinishing(flow.target);
      }
      router.navigate(opening);
    };
    /** The closing page is left by its button: what is not saved then stays unsaved, so the page after it says which. */
    const leaving = (): void => {
      endWalkedSteps();
      if (flow.target === undefined) return;
      // With nothing open this takes an older line away. What this page named as not saved comes first: the line shows only a few.
      leaveNotSaved(
        flow.target,
        new Map([...flow.unsaved.map(({ step }) => [step.key, stepName(step)] as const), ...stillOpen]),
      );
    };
    const openNow = useRef(open);
    openNow.current = open;
    // Only a plan that was READ can say that nothing is open: while it is read there is nothing in it, which is not the same.
    const settledAll = waits && planned && flow.toSettle.length === 0 && !flow.redoing && flow.unheard === 0;
    useEffect(() => {
      if (settledAll) openNow.current();
    }, [settledAll]);
    useEffect(() => {
      if (!waits) return;
      const waited = performance.now() - (finishingOf(flow.target)?.since ?? performance.now());
      const timer = setTimeout(() => openNow.current(), Math.max(0, OPENING_WAIT_MS - waited));
      return () => clearTimeout(timer);
    }, [waits, flow.target]);
    // Kept outside the page, for the page the shell may draw in place of this one (finishing.ts).
    const openKeys = [...stillOpen.keys()].join(' ');
    // biome-ignore lint/correctness/useExhaustiveDependencies: `openKeys` stands for `stillOpen`, a new map each draw.
    useLayoutEffect(() => {
      if (!waits || !planned || opened.current || flow.target === undefined || opening === undefined) return;
      const since = finishingOf(flow.target)?.since ?? performance.now();
      keepFinishing(flow.target, { href: opening, ferret: String(firstFerretId), since, open: stillOpen });
    }, [waits, planned, flow.target, opening, firstFerretId, openKeys]);
    // A record the machine refused brings the closing page: this run is not finishing now, and after Try again its wait begins anew.
    const stopped = flow.at === END && flow.unsaved.length > 0;
    useLayoutEffect(() => {
      if (stopped && flow.target !== undefined) endFinishing(flow.target);
    }, [stopped, flow.target]);
    // The first question, Express or Advanced: asked in place of the run's first page. Advanced is the pages below, as they are.
    const [advanced, setAdvanced] = useState(false);
    const atFirst = flow.at === AGENTS_KEY && !flow.canBack && flow.journey !== 'pair';
    const { target } = flow;
    const body = ((): ReactNode => {
      // First: a run that is finishing never goes back to "Looking at what this machine can set up…".
      if (waits)
        return (
          <Opening
            to={opening?.startsWith(daemonSettingsHref(target ?? '')) === true ? 'settings' : 'ferret'}
            onOpen={open}
          />
        );
      if (flow.loading === 'failed')
        return (
          <div className="fy-sf-fail" data-flow-failed="">
            <p role="alert" className="fy-sf-note">
              Could not read the setup steps from this machine.
            </p>
            <Button onClick={flow.retry} data-flow-retry="">
              Try again
            </Button>
          </div>
        );
      if (flow.loading === 'loading' || target === undefined)
        return (
          <div className="fy-sf-cover" data-flow-loading="">
            <Loading delayMs={ONBOARDING_WAIT_MS} kind="page" label="Looking at what this machine can set up…" />
          </div>
        );
      if (flow.at === END || flow.page === undefined) {
        // Project setup (the last page) leaves where its project is: the end page opens it instead of the machine's Home.
        const { openLabel, openHref } = flow.memoryOf(PROJECTS_PLUGIN);
        return (
          <EndPage
            daemon={target}
            {...(typeof openLabel === 'string' && typeof openHref === 'string'
              ? { opens: { label: openLabel, href: openHref } }
              : {})}
            onBack={flow.canBack ? () => flow.back(END, flow.visit) : undefined}
            summary={flow.summary}
            runtimesRead={flow.runtimesRead}
            unsaved={flow.unsaved}
            onRetry={flow.retrySave}
            retrying={flow.retrying}
            away={flow.away}
            machine={flow.machine}
            onLeave={leaving}
            offers={flow.offers.map(step => step.key)}
            permissionsStanding={standing}
            optionalTools={optionalTools}
            lateInstalls={lateInstalls}
            onTakeOver={flow.tookOver}
          />
        );
      }
      const { page, visit } = flow;
      if (atFirst && !advanced)
        return (
          <ExpressFlow
            client={client}
            walked={flow.walked}
            machine={page.appliesTo.find(row => row.daemon === target)?.name}
            onAdvanced={agent => {
              // A tile of an agent Express does not sign in to: the agents page opens with it ticked, what was ticked before stays.
              if (agent !== undefined)
                flow.remember('onboarding', { agentsPick: pickWith(flow.memoryOf('onboarding').agentsPick, agent) });
              setAdvanced(true);
            }}
            // The machine's home, where the rail still lists the setup as a step to do.
            onSkip={() => {
              endWalkedSteps();
              router?.navigate(daemonHomeHref(target));
            }}
            onDone={(href, ferret) => {
              flow.remember(PROJECTS_PLUGIN, { openHref: href, firstFerretId: ferret });
              flow.finish();
            }}
          />
        );
      return (
        <FlowPage
          key={page.key}
          step={page}
          daemon={page.appliesTo.some(row => row.daemon === target) ? target : (page.appliesTo[0]?.daemon ?? target)}
          progress={flow.progress}
          direction={flow.direction}
          canBack={flow.canBack || atFirst}
          segment={() => flow.memoryOf(page.plugin)}
          picked={() => pickedOf(flow.memoryOf('onboarding'))?.on}
          remember={patch => flow.remember(page.plugin, patch)}
          onDone={() => flow.done(page)}
          onSkip={why => flow.skip(page, why, visit)}
          onNotNeeded={() => flow.notNeeded(page, visit)}
          onNext={() => flow.next(page.key, visit)}
          onBack={() => (atFirst ? setAdvanced(false) : flow.back(page.key, visit))}
          onLater={() => flow.later(page, visit)}
          onShown={() => flow.shown(page)}
          {...(page.plugin === PROJECTS_PLUGIN ? { laterLabel: 'Skip for now' } : {})}
          unsaved={flow.unsaved.length === 0 ? undefined : { count: flow.unsaved.length, retry: flow.retrySave }}
          {...(deps.silenceMs === undefined ? {} : { silenceMs: deps.silenceMs })}
          {...(deps.report === undefined ? {} : { report: deps.report })}
        />
      );
    })();
    const { upcoming, toSettle } = flow;
    return (
      <div className="fy-sf-root" ref={root} data-setup-flow="" data-journey={flow.journey}>
        <LivingBackground grid={false} stars={false} />
        {body}
        {target === undefined || toSettle.length === 0 ? null : (
          // The steps the setup never asks answer themselves here, with their own defaults, where nobody sees them.
          <DefaultsHost
            steps={toSettle}
            target={target}
            segment={flow.memoryOf}
            remember={flow.remember}
            onSettled={flow.settled}
            {...(deps.silenceMs === undefined ? {} : { silenceMs: deps.silenceMs })}
          />
        )}
        {target === undefined ? null : (
          // The next pages, drawn hidden while this one shows, so their first real draw does not wait out React's 300 ms hold.
          <NextPagePrefetch
            steps={upcoming}
            render={(host, step) => (
              <PanelSlot
                daemon={
                  step.appliesTo.some(row => row.daemon === target) ? target : (step.appliesTo[0]?.daemon ?? target)
                }
                slot={ONBOARDING_STEP_SLOT}
                subject={step.key}
                props={{ step: host }}
              />
            )}
          />
        )}
      </div>
    );
  };
}

/**
 * The setup flow, drawn as the shell draws it: Onboarding's identity over fake machines, the `onboarding.step` slot
 * filled by the fake plugin's pages (tests/fixtures/fake-steps). What is asserted is what the person sees and what is
 * recorded: one page at a time, the loading cover, Back/Next/Later, a page that skips itself, the client ledger, and
 * that a plugin's segment memory (this run only) never reaches storage.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { STEP_UP_REFUSAL_CODE } from '@ferretry/app/ui';
import {
  deviceViewHarness,
  ensureDom,
  fakeReachRow,
  interact,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
  type PlacedPanel,
  RouterProvider,
  WithSlotPanels,
  installManualClock,
  type ManualClock,
} from '@ferretry/app/testing';
import { ScreenHrefProvider } from '@ferretry/app';
import type { StepHost } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { Instant } from '@ferretry/std';
import { REAL_PROVIDER_PRESET_CATALOG } from '@ferretry/plugin-logins/contract/testing';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPermissionsPanel } from '../../../app/features/permissions/permissions-panel.tsx';
import { createAgentsPanel } from '../../../app/features/agents/agents-panel.tsx';
import { useScan } from '../../../app/features/setup-flow/machine-scan.ts';
import { createSetupFlow } from '../../../app/features/setup-flow/setup-flow.tsx';
import { type HarnessView, ONBOARDING_CODES, sideOf } from '../../../contract/index.ts';
import { isComplete } from '../../../daemon/lib/steps.ts';
import { CLIENT_LATER_KEY } from '../../../app/features/setup-flow/client-later.ts';
import { unfinishedProjectSetup } from '../../../app/features/setup-flow/project-resume.ts';
import { endFinishing, finishingOf } from '../../../app/features/setup-flow/finishing.ts';
import { EndPage } from '../../../app/features/setup-flow/end-page.tsx';
import { leaveNotSaved, readNotSaved } from '../../../app/features/setup-flow/not-saved.ts';
import { SaidOnPage } from '../../../app/features/setup-flow/held-save.ts';
import { CLIENT_LEDGER_KEY } from '../../../app/lib/client-ledger.ts';
import { fakeDaemon } from '../../fixtures/fake-steps/index.ts';
import { hostScan } from '../../fixtures/host-scan.ts';
import { ChoosePage, FinishPage, LookPage, WelcomePage } from '../../fixtures/fake-steps/pages.tsx';

ensureDom();

const AT = '2026-11-19T09:00:00.000Z' as Instant;
const A = 'fy_daemon_a';
const B = 'fy_daemon_b';

/** A page that shows at once with one button, and one that never answers. */
function ReadyPage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => step.ready(), [step]);
  return <p>ready</p>;
}
function SilentPage(): ReactNode {
  return <p>never ready</p>;
}
function BusyPage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => {
    step.ready();
    step.busy('Installing…');
  }, [step]);
  return <p>working</p>;
}

/** A page whose save is slow: it holds the footer (busy) until the test lets the save finish, then answers and moves on. */
const slow: { finish: () => void } = { finish: () => undefined };
function SlowSavePage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => {
    step.ready();
    step.busy('Saving…');
    slow.finish = () => {
      step.busy(null);
      step.done();
      step.next();
    };
  }, [step]);
  return <p>saving</p>;
}
/** r11 O1: a page that registers a save for Next; the test says how each run of it ends (`rejectWith` makes it reject once). */
const saves: {
  runs: number;
  rejectWith: string | undefined;
  /** The page says the failure itself (SaidOnPage): the frame adds no line. */
  saidOnPage: boolean;
  throwWith: string | undefined;
  gate: Promise<void> | undefined;
} = {
  runs: 0,
  rejectWith: undefined,
  saidOnPage: false,
  throwWith: undefined,
  gate: undefined,
};
function SavePage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => {
    step.ready();
    const run = async (): Promise<void> => {
      await saves.gate;
      const why = saves.rejectWith;
      saves.rejectWith = undefined;
      if (why !== undefined) throw saves.saidOnPage ? new SaidOnPage(why) : new Error(why);
    };
    step.commit((): Promise<void> => {
      saves.runs += 1;
      const thrown = saves.throwWith;
      saves.throwWith = undefined;
      if (thrown !== undefined) throw new Error(thrown);
      return run();
    });
  }, [step]);
  return <p>pick something</p>;
}
/** A page whose save refuses until something is picked; the pick button registers the save again, as a page does when its pick changes. */
function RepickPage({ step }: { readonly step: StepHost }): ReactNode {
  const picked = useRef(false);
  const save = useCallback(async (): Promise<void> => {
    if (!picked.current) throw new Error('Pick a folder, or choose Skip for now.');
  }, []);
  useEffect(() => {
    step.ready();
    step.commit(save);
  }, [step, save]);
  return (
    <button
      type="button"
      data-repick=""
      onClick={() => {
        picked.current = true;
        step.commit(save);
      }}
    >
      pick
    </button>
  );
}
/** Whether the machine already has a project: project setup then passes itself over, as the real page does. */
const machineHasProject = { value: false };
/** The first ferret page started a ferret: it leaves where its conversation is (`firstFerretId`), as the real one does. */
const startedFerret: { value: boolean; href?: string | undefined } = { value: false };
/** A page that is shown and leaves nothing decided (Lessons with neither card picked): it says it is unfinished, like the real ones. */
function UnfinishedPage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => {
    step.remember({ unfinished: true });
    step.ready();
  }, [step]);
  return <p>nothing picked</p>;
}

/**
 * Project setup's page (C59 O8-13): it commits like the real one and leaves where its project is. Like the real one it
 * passes over on a machine that already has a project, unless THIS run made it (`madeIds`: Back lands here and stays).
 */
function ProjectSetupPage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => {
    if (machineHasProject.value && step.segment.madeIds === undefined) return step.notNeeded();
    step.ready();
    step.commit(async () =>
      step.remember(
        startedFerret.value
          ? {
              openLabel: 'Open your ferret',
              openHref: startedFerret.href ?? '/d/fy_daemon_a/ferrets/f1/chat',
              firstFerretId: 'f1',
            }
          : { openLabel: 'Open Atlas', openHref: '/d/fy_daemon_a/projects/p1', madeIds: 'p1' },
      ),
    );
  }, [step]);
  return <p>folders</p>;
}
/**
 * A step the manifest declares `asked: false`: its page is never drawn, and the closing page runs the save it registers. Each
 * save records what it wrote, so a test can say what was written, in what order, and how many times.
 */
const defaults: {
  writes: string[];
  refuse: Set<string>;
  hold?: Promise<void> | undefined;
  /** The one save `hold` holds; every save when none is named. */
  holds?: string | undefined;
} = {
  writes: [],
  refuse: new Set(),
};
function DefaultWritePage({ step, subject, value }: { step: StepHost; subject: string; value: string }): ReactNode {
  useEffect(() => {
    step.ready();
    step.commit(async () => {
      if (defaults.hold !== undefined && (defaults.holds ?? subject) === subject) await defaults.hold;
      defaults.writes.push(`${subject}=${value}`);
      if (defaults.refuse.has(subject)) throw new Error('locked');
    });
  }, [step, subject, value]);
  return <p data-default-page={subject}>a page nobody should see</p>;
}
/** A page that keeps its host and calls it late, after the person has moved on. */
const stale: { host: StepHost | undefined } = { host: undefined };
function StalePage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => {
    step.ready();
    stale.host = step;
  }, [step]);
  return <p>stale</p>;
}

/** The first page of an import-shaped run: it remembers the mode the pages after it read. */
function PickPage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => step.ready(), [step]);
  return (
    <div>
      <button type="button" onClick={() => step.remember({ mode: 'everything' })}>
        Pick everything
      </button>
      <button type="button" onClick={() => step.remember({ mode: 'choose' })}>
        Pick choose
      </button>
    </div>
  );
}

/**
 * A page like a kind page of an import: with the mode `everything` it has nothing to ask and says `notNeeded()`; with no mode
 * (a reload dropped the memory) it asks again, and then follows the answer.
 */
function KindLikePage({ step, name }: { readonly step: StepHost; readonly name: string }): ReactNode {
  const [asked, setAsked] = useState(step.segment.mode !== undefined);
  const notNeeded = asked && step.segment.mode === 'everything';
  useEffect(() => {
    if (notNeeded) step.notNeeded();
    else step.ready();
  }, [step, notNeeded]);
  if (!asked)
    return (
      <button
        type="button"
        onClick={() => {
          step.remember({ mode: 'everything' });
          setAsked(true);
        }}
      >
        Ask everything
      </button>
    );
  return notNeeded ? null : <p>{name} checklist</p>;
}

/** The last page of an import-shaped run: like the real ones it leaves a memory of its own (a scan key) when it opens, which clears the marks behind it. */
function RunLikePage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => {
    step.remember({ scanRun: 'run-1' });
    step.ready();
  }, [step]);
  return <p>run</p>;
}

/**
 * The last page of a harness segment as the real ones draw it (the shared body is Runtimes' kit, tested there): it reads the
 * machine's runtimes afresh and says what the tool ended with.
 */
function RuntimeReadyLikePage({
  step,
  harness,
  label,
}: {
  readonly step: StepHost;
  readonly harness: string;
  readonly label: string;
}): ReactNode {
  const [names, setNames] = useState<readonly string[] | undefined>(undefined);
  useEffect(() => {
    void must(flowClient, 'a client')
      .call<{ runtimes: { name: string; harness: string }[] }>('GET /v1/runtimes')
      .then(answer => {
        setNames(answer.runtimes.filter(runtime => runtime.harness === harness).map(runtime => runtime.name));
        step.ready();
      });
  }, [harness, step]);
  if (names === undefined) return null;
  return (
    <div>
      <p data-ready-headline="">{names.length > 0 ? `${label} is ready` : `No runtime was made for ${label}`}</p>
      {names.length > 0 ? (
        <p data-ready-names="">{`Runtime: ${names.join(', ')}.`}</p>
      ) : (
        <p data-ready-later="">Settings › Logins</p>
      )}
    </div>
  );
}

/** The machine the flow under test talks to, set by `setup`: the real picker and the scan reader below talk through its client. */
let flowClient: PluginClient | undefined;
/** How the real AI picker is timed in a test (default: as shipped). */
let agentsTiming: { progressMs?: number; slowMs?: number } = {};
/** The real AI picker (what the shell mounts), made for the flow's own client. */
function RealAgentsPage({ step }: { readonly step: StepHost }): ReactNode {
  const Panel = useMemo(() => createAgentsPanel(must(flowClient, 'a client'), agentsTiming), []);
  return <Panel step={step} />;
}
/** The real Permissions page (what the shell mounts), made for the flow's own client. */
function RealPermissionsPage({ step }: { readonly step: StepHost }): ReactNode {
  const Panel = useMemo(() => createPermissionsPanel(must(flowClient, 'a client'), { recheckMs: 20 }), []);
  return <Panel step={step} />;
}
/** Another reader of the machine's scan, as the Settings import is: it reads the machine afresh (`refresh`). */
function ScanReaderPage({ step }: { readonly step: StepHost }): ReactNode {
  useScan(must(flowClient, 'a client'), { run: 'settings-import', refresh: true });
  useEffect(() => step.ready(), [step]);
  return <p>another scan reader</p>;
}

/** A page that says which tools were ticked on "Which AI tools" (`StepHost.picked`), as the Your setup page reads it. */
function PickedPage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => step.ready(), [step]);
  return <p data-picked="">{step.picked === undefined ? 'unanswered' : step.picked.join(',')}</p>;
}

/** A default that has nothing to do on this device, as Speed-ups while dictation is off. */
function PassesPage({ step }: { readonly step: StepHost }): ReactNode {
  useEffect(() => step.notNeeded(), [step]);
  return null;
}

const PAGES: Readonly<Record<string, (step: StepHost) => ReactNode>> = {
  'fake-pack.passes': step => <PassesPage step={step} />,
  'fake-pack.picked': step => <PickedPage step={step} />,
  'fake-pack.pick': step => <PickPage step={step} />,
  'fake-pack.alpha': step => <KindLikePage step={step} name="Alpha" />,
  'fake-pack.beta': step => <KindLikePage step={step} name="Beta" />,
  'fake-pack.run': step => <RunLikePage step={step} />,
  'onboarding.name': step => <ReadyPage step={step} />,
  'onboarding.agents': step => <RealAgentsPage step={step} />,
  'fake-pack.scan-reader': step => <ScanReaderPage step={step} />,
  'claude-code.installed': step => <ReadyPage step={step} />,
  'codex.installed': step => <ReadyPage step={step} />,
  'onboarding.appearance': step => <ReadyPage step={step} />,
  'onboarding.permissions': step => <RealPermissionsPage step={step} />,
  'fake-pack.welcome': step => <WelcomePage step={step} />,
  'fake-pack.choose': step => <ChoosePage step={step} />,
  'fake-pack.finish': step => <FinishPage step={step} />,
  'fake-pack.look': step => <LookPage step={step} />,
  'fake-pack.silent': () => <SilentPage />,
  'fake-pack.busy': step => <BusyPage step={step} />,
  'fake-pack.slowsave': step => <SlowSavePage step={step} />,
  'fake-pack.stale': step => <StalePage step={step} />,
  'fake-pack.save': step => <SavePage step={step} />,
  'fake-pack.repick': step => <RepickPage step={step} />,
  'fake-pack.after': step => <ReadyPage step={step} />,
  'runtimes.start': step => <ReadyPage step={step} />,
  'lessons.choose': step => <UnfinishedPage step={step} />,
  'lessons.lessons': step => <UnfinishedPage step={step} />,
  'fake-pack.legacy': () => <p>an old page that never calls ready</p>,
  'fake-pack.forgot': step => <ReadyPage step={step} />,
  'projects.first-ferret': step => <ProjectSetupPage step={step} />,
  'projects.github': step => <ReadyPage step={step} />,
  'voice.speedups': step => <DefaultWritePage step={step} subject="voice.speedups" value="off" />,
  'warden.warden': step => <DefaultWritePage step={step} subject="warden.warden" value="rules" />,
  // A pick's own pages (the real ones are the harness plugins'): each is ready at once; the Ready page is the real shared body.
  ...Object.fromEntries(
    ['claude-code', 'codex'].flatMap(plugin => [
      ...['sign-in', 'import-choice', 'import-run', 'permission'].map(
        id => [`${plugin}.${id}`, (step: StepHost) => <ReadyPage step={step} />] as const,
      ),
      [
        `${plugin}.ready`,
        (step: StepHost) => (
          <RuntimeReadyLikePage harness={plugin} label={plugin === 'codex' ? 'Codex' : 'Claude Code'} step={step} />
        ),
      ] as const,
    ]),
  ),
};

/**
 * The slot harness hands every placed panel of a plugin the same subject, so a page that must be drawn ONCE (one that asks the
 * machine on mount) names the one panel that draws it; the other pages are drawn by whichever panel comes first, as before.
 */
const DRAWN_BY: Readonly<Record<string, string>> = {
  'onboarding.agents': 'agents-step',
  'onboarding.permissions': 'agents-step',
  'fake-pack.scan-reader': 'step',
};

const stepPanel = (plugin: string, id: string): PlacedPanel => ({
  plugin,
  id,
  view: props => {
    const subject = String(props.subject);
    if ((DRAWN_BY[subject] ?? id) !== id) return null;
    return PAGES[subject]?.(props.step as StepHost) ?? null;
  },
});

interface Machine {
  readonly id: string;
  readonly name: string;
  readonly steps: ReturnType<typeof fakeDaemon>['steps'];
  /** The harnesses the daemon's registry says are installed (`GET /v1/onboarding` `harnesses`). */
  readonly harnesses?: readonly HarnessView[];
}

const fleetConfigure = (configure: boolean, configureRefusal: string) => ({
  capability: 'fleet',
  configure,
  configureRefusal,
});

function setup(options: {
  readonly machines?: readonly Machine[];
  readonly search?: string;
  readonly silenceMs?: number;
  readonly storage?: Map<string, string>;
  readonly failAnswers?: boolean;
  /** Step ids whose answer the machine refuses (a test may empty it to let a retry through). */
  readonly failSteps?: Set<string>;
  /** Step ids the machine no longer knows (their plugin was turned off meanwhile). */
  readonly goneSteps?: ReadonlySet<string>;
  /** Machines whose steps read never answers (parked behind a passkey unlock). */
  readonly hangReads?: ReadonlySet<string>;
  /** Machines whose steps read is refused until the set is emptied. */
  readonly refuseReads?: Set<string>;
  /** Holds every steps-list read until the promise settles (the test releases it). */
  readonly holdSteps?: Promise<void>;
  readonly peerWaitMs?: number;
  /** What the machine's scan answers: nothing useful (the default), a refusal, or a Claude Code found here. */
  readonly scan?: 'fails' | 'finds' | 'plans';
  readonly report?: (message: string) => void;
  /** What `GET /v1/runtimes` answers: the runtimes this machine has (none by default). */
  readonly runtimes?: readonly {
    readonly id: string;
    readonly name: string;
    readonly harness: string;
    /** Whether the runtime can start (default true). */
    readonly available?: boolean;
  }[];
  /** What `GET /v1/git-accounts` answers: the connected accounts, or `passkey` (the step-up refusal a machine gives a read it did not ask for). Default: nothing answers. */
  readonly gitAccounts?: readonly { readonly id: string; readonly login: string }[] | 'passkey' | 'hang';
  /** What the permission files say (`GET /v1/config/file`), by file name; a missing one is an empty file. `null` refuses the read. */
  readonly configFiles?: Record<string, string | null>;
  /** What the machine says about its tools (`GET /v1/onboarding/host-tools`): rows, or `fails` when the read is refused. */
  /** What the install progress route answers (default: nothing runs). */
  readonly installProgress?: () => unknown;
  /** Called when the install route is called. */
  readonly onInstall?: () => void;
  /** What the install route answers (it may throw): the body names the tools and the command each was shown with. */
  readonly installAnswer?: (body: { harnesses: string[]; shown: { harness: string; command: string }[] }) => unknown;
  /** The command the scan plans for installing Codex (default `install codex`). */
  readonly codexCommand?: () => string;
  readonly hostTools?: readonly { id: string; label: string; state: string; needed: string; line: string }[] | 'fails';

  /** Answers the permission files and the page's own (quiet) list read by itself: a fake daemon that misbehaves as the test says. */
  readonly chaos?: (route: string, request: unknown) => Promise<unknown> | unknown;
  /** File names whose write the machine refuses (403). */
  readonly refusePut?: Set<string>;
  /** What this device may do with a change (`GET /v1/grants`): everything, unless a test says otherwise. */
  readonly grants?: () => Promise<unknown>;
  /** Holds a daemon answer until the returned promise settles (the test releases it). */
  readonly gate?: (state: string, step: string) => Promise<void> | undefined;
}) {
  const machines = options.machines ?? [fakeDaemon(A, 'Studio')];
  const answers: { daemon: string; plugin: string; step: string; state: string }[] = [];
  const reads: { daemon: string; init: unknown }[] = [];
  /** Every quiet scan the flow started, and how many steps-list reads had been asked when it started. */
  const scans: { daemon: string; at: number }[] = [];
  const arrived: { step: string; state: string }[] = [];
  const clients = new Map<string, PluginClient>();
  for (const machine of machines) {
    const client = {
      async call(route: string, request?: { params?: { plugin: string; stepId: string }; body?: { state: string } }) {
        if (route.startsWith('GET /v1/runtimes/setup/scan')) {
          scans.push({ daemon: machine.id, at: reads.length });
          if (options.scan === 'fails') throw new Error('the scan was refused');
          if (options.scan === 'plans') {
            // Claude Code installed here; Codex is not, and Ferretry can install it.
            const scan = hostScan(true);
            return {
              ...scan,
              tools: [
                ...scan.tools,
                {
                  harness: 'codex',
                  label: 'Codex',
                  installed: false,
                  install: { kind: 'runnable', command: options.codexCommand?.() ?? 'install codex' },
                },
              ],
            };
          }
          return options.scan === 'finds' ? hostScan(true) : {};
        }
        if (route === 'POST /v1/runtimes/machine/tools/install') {
          options.onInstall?.();
          if (options.installAnswer !== undefined)
            return options.installAnswer(
              (request as unknown as { body: { harnesses: string[]; shown: { harness: string; command: string }[] } })
                .body,
            );
          const harnesses = (request as { body?: { harnesses: string[] } } | undefined)?.body?.harnesses ?? [];
          return {
            outcomes: harnesses.map(harness => ({ harness, outcome: 'installed', command: 'install', output: [] })),
          };
        }
        if (route === 'GET /v1/runtimes/machine/tools/install/progress')
          return options.installProgress?.() ?? { running: false, items: [] };
        if (route === 'GET /v1/claude-code/update' || route === 'GET /v1/codex/update') return null;
        if (route === 'GET /v1/logins/presets') return REAL_PROVIDER_PRESET_CATALOG;
        if (route === 'GET /v1/git-accounts') {
          // Nothing answers by default: the closing page's read is quiet and is never an answer of the flow.
          if (options.gitAccounts === undefined) return null;
          if (options.gitAccounts === 'hang') return new Promise(() => undefined);
          if (options.gitAccounts === 'passkey')
            throw Object.assign(new Error('passkey first'), { status: 403, code: 'grant_step_up_required' });
          return options.gitAccounts;
        }
        if (route === 'GET /v1/runtimes')
          return {
            runtimes: (options.runtimes ?? []).map(({ available, ...runtime }) => ({
              ...runtime,
              launch: { available: available ?? true },
            })),
          };
        if (options.chaos !== undefined && (route === 'GET /v1/config/file' || route === 'PUT /v1/config/file'))
          return await options.chaos(route, request);
        if (route === 'GET /v1/config/file') {
          const path = (request as { query?: { path: string } } | undefined)?.query?.path ?? '';
          const text = options.configFiles?.[path];
          if (text === null) throw new Error('This machine did not answer.');
          // Test values: `HANG` never answers, `PEND` is a file with a change that waits, `BAD` is a file that does not check.
          if (text === 'HANG') return new Promise(() => undefined);
          if (text?.startsWith('PEND')) return { text: 'permissionMode: skip\n', etag: 'e1', state: 'pending' };
          if (text?.startsWith('BAD'))
            return { text: 'permissionMode: auto\nbogus: 1\n', etag: 'e1', state: 'invalid' };
          return { text: text ?? '', etag: 'e1', absolutePath: `/fy/config/${path}` };
        }
        if (route === 'GET /v1/onboarding/tools') {
          if (options.hostTools === 'fails') throw new Error('The machine did not answer.');
          return {
            platform: 'linux',
            manager: 'none',
            prelude: [],
            end: [],
            tools: (options.hostTools ?? []).map(row => ({
              id: row.id,
              label: row.label,
              use: row.line,
              need: row.needed === 'required' ? 'required' : 'recommended',
              state: row.state,
              ...(row.state === 'missing' ? { get: { byHand: row.line } } : {}),
            })),
          };
        }
        if (route === 'GET /v1/onboarding/host-tools') {
          if (options.hostTools === 'fails') throw new Error('The machine did not answer.');
          return { platform: 'linux', tools: options.hostTools ?? [] };
        }
        if (route === 'PUT /v1/config/file') {
          const body = (request as unknown as { body: { path: string; text: string } }).body;
          if (options.refusePut?.has(body.path) === true) throw Object.assign(new Error('no'), { status: 403 });
          (options.configFiles as Record<string, string | null>)[body.path] = body.text;
          return { outcome: 'applied' };
        }
        if (route === 'GET /v1/onboarding') {
          reads.push({ daemon: machine.id, init: request });
          if (options.hangReads?.has(machine.id) === true) return new Promise(() => undefined);
          if (options.refuseReads?.has(machine.id) === true) throw new Error('unreachable');
          await options.holdSteps;
          // The Permissions panel's own quiet list read may misbehave (a list that fails, is slow, or has no install fact yet).
          const quiet = (request as { quiet?: boolean } | undefined)?.quiet === true;
          const listed =
            options.chaos !== undefined && quiet
              ? ((await options.chaos(route, request)) as unknown[])
              : ((machine as Machine).harnesses ?? []);
          return {
            steps: machine.steps,
            harnesses: listed,
            complete: false,
            setUp: false,
          };
        }
        if (route === 'GET /v1/grants')
          return (await options.grants?.()) ?? { capabilities: [fleetConfigure(true, 'granted')] };
        arrived.push({ step: request?.params?.stepId ?? '', state: request?.body?.state ?? '' });
        await options.gate?.(request?.body?.state ?? '', request?.params?.stepId ?? '');
        if (options.failAnswers === true || options.failSteps?.has(request?.params?.stepId ?? '') === true)
          throw new Error('refused');
        if (options.goneSteps?.has(request?.params?.stepId ?? '') === true)
          throw Object.assign(new Error('There is no such step.'), { code: ONBOARDING_CODES.unknownStep });
        answers.push({
          daemon: machine.id,
          plugin: request?.params?.plugin ?? '',
          step: request?.params?.stepId ?? '',
          state: request?.body?.state ?? '',
        });
        return { ...machine.steps[0], state: request?.body?.state };
      },
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    noteClientDaemon(client, machine.id);
    clients.set(machine.id, client);
  }
  flowClient = clients.get(must(machines[0], 'a machine').id);
  const writes: string[] = [];
  const store = options.storage ?? new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes.push(key);
      store.set(key, value);
    },
    removeItem: (key: string) => void store.delete(key),
  };
  const harness = deviceViewHarness({ plugin: 'onboarding', fragments: [] });
  /** Every machine this device reaches; `reach(false)`: none of them for the moment, as while the shell reads a machine's list again. */
  const reach = (on: boolean, online = true, locked = false): void =>
    harness.setRows(
      on
        ? machines.map(machine =>
            fakeReachRow({
              daemon: machine.id,
              machine: machine.name,
              online,
              locked,
              client: must(clients.get(machine.id), 'a client'),
            }),
          )
        : [],
    );
  reach(true);
  const Flow = createSetupFlow(must(clients.get(must(machines[0], 'a machine').id), 'a client'), {
    storage: () => storage,
    now: () => AT,
    search: () => options.search ?? '',
    ...(options.silenceMs === undefined ? {} : { silenceMs: options.silenceMs }),
    ...(options.peerWaitMs === undefined ? {} : { peerWaitMs: options.peerWaitMs }),
    ...(options.report === undefined ? {} : { report: options.report }),
  });
  const slots = {
    'onboarding.step': [
      stepPanel('onboarding', 'name-step'),
      stepPanel('onboarding', 'appearance-step'),
      stepPanel('fake-pack', 'step'),
      stepPanel('onboarding', 'agents-step'),
      stepPanel('claude-code', 'step'),
      stepPanel('codex', 'step'),
      stepPanel('projects', 'step'),
      stepPanel('runtimes', 'step'),
      stepPanel('lessons', 'step'),
      stepPanel('warden', 'step'),
      stepPanel('voice', 'step'),
    ],
  };
  const tree = (
    <harness.Harness place="daemon">
      <WithSlotPanels slots={slots}>
        <Flow params={{}} />
      </WithSlotPanels>
    </harness.Harness>
  );
  return { tree, answers, arrived, reads, scans, writes, store, reach };
}

let view: Mounted | undefined;
afterEach(async () => {
  endFinishing(A);
  leaveNotSaved(A, new Map());
  await view?.unmount();
  view = undefined;
});

/** The page's timers are a manual clock in every test here: `later(ms)` moves it in short steps with a turn of the loop between them, so no real time passes. */
let pageClock: ManualClock | null = null;
beforeEach(() => {
  pageClock = installManualClock();
});
afterEach(() => {
  pageClock?.restore();
  pageClock = null;
});
const later = (ms: number): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    for (let left = ms; left > 0; left -= 10) {
      pageClock?.advance(Math.min(10, left));
      for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    }
  });
/** Lets the page settle; the first question (Express or Advanced?) is answered with Advanced, so every walk below is of the setup pages. */
const settle = async (): Promise<void> => {
  await later(20);
  if ((view?.container.querySelector('[data-express-go="advanced"]') ?? null) === null) return;
  await press('[data-express-go="advanced"]');
  await later(20);
};
const press = (selector: string) => interact(() => view?.container.querySelector<HTMLElement>(selector)?.click());
const next = () => press('[data-step-next]');
const pageKey = (): string | null | undefined =>
  view?.container.querySelector('[data-flow-page]')?.getAttribute('data-flow-page');
const progressText = (): string | null | undefined =>
  view?.container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext');
const buttonText = (label: string): HTMLElement | undefined =>
  [...(view?.container.querySelectorAll<HTMLElement>('button') ?? [])].find(
    button => button.textContent?.trim() === label,
  );
const click = (label: string) => interact(() => buttonText(label)?.click());
/** Every key and value a storage holds, sorted, so two moments can be compared whatever else the process wrote. */
const snapshotStorage = (area: Storage): readonly (readonly [string, string | null])[] =>
  Object.keys(area)
    .sort()
    .map(key => [key, area.getItem(key)] as const);

describe('the first question', () => {
  const machine = () => {
    const base = fakeDaemon(A, 'Studio');
    const agents = {
      ...must(base.steps[0], 'a step'),
      plugin: 'onboarding',
      id: 'agents',
      order: 2,
      stepHost: true,
      state: 'pending',
    };
    return { ...base, steps: [agents, ...base.steps] } as unknown as Machine;
  };

  it('asks Express or Advanced before anything else, and Advanced is the setup as it was, with a way back', async () => {
    const run = setup({ machines: [machine()] });
    view = await mount(run.tree);
    await later(40);
    expect(view.container.textContent).toContain('Express or Advanced?');
    expect(pageKey()).toBeUndefined();
    expect(run.answers).toEqual([]);
    await press('[data-express-go="advanced"]');
    await later(20);
    expect(pageKey()).toBe('onboarding.agents');
    await press('[data-step-back]');
    await later(20);
    expect(view.container.textContent).toContain('Express or Advanced?');
  });

  it('"Skip for now" on that question answers nothing and goes to the home of the machine', async () => {
    window.history.replaceState(null, '', '/d/fy_daemon_a/onboarding/setup');
    const run = setup({ machines: [machine()] });
    view = await mount(<RouterProvider>{run.tree}</RouterProvider>);
    await later(40);
    await press('[data-step-later]');
    await later(20);
    expect(window.location.pathname).toBe('/d/fy_daemon_a');
    expect(run.answers).toEqual([]);
  });

  it('"Skip for now" ends the setup, so the steps walked in the /start stepper are not the next setup\'s', async () => {
    window.history.replaceState(null, '', '/d/fy_daemon_a/onboarding/setup');
    sessionStorage.setItem(
      'fy.start.walked.v1',
      JSON.stringify({ v: 1, at: Date.now(), labels: ['Computer', 'Install', 'Pair'] }),
    );
    const run = setup({ machines: [machine()] });
    view = await mount(<RouterProvider>{run.tree}</RouterProvider>);
    await later(40);
    expect(sessionStorage.getItem('fy.start.walked.v1')).not.toBeNull();
    await press('[data-step-later]');
    await later(20);
    expect(sessionStorage.getItem('fy.start.walked.v1')).toBeNull();
  });
});

describe('the setup flow', () => {
  it('draws one page at a time, the machine first, and goes on and back', async () => {
    const run = setup({});
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('onboarding.name');
    expect(view.container.querySelectorAll('[data-flow-page]')).toHaveLength(1);
    expect(view.container.querySelector('[data-step-back]')).toBeNull();
    await next();
    expect(pageKey()).toBe('fake-pack.welcome');
    expect(progressText()).toStartWith('Step 2 of 6 · Fake Pack');
    await next();
    expect(pageKey()).toBe('fake-pack.choose');
    await press('[data-step-back]');
    expect(pageKey()).toBe('fake-pack.welcome');
    expect(view.container.querySelector('[data-flow-page]')?.getAttribute('data-direction')).toBe('back');
  });

  it('the first page says which machine this is in the place of its line, and no later page does', async () => {
    view = await mount(setup({}).tree);
    await settle();
    const lineOf = () => view?.container.querySelector('.fy-spf__line')?.textContent ?? null;
    // The "Connected to <machine>" toast is not drawn on setup pages, so the first page says it: the machine's name as the app shows it.
    expect(lineOf()).toBe('Connected to Studio.');
    await next();
    await settle();
    expect(lineOf()).toBeNull();
  });

  it('draws no chrome of its own beyond the frame: no nav, no drawer', async () => {
    view = await mount(setup({}).tree);
    await settle();
    expect(view.container.querySelector('nav')).toBeNull();
    expect(view.container.querySelector('[data-living-background]')).not.toBeNull();
  });

  it('a page that skips itself draws nothing and the progress total stays: the passed page is still counted', async () => {
    view = await mount(setup({}).tree);
    await settle();
    await next();
    await click('Everything');
    await next(); // welcome -> choose, which sees mode "everything" and skips
    await settle();
    expect(pageKey()).toBe('fake-pack.finish');
    expect(progressText()).toStartWith('Step 4 of 6 · Fake Pack');
    // Back never lands on the skipped page.
    await press('[data-step-back]');
    expect(pageKey()).toBe('fake-pack.welcome');
  });

  it('keeps the segment memory in memory only: no storage write carries it', async () => {
    // Another test file in the same process may have left entries: what is asserted is that THIS run added or changed none.
    const before = [snapshotStorage(window.localStorage), snapshotStorage(window.sessionStorage)];
    const run = setup({});
    view = await mount(run.tree);
    await settle();
    await next();
    await click('Everything');
    await next();
    await settle();
    expect(run.writes.filter(key => key !== CLIENT_LEDGER_KEY && key !== CLIENT_LATER_KEY)).toEqual([]);
    expect([...run.store.values()].join('')).not.toContain('everything');
    expect([snapshotStorage(window.localStorage), snapshotStorage(window.sessionStorage)]).toEqual(before);
  });

  it('records a daemon step on the machine when Next follows its answer, and Later records later', async () => {
    const run = setup({});
    view = await mount(run.tree);
    await settle();
    await next(); // name: Next is "done"
    await settle();
    await next(); // welcome
    await click('Skip for now'); // choose: later
    await settle();
    expect(run.answers).toEqual([
      { daemon: A, plugin: 'onboarding', step: 'name', state: 'done' },
      { daemon: A, plugin: 'fake-pack', step: 'welcome', state: 'done' },
      { daemon: A, plugin: 'fake-pack', step: 'choose', state: 'later' },
    ]);
  });

  it('a client page answered writes the device ledger; one left for later writes the later list', async () => {
    const run = setup({ search: '?phase=client' });
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('onboarding.appearance');
    await next();
    await click('Skip for now');
    await settle();
    expect(run.answers).toEqual([]); // client steps are never recorded on the machine
    const ledger = JSON.parse(run.store.get(CLIENT_LEDGER_KEY) ?? '{}') as { steps: Record<string, unknown> };
    expect(Object.keys(ledger.steps)).toEqual(['onboarding.appearance']);
    expect(Object.keys((JSON.parse(run.store.get(CLIENT_LATER_KEY) ?? '{}') as { steps: object }).steps)).toEqual([
      'fake-pack.look',
    ]);
  });

  it('the Pair journey asks only this device; a client page already on the ledger is skipped', async () => {
    const store = new Map<string, string>([
      [CLIENT_LEDGER_KEY, JSON.stringify({ format: 1, steps: { 'onboarding.appearance': { at: AT, daemons: [A] } } })],
    ]);
    view = await mount(setup({ search: '?phase=client', storage: store }).tree);
    await settle();
    expect(pageKey()).toBe('fake-pack.look');
    expect(progressText()).toStartWith('Step 1 of 1 · This device');
  });

  it('resumes at the first page the machine has no answer for', async () => {
    const machine = fakeDaemon(A, 'Studio');
    const answered = {
      ...machine,
      steps: machine.steps.map(step => (step.id === 'name' ? { ...step, state: 'done' as const } : step)),
    };
    view = await mount(setup({ machines: [answered] }).tree);
    await settle();
    expect(pageKey()).toBe('fake-pack.welcome');
  });

  it('says "Only on <machine>" for a client page only some paired machines carry', async () => {
    const both = fakeDaemon(A, 'Studio');
    const bare = fakeDaemon(B, 'Laptop', { withFake: false });
    view = await mount(setup({ machines: [both, bare], search: '?phase=client' }).tree);
    await settle();
    expect(pageKey()).toBe('onboarding.appearance');
    expect(view.container.querySelector('[data-only-on]')).toBeNull(); // every machine has it
    await next();
    expect(pageKey()).toBe('fake-pack.look');
    expect(view.container.querySelector('[data-only-on]')?.textContent).toBe('Only on Studio');
  });

  it('a failed answer does not hold the person on the page: it moves on and says so, with Try again', async () => {
    view = await mount(setup({ failAnswers: true }).tree);
    await settle();
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.welcome');
    expect(view.container.querySelector('[data-flow-unsaved]')?.textContent).toContain('That answer was not saved');
  });

  it('a step whose plugin was turned off meanwhile is as good as answered: it moves on, once, and says nothing', async () => {
    const run = setup({ goneSteps: new Set(['name']) });
    view = await mount(run.tree);
    await settle();
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.welcome');
    expect(view.container.querySelector('[data-flow-unsaved]')).toBeNull();
    expect(run.arrived.map(each => each.step)).toEqual(['name']);
  });

  it('closes with what was set up, and a quiet Settings link for each segment left for later', async () => {
    view = await mount(setup({}).tree);
    await settle();
    await next(); // name: done
    await click('Skip for now'); // welcome: later
    await next(); // choose (skips itself only with mode everything: here it shows) -> done via Next
    await next(); // finish
    await next(); // appearance
    await next(); // look
    await settle();
    // It names the plugin (the progress bar's own name for it), never a page title.
    const summary = view.container.querySelector('[data-onboarding-summary-set]')?.textContent ?? '';
    expect(summary).toMatch(/^This machineFake Pack/u);
    expect(summary).not.toContain('Name this machine');
    expect(summary).not.toContain('Onboarding');
    // This device's own pages are in the summary too, named by their title, and the skipped one is a real button-link to Settings.
    expect(summary).toMatch(/This device\w/u);
    expect(view.container.querySelector('[data-onboarding-later-link="fake-pack"]')?.textContent).toMatch(
      /Set up|Finish/u,
    );
    expect(view.container.querySelector('[data-onboarding-later-link="fake-pack"]')?.getAttribute('href')).toBe(
      '/d/fy_daemon_a/settings/fake-pack',
    );
    // Past conversations are never asked about: one quiet line says where they stay.
    expect(view.container.querySelector('[data-flow-end-conversations]')?.textContent).toBe(
      'Past conversations stay where they are and show in History.',
    );
  });

  it('ends on the last page of the run', async () => {
    view = await mount(setup({ search: '?phase=client' }).tree);
    await settle();
    await next();
    await next();
    await settle();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
  });

  it('sends a skipped device page, and the closing Settings link of a device-only run, INSIDE the machine’s Settings', async () => {
    view = await mount(setup({ search: '?phase=client' }).tree);
    await settle();
    await click('Skip for now'); // appearance: later
    await next(); // look
    await next(); // finish
    await settle();
    const hrefOf = (selector: string) => view?.container.querySelector(selector)?.getAttribute('href');
    expect(hrefOf('[data-onboarding-later-link="onboarding"]')).toBe('/d/fy_daemon_a/settings/appearance');
    expect(hrefOf('[data-onboarding-open-settings]')).toBe('/d/fy_daemon_a/settings/device');
  });
});

describe('a page under its loading cover', () => {
  const only = (key: string, plugin = 'fake-pack') => {
    const id = key.split('.')[1] ?? key;
    return [
      {
        plugin,
        id,
        title: 'Slow thing',
        order: 1,
        side: 'daemon' as const,
        stepHost: true as const,
        state: 'pending' as const,
      },
    ];
  };
  const slow = (key: string, silenceMs: number) =>
    setup({ machines: [{ id: A, name: 'Studio', steps: only(key) }], silenceMs });

  it('shows the cover and locks Next until the page says it is ready', async () => {
    view = await mount(slow('fake-pack.silent', 10_000).tree);
    await settle();
    expect(view.container.querySelector('[data-flow-cover]')).not.toBeNull();
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(true);
    expect(view.container.querySelector('[data-flow-silent]')).toBeNull();
  });

  it('after a silence it offers to skip the step, and skipping moves on', async () => {
    view = await mount(slow('fake-pack.silent', 30).tree);
    await settle();
    await later(60);
    expect(view.container.querySelector('[data-flow-silent]')?.textContent).toContain('Still checking');
    await press('[data-flow-skip]');
    await settle();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
  });

  it('a busy page locks Next and says what is happening', async () => {
    view = await mount(slow('fake-pack.busy', 10_000).tree);
    await settle();
    expect(view.container.querySelector('[data-flow-busy]')?.textContent).toBe('Installing…');
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(true);
  });
});

describe('Later is not final', () => {
  it('Later → Back → Next records done on the machine, once, after the later', async () => {
    const run = setup({});
    view = await mount(run.tree);
    await settle();
    await next(); // name
    await settle();
    await click('Skip for now'); // welcome: later
    await settle();
    expect(pageKey()).toBe('fake-pack.choose');
    await press('[data-step-back]');
    expect(pageKey()).toBe('fake-pack.welcome');
    await next(); // welcome: done
    await settle();
    await press('[data-step-back]');
    await next(); // again: nothing new is written
    await settle();
    expect(run.answers.filter(answer => answer.step === 'welcome').map(answer => answer.state)).toEqual([
      'later',
      'done',
    ]);
  });

  it('Later → Back → Next on a client page moves it from the later list onto the device ledger', async () => {
    const run = setup({ search: '?phase=client' });
    view = await mount(run.tree);
    await settle();
    await click('Skip for now'); // appearance: later
    await settle();
    expect(pageKey()).toBe('fake-pack.look');
    expect(Object.keys((JSON.parse(run.store.get(CLIENT_LATER_KEY) ?? '{}') as { steps: object }).steps)).toEqual([
      'onboarding.appearance',
    ]);
    expect(run.store.get(CLIENT_LEDGER_KEY)).toBeUndefined();
    await press('[data-step-back]');
    expect(pageKey()).toBe('onboarding.appearance');
    await next();
    await settle();
    const ledger = JSON.parse(run.store.get(CLIENT_LEDGER_KEY) ?? '{}') as { steps: Record<string, unknown> };
    expect(Object.keys(ledger.steps)).toEqual(['onboarding.appearance']);
    await press('[data-step-back]');
    await next(); // a repeat writes nothing more
    const ledgerWrites = run.writes.filter(key => key === CLIENT_LEDGER_KEY);
    expect(ledgerWrites).toHaveLength(1);
  });
});

describe('answers the machine did not take', () => {
  const walkToEnd = async (): Promise<void> => {
    for (let count = 0; count < 6; count += 1) {
      await next();
      await settle();
    }
  };
  const unsavedSteps = (): (string | null)[] =>
    [...(view?.container.querySelectorAll('[data-flow-end] [data-flow-unsaved-step]') ?? [])].map(item =>
      item.getAttribute('data-flow-unsaved-step'),
    );

  it('keeps each failed answer per step to the end screen, which names them with one Try all again', async () => {
    const failSteps = new Set(['name', 'finish']);
    const run = setup({ failSteps });
    view = await mount(run.tree);
    await settle();
    await walkToEnd();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
    // choose and welcome were saved after name failed: they did not clear the name's failure.
    const [, second = ''] = unsavedSteps();
    expect(unsavedSteps()).toEqual(['Machine name', second]);
    expect(view.container.querySelector('[data-flow-end] [role="alert"]')?.textContent).toContain('2 answers');
    expect(view.container.querySelectorAll('[data-flow-retry-save]')).toHaveLength(1);
    expect(view.container.querySelector('[data-flow-retry-save]')?.textContent).toBe('Try all again');
    // Both are sent; only the one the machine took leaves the list.
    failSteps.delete('name');
    await press('[data-flow-retry-save]');
    await settle();
    expect(unsavedSteps()).toEqual([second]);
    expect(view.container.querySelector('[data-flow-retry-save]')?.textContent).toBe('Try again');
    expect(run.answers.filter(answer => answer.step === 'name')).toEqual([
      { daemon: A, plugin: 'onboarding', step: 'name', state: 'done' },
    ]);
    failSteps.delete('finish');
    await press('[data-flow-retry-save]');
    await settle();
    expect(unsavedSteps()).toEqual([]);
    expect(view.container.querySelector('[data-onboarding-summary]')).not.toBeNull();
  });

  it('a machine that is away is said, with nothing to press, and what it did not take is sent by itself when it is back', async () => {
    const failSteps = new Set(['name', 'finish']);
    const run = setup({ failSteps });
    view = await mount(run.tree);
    await settle();
    await walkToEnd();
    const says = (): string => view?.container.textContent ?? '';
    await interact(() => run.reach(true, false));
    await later(2_900);
    expect(says()).not.toContain('Studio does not answer');
    await later(200);
    expect(says()).toContain('Studio does not answer');
    expect(says()).toContain('Stay on this page: your answers are saved as soon as it is back.');
    // While staying is the better choice, the way out is an ordinary button.
    const wayOut = (): string | null | undefined =>
      view?.container.querySelector('[data-step-next]')?.getAttribute('data-variant');
    expect(wayOut()).toBeNull();
    expect(says()).not.toContain('Checking this machine');
    expect(unsavedSteps()).toHaveLength(2);
    expect(view.container.querySelector('[data-flow-retry-save]')).toBeNull();
    failSteps.clear();
    await interact(() => run.reach(true));
    await later(100);
    expect(unsavedSteps()).toEqual([]);
    expect(says()).not.toContain('Studio does not answer');
    expect(run.answers.filter(answer => ['name', 'finish'].includes(answer.step))).toHaveLength(2);
    expect(wayOut()).toBe('primary');
  });

  /** The walk to the end with one answer not saved, and the machine gone for good after it. */
  const endThenAway = async (options: Parameters<typeof setup>[0], walk = walkToEnd) => {
    const run = setup(options);
    view = await mount(run.tree);
    await settle();
    await walk();
    await interact(() => run.reach(true, false));
    await later(3_100);
    return { run, sent: run.arrived.length };
  };

  it('the first send after the return may still be lost with the old connection: it is sent once more, and never a third time', async () => {
    let lost = 0;
    const { run, sent } = await endThenAway({
      gate: async (_state, step) => {
        if (step !== 'name' || lost === 2) return;
        lost += 1;
        throw new Error('the connection died');
      },
    });
    expect(lost).toBe(1);
    await interact(() => run.reach(true));
    await later(200);
    expect(lost).toBe(2);
    expect(run.arrived.length - sent).toBe(2);
    expect(unsavedSteps()).toEqual([]);
    await view?.unmount();

    const refused = await endThenAway({ failSteps: new Set(['name']) });
    await interact(() => refused.run.reach(true));
    await later(5_000);
    expect(refused.run.arrived.length - refused.sent).toBe(2);
    expect(unsavedSteps()).toHaveLength(1);
    expect(view?.container.querySelector('[data-flow-retry-save]')).not.toBeNull();
    // It is there again and one answer is open: nothing is "checked" for good.
    expect(view?.container.textContent).not.toContain('Checking this machine');
  });

  it('a machine that is back but locked is sent nothing until it is unlocked', async () => {
    const failSteps = new Set(['name']);
    const { run, sent } = await endThenAway({ failSteps });
    failSteps.clear();
    await interact(() => run.reach(true, true, true));
    await later(5_000);
    expect(run.arrived).toHaveLength(sent);
    await interact(() => run.reach(true));
    await later(100);
    expect(run.arrived.length - sent).toBe(1);
    expect(unsavedSteps()).toEqual([]);
  });

  it('locked again after a return: an answer that fails is not sent by itself, so a refused passkey prompt does not come back', async () => {
    const failSteps = new Set<string>();
    const run = setup({ failSteps });
    view = await mount(run.tree);
    await settle();
    await interact(() => run.reach(true, false));
    await later(3_100);
    await interact(() => run.reach(true));
    await later(20);
    await interact(() => run.reach(true, true, true));
    failSteps.add('name');
    await next(); // name: the person's own send
    await later(5_000);
    const names = (): number => run.arrived.filter(answer => answer.step === 'name').length;
    expect(names()).toBe(1);
    failSteps.clear();
    await interact(() => run.reach(true));
    await later(100);
    expect(names()).toBe(2);
    expect(view.container.querySelector('[data-flow-unsaved]')).toBeNull();
  });

  it('a "later" that waited here never goes over what another device finished meanwhile', async () => {
    for (const elsewhere of [true, false]) {
      const machine = fakeDaemon(A, 'Studio');
      const failSteps = new Set(['welcome']);
      const { run, sent } = await endThenAway({ machines: [machine], failSteps }, async () => {
        await next(); // name
        await settle();
        await click('Skip for now'); // welcome
        await settle();
        await walkToEnd();
      });
      expect(unsavedSteps()).toHaveLength(1);
      if (elsewhere) {
        const steps = machine.steps as unknown as { id: string; state: string }[];
        for (const [index, step] of steps.entries())
          if (step.id === 'welcome') steps[index] = { ...step, state: 'done' };
      }
      failSteps.clear();
      await interact(() => run.reach(true));
      await later(100);
      expect(run.arrived.slice(sent)).toEqual(elsewhere ? [] : [{ step: 'welcome', state: 'later' }]);
      expect(unsavedSteps()).toEqual([]);
      await view?.unmount();
    }
  });

  for (const failing of [['name'], []])
    it(`left by the main button with ${failing.length} answers not saved: the next page can say which`, async () => {
      const run = setup({ failSteps: new Set(failing) });
      view = await mount(<RouterProvider>{run.tree}</RouterProvider>);
      await settle();
      await walkToEnd();
      expect(unsavedSteps()).toHaveLength(failing.length);
      await press('[data-step-next]');
      const said = [...(readNotSaved().get(A)?.values() ?? [])];
      leaveNotSaved(A, new Map());
      expect(said).toEqual(failing.length === 0 ? [] : ['Machine name']);
    });

  it('the project and the conversation button are ways off the page too', async () => {
    let left = 0;
    view = await mount(
      <ScreenHrefProvider href={(daemon, plugin, id) => `/d/${daemon}/${plugin}/${id}`}>
        <RouterProvider>
          <EndPage daemon={A} onBack={undefined} summary={[]} onLeave={() => (left += 1)} />
        </RouterProvider>
      </ScreenHrefProvider>,
    );
    for (const [index, button] of ['[data-flow-end-project]', '[data-flow-end-alternative]'].entries()) {
      expect(view.container.querySelector(button)).not.toBeNull();
      await press(button);
      expect(left).toBe(index + 1);
    }
  });

  it('a step the machine has after all loses its name when the setup is opened again', async () => {
    const machine = fakeDaemon(A, 'Studio');
    const name = must(
      machine.steps.find(step => step.id === 'name'),
      'the name step',
    );
    const answered = {
      ...machine,
      steps: machine.steps.map(step => (step.id === 'name' ? { ...step, state: 'done' as const } : step)),
    };
    leaveNotSaved(A, new Map([[`${name.plugin}.${name.id}`, 'Machine name']]));
    view = await mount(setup({ machines: [answered] }).tree);
    await settle();
    const said = readNotSaved().get(A);
    leaveNotSaved(A, new Map());
    expect(said).toBeUndefined();
  });

  it('left with everything saved, an older line goes away', async () => {
    const run = setup({});
    view = await mount(<RouterProvider>{run.tree}</RouterProvider>);
    await settle();
    await walkToEnd();
    leaveNotSaved(A, new Map([['fake-pack.other', 'Other']]));
    await press('[data-step-next]');
    const said = readNotSaved().get(A);
    leaveNotSaved(A, new Map());
    expect(said).toBeUndefined();
  });

  it('a machine that locked itself while it was away is sent nothing before the unlock, even before the page knows of the lock', async () => {
    const failSteps = new Set(['name']);
    let unlock: (rows: unknown) => void = () => undefined;
    const run = setup({ failSteps, grants: () => new Promise(resolve => (unlock = resolve)) });
    view = await mount(run.tree);
    await settle();
    await walkToEnd();
    await interact(() => run.reach(true, false));
    await later(3_100);
    failSteps.clear();
    const before = run.arrived.length;
    await interact(() => run.reach(true));
    await later(5_000);
    expect(run.arrived).toHaveLength(before);
    expect(unsavedSteps()).toHaveLength(1);
    await interact(() => unlock({ capabilities: [fleetConfigure(true, 'granted')] }));
    await later(100);
    expect(run.arrived.slice(before).map(answer => answer.step)).toEqual(['name']);
    expect(unsavedSteps()).toEqual([]);
  });

  it('a machine that asks for a passkey for every act is sent nothing by itself: the answers wait for Try all again', async () => {
    const failSteps = new Set(['name']);
    const run = setup({
      failSteps,
      grants: async () => ({ capabilities: [fleetConfigure(false, 'step-up-required')] }),
    });
    view = await mount(run.tree);
    await settle();
    await walkToEnd();
    await interact(() => run.reach(true, false));
    await later(3_100);
    failSteps.clear();
    const before = run.arrived.length;
    await interact(() => run.reach(true));
    await later(5_000);
    expect(run.arrived).toHaveLength(before);
    expect(unsavedSteps()).toHaveLength(1);
    await press('[data-flow-retry-save]');
    await settle();
    expect(unsavedSteps()).toEqual([]);
  });

  it('a page that skipped itself and whose record was not taken: the end never says "You\'re set."', async () => {
    const run = setup({ failSteps: new Set(['choose']) });
    view = await mount(run.tree);
    await settle();
    await next();
    await click('Everything');
    for (let pages = 0; pages < 8 && view.container.querySelector('[data-flow-end]') === null; pages += 1) {
      await next();
      await settle();
    }
    expect(run.arrived.filter(answer => answer.step === 'choose').map(answer => answer.state)).toContain('skipped');
    expect(unsavedSteps()).toHaveLength(1);
    expect(view.container.querySelector('.fy-spf__title')?.textContent).toBe('Setup is partly done');
  });

  it('a short drop is not said, and what was not saved goes out again by itself', async () => {
    const failSteps = new Set(['name']);
    const run = setup({ failSteps });
    view = await mount(run.tree);
    await settle();
    await walkToEnd();
    expect(view.container.textContent).toContain('Setup is partly done');
    expect(view.container.textContent).not.toContain("You're set");
    failSteps.clear();
    await interact(() => run.reach(true, false));
    await later(1_000);
    expect(view.container.textContent).not.toContain('Studio does not answer');
    expect(unsavedSteps()).toHaveLength(1);
    await interact(() => run.reach(true));
    await later(100);
    expect(unsavedSteps()).toEqual([]);
  });

  it('one successful answer does not clear an earlier failure on the page either', async () => {
    const failSteps = new Set(['name']);
    view = await mount(setup({ failSteps }).tree);
    await settle();
    await next(); // name fails
    await settle();
    await next(); // welcome saves
    await settle();
    expect(view.container.querySelector('[data-flow-unsaved]')?.textContent).toContain('That answer was not saved');
  });
});

describe('a page that is still working, and a page that has gone', () => {
  const two = (first: string, second: string) =>
    setup({
      machines: [
        {
          id: A,
          name: 'Studio',
          steps: [first, second].map((id, index) => ({
            plugin: 'fake-pack',
            id,
            title: id,
            order: index + 1,
            side: 'daemon' as const,
            stepHost: true as const,
            state: 'pending' as const,
          })),
        },
      ],
    });

  it('locks Next, Back and Later while a save is slow, and the late save moves on exactly one page', async () => {
    view = await mount(two('slowsave', 'after').tree);
    await settle();
    expect(pageKey()).toBe('fake-pack.slowsave');
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(true);
    expect(view.container.querySelector<HTMLButtonElement>('[data-flow-later]')?.disabled).toBe(true);
    await next(); // a locked button does nothing
    await settle();
    expect(pageKey()).toBe('fake-pack.slowsave');
    await interact(() => slow.finish());
    await settle();
    expect(pageKey()).toBe('fake-pack.after');
  });

  it('ignores a navigation callback from a page the run has already left', async () => {
    view = await mount(two('stale', 'after').tree);
    await settle();
    expect(pageKey()).toBe('fake-pack.stale');
    const host = stale.host;
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.after');
    await interact(() => host?.next()); // the old page's late call: ignored
    await interact(() => host?.back());
    await interact(() => host?.skip('not-needed'));
    await settle();
    expect(pageKey()).toBe('fake-pack.after');
    expect(view.container.querySelector('[data-flow-end]')).toBeNull();
  });
});

describe('a legacy page beside a StepHost page', () => {
  it('draws the legacy page with no cover and Next enabled, records done on Next, and still covers the StepHost page', async () => {
    const run = setup({
      machines: [
        {
          id: A,
          name: 'Studio',
          steps: [
            { plugin: 'fake-pack', id: 'legacy', title: 'Legacy', order: 1, side: 'daemon', state: 'pending' },
            {
              plugin: 'fake-pack',
              id: 'silent',
              title: 'Silent',
              order: 2,
              side: 'daemon',
              stepHost: true,
              state: 'pending',
            },
          ],
        },
      ],
      silenceMs: 10_000,
    });
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('fake-pack.legacy');
    expect(view.container.querySelector('[data-flow-cover]')).toBeNull();
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(false);
    expect(view.container.textContent).toContain('an old page that never calls ready');
    await next();
    await settle();
    expect(run.answers).toEqual([{ daemon: A, plugin: 'fake-pack', step: 'legacy', state: 'done' }]);
    expect(pageKey()).toBe('fake-pack.silent');
    expect(view.container.querySelector('[data-flow-cover]')).not.toBeNull();
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(true);
  });
});

const twoMachines = (): Machine[] => [
  { ...fakeDaemon(A, 'Studio'), id: A, name: 'Studio' },
  { ...fakeDaemon(B, 'Laptop'), id: B, name: 'Laptop' },
];

describe('another paired machine never holds the setup', () => {
  it('draws the first page once the other machine has had its grace, though its read never answers', async () => {
    const run = setup({ machines: twoMachines(), hangReads: new Set([B]), peerWaitMs: 30 });
    view = await mount(run.tree);
    await settle();
    await settle();
    expect(pageKey()).toBe('onboarding.name');
    expect(run.reads.map(read => read.daemon).sort()).toEqual([A, B]);
  });

  it('a setup retry asks for the interactive unlock on the machine being set up only', async () => {
    const refuse = new Set([A]);
    const run = setup({ machines: twoMachines(), hangReads: new Set([B]), refuseReads: refuse, peerWaitMs: 30 });
    view = await mount(run.tree);
    await settle();
    expect(view.container.querySelector('[data-flow-failed]')).not.toBeNull();
    refuse.delete(A);
    await press('[data-flow-retry]');
    await settle();
    await settle();
    expect(pageKey()).toBe('onboarding.name');
    const retried = run.reads.slice(-2);
    expect(retried.find(read => read.daemon === A)?.init).toEqual({ quiet: false });
    expect(retried.find(read => read.daemon === B)?.init).toEqual({});
  });
});

describe('answers go out one at a time per step', () => {
  it('Later → Back → Next sends done only after the later has landed', async () => {
    const held: (() => void)[] = [];
    const run = setup({
      gate: (state, step) =>
        state === 'later' && step === 'welcome'
          ? new Promise<void>(resolve => {
              held.push(resolve);
            })
          : undefined,
    });
    view = await mount(run.tree);
    await settle();
    await next(); // name
    await settle();
    await click('Skip for now'); // welcome: later is held in flight
    await settle();
    await press('[data-step-back]');
    await next(); // welcome: done is queued behind it
    await settle();
    expect(run.arrived.filter(answer => answer.step === 'welcome')).toEqual([{ step: 'welcome', state: 'later' }]);
    await interact(() => {
      for (const release of held) release();
    });
    await settle();
    expect(run.arrived.filter(answer => answer.step === 'welcome').map(answer => answer.state)).toEqual([
      'later',
      'done',
    ]);
  });

  it('a newer intent replaces the queued one, and a failed later is not resent after a newer done', async () => {
    const failSteps = new Set(['welcome']);
    const run = setup({ failSteps });
    view = await mount(run.tree);
    await settle();
    await next(); // name
    await settle();
    await click('Skip for now'); // welcome: later is refused
    await settle();
    expect(view.container.querySelector('[data-flow-unsaved]')).not.toBeNull();
    failSteps.delete('welcome');
    await press('[data-step-back]');
    await next(); // welcome: done goes out and lands
    await settle();
    expect(view.container.querySelector('[data-flow-unsaved]')).toBeNull();
    // There is nothing left to retry: the failed later was withdrawn by the newer intent.
    expect(run.answers.filter(answer => answer.step === 'welcome').map(answer => answer.state)).toEqual(['done']);
  });
});

describe('a flagless page that calls the host', () => {
  it('is reported once per kind of call, and still works', async () => {
    const reports: string[] = [];
    const run = setup({
      report: message => reports.push(message),
      machines: [
        {
          id: A,
          name: 'Studio',
          steps: [{ plugin: 'fake-pack', id: 'forgot', title: 'Forgot', order: 1, side: 'daemon', state: 'pending' }],
        },
      ],
    });
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('fake-pack.forgot');
    expect(reports).toEqual([
      'onboarding: fake-pack.forgot called step.ready() but its manifest entry does not declare stepHost: true',
    ]);
  });

  it('a page that declares stepHost is never reported', async () => {
    const reports: string[] = [];
    view = await mount(setup({ report: message => reports.push(message) }).tree);
    await settle();
    expect(reports).toEqual([]);
  });
});

describe('a page that is not needed for this run (contract rule 7)', () => {
  const importLike = (answered: readonly string[] = []): Machine => ({
    id: A,
    name: 'Studio',
    steps: ['pick', 'alpha', 'beta', 'run'].map((id, index) => ({
      plugin: 'fake-pack',
      id,
      title: id,
      order: index + 1,
      side: 'daemon' as const,
      group: 'Fake Pack',
      stepHost: true,
      state: answered.includes(id) ? ('done' as const) : ('pending' as const),
    })),
  });
  const chooseMode = (label: string) => click(label);
  const textOf = (): string => view?.container.textContent ?? '';

  it('Everything is ONE page: the next page is the run page, and the passed-over pages stay counted (the total never moves)', async () => {
    const run = setup({ machines: [importLike()] });
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('fake-pack.pick');
    await chooseMode('Pick everything');
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.run');
    expect(progressText()).toStartWith('Step 4 of 4 · Fake Pack');
    // Back goes to the last page actually shown: not alpha or beta, which drew nothing.
    await press('[data-step-back]');
    expect(pageKey()).toBe('fake-pack.pick');
  });

  it('nothing is recorded for a page that is not needed: no answer on the machine, no write on the device', async () => {
    const run = setup({ machines: [importLike()] });
    view = await mount(run.tree);
    await settle();
    await chooseMode('Pick everything');
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.run');
    expect(run.answers).toEqual([{ daemon: A, plugin: 'fake-pack', step: 'pick', state: 'done' }]);
    expect(run.arrived).toEqual([{ step: 'pick', state: 'done' }]);
    expect(run.writes).toEqual([]);
  });

  it('only when the run ENDS is a page still passed over recorded (skipped), so the machine is not left pending', async () => {
    const run = setup({ machines: [importLike()] });
    view = await mount(run.tree);
    await settle();
    await chooseMode('Pick everything');
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.run');
    expect(run.arrived).toEqual([{ step: 'pick', state: 'done' }]); // mid-run: nothing for alpha or beta
    await next(); // the run page: the run ends
    await settle();
    expect(pageKey()).toBeUndefined();
    expect(run.arrived.slice(0, 2)).toEqual([
      { step: 'pick', state: 'done' },
      { step: 'run', state: 'done' },
    ]);
    expect(run.arrived.slice(2).sort((a, b) => a.step.localeCompare(b.step))).toEqual([
      { step: 'alpha', state: 'skipped' },
      { step: 'beta', state: 'skipped' },
    ]);
    // The machine now reads as finished, and the step opener (which reopens the run for any pending machine step) stays shut.
    const after = importLike().steps.map(step => ({
      ...step,
      state: (run.answers.findLast(answer => answer.step === step.id)?.state ?? 'pending') as typeof step.state,
    }));
    expect(isComplete(after)).toBe(true);
    expect(after.filter(step => sideOf(step) === 'daemon' && step.state === 'pending')).toEqual([]);
    // Back from the end -> Choose: the pages are asked again, and a real answer replaces the skip.
    await press('[data-step-back]');
    await press('[data-step-back]');
    expect(pageKey()).toBe('fake-pack.pick');
    await chooseMode('Pick choose');
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.alpha');
    await next();
    await settle();
    expect(run.answers.filter(answer => answer.step === 'alpha').map(answer => answer.state)).toEqual([
      'skipped',
      'done',
    ]);
  });

  it('Back -> Choose: the answer changed, so the pages are asked again and appear; Back from the run page lands on the last of them', async () => {
    const run = setup({ machines: [importLike()] });
    view = await mount(run.tree);
    await settle();
    await chooseMode('Pick everything');
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.run');
    await press('[data-step-back]');
    await chooseMode('Pick choose');
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.alpha');
    expect(textOf()).toContain('Alpha checklist');
    expect(progressText()).toStartWith('Step 2 of 4 · Fake Pack');
    await next();
    expect(pageKey()).toBe('fake-pack.beta');
    await next();
    expect(pageKey()).toBe('fake-pack.run');
    await press('[data-step-back]');
    expect(pageKey()).toBe('fake-pack.beta');
    // Customize BEFORE the end records the real answers on the pages, and never a skip.
    expect(run.answers.filter(answer => answer.step === 'alpha' || answer.step === 'beta')).toEqual([
      { daemon: A, plugin: 'fake-pack', step: 'alpha', state: 'done' },
      { daemon: A, plugin: 'fake-pack', step: 'beta', state: 'done' },
    ]);
    // And back to Everything again passes them over again.
    await press('[data-step-back]');
    await press('[data-step-back]');
    expect(pageKey()).toBe('fake-pack.pick');
    await chooseMode('Pick everything');
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.run');
  });

  it('a reload mid-run starts with no marks: the page asks again, and then the run passes over the rest', async () => {
    const reloaded = (): ReturnType<typeof setup> => setup({ machines: [importLike(['pick'])] });
    let run = reloaded();
    view = await mount(run.tree);
    await settle();
    // The choice is answered on the machine but its memory is gone: alpha asks again (no mark survived the reload).
    expect(pageKey()).toBe('fake-pack.alpha');
    expect(textOf()).toContain('Ask everything');
    await view.unmount();
    run = reloaded();
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('fake-pack.alpha');
    await chooseMode('Ask everything');
    await settle();
    // The page that asked was SHOWN, so its later `notNeeded()` is ignored: it stays, writes nothing, and only Next moves on.
    expect(pageKey()).toBe('fake-pack.alpha');
    expect(run.arrived).toEqual([]);
    expect(run.answers).toEqual([]);
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.run');
    expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['alpha:done']);
  });
});

describe('Next saves the choice (contract rule 8, r11 O1)', () => {
  const steps = (...ids: string[]) =>
    setup({
      machines: [
        {
          id: A,
          name: 'Studio',
          steps: ids.map((id, index) => ({
            plugin: 'fake-pack',
            id,
            title: id,
            order: index + 1,
            side: 'daemon' as const,
            stepHost: true as const,
            state: 'pending' as const,
          })),
        },
      ],
    });
  const errorText = (): string | null | undefined =>
    view?.container.querySelector('[data-flow-commit-error]')?.textContent;

  it('runs the registered save once on Next, records done once and moves on', async () => {
    saves.runs = 0;
    const run = steps('save', 'after');
    view = await mount(run.tree);
    await settle();
    expect(saves.runs).toBe(0);
    await next();
    await settle();
    expect(saves.runs).toBe(1);
    expect(pageKey()).toBe('fake-pack.after');
    expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['save:done']);
  });

  it('a rejected save keeps the page, shows the error, records nothing, and Next runs the save again', async () => {
    saves.runs = 0;
    saves.rejectWith = 'The machine said no.';
    const run = steps('save', 'after');
    view = await mount(run.tree);
    await settle();
    await next();
    await settle();
    expect(saves.runs).toBe(1);
    expect(pageKey()).toBe('fake-pack.save');
    expect(errorText()).toBe('The machine said no.');
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(false);
    expect(run.answers).toEqual([]);
    await next();
    await settle();
    expect(saves.runs).toBe(2);
    expect(pageKey()).toBe('fake-pack.after');
    expect(errorText()).toBeUndefined();
    expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['save:done']);
  });

  it('a failure the page says itself (SaidOnPage) adds no line above Next, keeps the page and Next ready, records nothing', async () => {
    saves.runs = 0;
    saves.rejectWith = 'Codex could not be installed.';
    saves.saidOnPage = true;
    const run = steps('save', 'after');
    view = await mount(run.tree);
    await settle();
    await next();
    await settle();
    saves.saidOnPage = false;
    expect(saves.runs).toBe(1);
    expect(pageKey()).toBe('fake-pack.save');
    expect(errorText()).toBeUndefined();
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(false);
    expect(run.answers).toEqual([]);
  });

  it('a refusal does not outlive a change of pick: registering the save again clears the old message', async () => {
    const run = steps('repick', 'after');
    view = await mount(run.tree);
    await settle();
    await next();
    await settle();
    expect(errorText()).toBe('Pick a folder, or choose Skip for now.');
    await press('[data-repick]');
    await settle();
    expect(errorText()).toBeUndefined();
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.after');
  });

  it('a save that throws while it is being prepared is a failed save: message, Next ready, retry runs it', async () => {
    saves.runs = 0;
    saves.throwWith = 'Could not prepare the request.';
    const run = steps('save', 'after');
    view = await mount(run.tree);
    await settle();
    await next();
    await settle();
    expect(saves.runs).toBe(1);
    expect(pageKey()).toBe('fake-pack.save');
    expect(errorText()).toBe('Could not prepare the request.');
    expect(view.container.querySelector('[data-flow-busy]')).toBeNull();
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(false);
    await next();
    await settle();
    expect(saves.runs).toBe(2);
    expect(pageKey()).toBe('fake-pack.after');
  });

  it('Next is locked and says Saving… while the save runs, and a second press does not run it twice', async () => {
    saves.runs = 0;
    let release: () => void = () => undefined;
    saves.gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const run = steps('save', 'after');
    view = await mount(run.tree);
    await settle();
    await next();
    await settle();
    expect(view.container.querySelector('[data-flow-busy]')?.textContent).toBe('Saving…');
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(true);
    await next();
    expect(saves.runs).toBe(1);
    expect(pageKey()).toBe('fake-pack.save');
    await interact(() => release());
    await settle();
    expect(saves.runs).toBe(1);
    expect(pageKey()).toBe('fake-pack.after');
    saves.gate = undefined;
  });

  it('Later never runs the save and records later', async () => {
    saves.runs = 0;
    const run = steps('save', 'after');
    view = await mount(run.tree);
    await settle();
    await press('[data-flow-later]');
    await settle();
    expect(saves.runs).toBe(0);
    expect(pageKey()).toBe('fake-pack.after');
    expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['save:later']);
  });

  it('Back drops the save: nothing runs by leaving the page', async () => {
    saves.runs = 0;
    const run = steps('after', 'save');
    view = await mount(run.tree);
    await settle();
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.save');
    await press('[data-step-back]');
    await settle();
    expect(pageKey()).toBe('fake-pack.after');
    expect(saves.runs).toBe(0);
  });
});

describe('the Google and Kiro tiles of "What do you have?"', () => {
  const machine = (): Machine =>
    ({
      id: A,
      name: 'Studio',
      harnesses: [
        { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } },
        { key: 'antigravity', label: 'Antigravity', install: { found: true, version: '1.0.0' } },
        { key: 'kiro', label: 'Kiro', install: { found: true, version: '1.0.0' } },
      ],
      steps: [['onboarding', 'agents', 2]].map(([plugin, id, order]) => ({
        plugin: String(plugin),
        id: String(id),
        title: String(id),
        order: Number(order),
        side: 'daemon' as const,
        group: String(plugin),
        stepHost: true,
        state: 'pending' as const,
      })),
    }) as unknown as Machine;
  const box = (name: string): HTMLInputElement | null | undefined =>
    view?.container.querySelector<HTMLInputElement>(`[data-choice="${name}"] input`);
  const onHave = async () => {
    sessionStorage.setItem(`fy:onboarding:express:${A}`, JSON.stringify({ at: 'have' }));
    view = await mount(setup({ machines: [machine()] }).tree);
    await later(40);
  };
  const back = () => press('[data-step-back]');
  // The place is kept in the tab for the whole file: the next test starts at the first question again.
  afterEach(() => sessionStorage.removeItem(`fy:onboarding:express:${A}`));

  it.each([
    ['google', 'antigravity', 'claude-code'],
    ['kiro', 'kiro', 'antigravity'],
  ])(
    'the %s tile opens the agents page with %s ticked, and Back is "What do you have?" with the place kept',
    async (tile, agent, other) => {
      await onHave();
      await press(`[data-express-go="${tile}"]`);
      await later(20);
      expect(pageKey()).toBe('onboarding.agents');
      expect(box(agent)?.checked).toBe(true);
      expect(box(other)?.checked).toBe(false);
      await back();
      await later(20);
      expect(view?.container.textContent).toContain('What do you have?');
      expect(JSON.parse(sessionStorage.getItem(`fy:onboarding:express:${A}`) ?? '{}')).toEqual({ at: 'have' });
    },
  );

  it('a second tile adds its agent: what the first one ticked stays', async () => {
    await onHave();
    await press('[data-express-go="google"]');
    await later(20);
    await back();
    await later(20);
    await press('[data-express-go="kiro"]');
    await later(20);
    expect(box('antigravity')?.checked).toBe(true);
    expect(box('kiro')?.checked).toBe(true);
  });

  it('"Something else" adds nothing by itself: with nothing decided the ticks are the list\'s own (all three installed ones), and it names its tools', async () => {
    await onHave();
    expect(view?.container.querySelector('[data-express-go="else"]')?.textContent).toContain(
      'OpenCode, Ferretry Free, Ferretry Strict, Ollama, Copilot and more',
    );
    await press('[data-express-go="else"]');
    await later(20);
    expect(pageKey()).toBe('onboarding.agents');
    expect(box('claude-code')?.checked).toBe(true);
    expect(box('antigravity')?.checked).toBe(true);
    expect(box('kiro')?.checked).toBe(true);
  });

  it('after the Google tile, Back and "Something else": only antigravity stays ticked', async () => {
    await onHave();
    await press('[data-express-go="google"]');
    await later(20);
    await back();
    await later(20);
    await press('[data-express-go="else"]');
    await later(20);
    expect(pageKey()).toBe('onboarding.agents');
    expect(box('antigravity')?.checked).toBe(true);
    expect(box('claude-code')?.checked).toBe(false);
    expect(box('kiro')?.checked).toBe(false);
  });
});

describe('"Which AI tools should your ferrets use?" decides which harness segments the run walks', () => {
  /** The machine's steps; `states` names the ones the machine already recorded an answer for (by `<plugin>.<id>`). */
  const machine = (states: Readonly<Record<string, 'done' | 'found'>> = {}): Machine => ({
    id: A,
    name: 'Studio',
    harnesses: [
      { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } },
      { key: 'codex', label: 'Codex', install: { found: false, reason: 'Codex is not on this computer' } },
    ],
    steps: [
      ['onboarding', 'agents', 2],
      ['onboarding', 'name', 5],
      ['claude-code', 'installed', 20],
      ['codex', 'installed', 40],
    ].map(([plugin, id, order]) => ({
      plugin: String(plugin),
      id: String(id),
      title: String(id),
      order: Number(order),
      side: 'daemon' as const,
      group: String(plugin),
      stepHost: true,
      state: states[`${plugin}.${id}`] ?? ('pending' as const),
    })),
  });
  const told = (run: ReturnType<typeof setup>, plugin: string): string[] =>
    run.answers.filter(answer => answer.plugin === plugin).map(answer => answer.state);
  const box = (name: string): HTMLInputElement | null | undefined =>
    view?.container.querySelector<HTMLInputElement>(`[data-choice="${name}"] input`);

  it('is the first page, Claude only by default: the Codex pages are never drawn and nothing is recorded for the pick', async () => {
    const run = setup({ machines: [machine()] });
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('onboarding.agents');
    expect(box('claude-code')?.checked).toBe(true);
    await next();
    await settle();
    expect(pageKey()).toBe('onboarding.name');
    await next();
    await settle();
    expect(pageKey()).toBe('claude-code.installed');
    await next();
    await settle();
    expect(pageKey()).not.toBe('codex.installed');
    // The machine hears nothing about Codex until the run ends, and then only that it was skipped.
    expect(run.arrived.filter(row => row.step === 'installed').map(row => row.state)).not.toContain('pending');
  });

  it('another install runs and is slow: Next goes on and installs nothing, and the closing page names the ticked tool that was left out, even though the page was gone before its effect ran', async () => {
    agentsTiming = { progressMs: 20, slowMs: 300 };
    try {
      let installs = 0;
      let other = false;
      const run = setup({
        scan: 'plans',
        machines: [machine()],
        installProgress: () =>
          other
            ? { running: true, items: [{ harness: 'claude-code', how: 'Install Claude Code.', stage: 'installing' }] }
            : { running: false, items: [] },
        onInstall: () => {
          installs += 1;
        },
      });
      view = await mount(run.tree);
      await settle();
      await interact(() => box('codex')?.click());
      // Ticked first: while an install runs the choices are locked.
      other = true;
      const nextButton = (): HTMLButtonElement | null | undefined =>
        view?.container.querySelector<HTMLButtonElement>('[data-step-next]');
      // Another install runs (Claude Code, from a second device): the page sees it and holds Next ...
      for (let n = 0; n < 100 && nextButton()?.disabled !== true; n += 1) await later(20);
      expect(nextButton()?.disabled, 'Next is held while the other install runs').toBe(true);
      // ... until the same step has lasted the page's limit; then Next goes on and installs nothing.
      for (let n = 0; n < 200 && nextButton()?.disabled === true; n += 1) await later(20);
      expect(nextButton()?.disabled, 'Next is free after the limit').not.toBe(true);
      for (let round = 0; round < 10 && view?.container.querySelector('[data-flow-end]') === null; round += 1) {
        await next();
        await later(60);
      }
      expect(
        view?.container.querySelector('[data-flow-end]'),
        `stuck on ${pageKey()}: ${(view?.container.textContent ?? '').slice(0, 300)}`,
      ).not.toBeNull();
      expect(installs).toBe(0);
      expect(view?.container.querySelector('[data-flow-end-late-installs]')?.textContent).toBe(
        'Claude Code was still installing when you went on. Once it is ready, sign in to it in Settings › Logins. ' +
          'Codex was not installed, because another install was running. Go back to the AI tools page to install it.',
      );
    } finally {
      agentsTiming = {};
    }
  });

  const failedWith = (status: number | undefined, code: string | undefined, message: string) => (): never => {
    throw Object.assign(new Error(message), status === undefined ? {} : { status }, code === undefined ? {} : { code });
  };
  const COMMIT_ERROR = '[data-flow-commit-error]';
  for (const [name, status, code, message] of [
    ['a refused passkey (403)', 403, 'unlock_required', 'Unlock this machine with your passkey first.'],
    ['a server error (500)', 500, undefined, 'The machine could not start the install.'],
    ['a lost connection', undefined, undefined, 'The connection to this machine was lost.'],
    [
      'a 409 that is not "another install" (the command changed)',
      409,
      'fleet_setup_refused',
      'The install command for Codex is not the one that was shown (it is now: install codex v2); nothing was run.',
    ],
    [
      'a 409 that is "another install"',
      409,
      'fleet_setup_busy',
      'an install is already running on this machine; wait for it to finish',
    ],
  ] as const) {
    it(`Next failing with ${name}: the words stand above Next, also after the list of installed tools was read again`, async () => {
      const run = setup({
        scan: 'plans',
        machines: [machine()],
        installAnswer: failedWith(status, code, message),
      });
      view = await mount(run.tree);
      await settle();
      await interact(() => box('codex')?.click());
      await next();
      await later(300);
      const words =
        (view?.container.querySelector(COMMIT_ERROR) ?? view?.container.querySelector('[data-install-retry-error]'))
          ?.textContent ?? '';
      expect(pageKey()).toBe('onboarding.agents');
      // The daemon's own sentence for any refusal that is not "another install". CHANGED ROW: for that one nothing is said above Next any more:
      // the row says Waiting and the page starts the install again by itself when the other one has ended.
      if (code === 'fleet_setup_busy')
        expect(view?.container.querySelector('[data-install-item="codex"] [data-installing-word]')?.textContent).toBe(
          'Waiting',
        );
      else {
        expect(words.length).toBeGreaterThan(0);
        expect(words).toContain(message.slice(0, 20));
      }
    });
  }

  for (const [name, status, message] of [
    ['a refused passkey (403)', 403, 'Unlock this machine with your passkey first.'],
    ['a server error (500)', 500, 'The machine could not start the install.'],
  ] as const) {
    it(`Retry failing with ${name}: the page says it above the list, and it stays after the list was read again`, async () => {
      let calls = 0;
      const run = setup({
        scan: 'plans',
        machines: [machine()],
        installAnswer: () => {
          calls += 1;
          if (calls > 1) return failedWith(status, undefined, message)();
          return {
            outcomes: [
              {
                harness: 'codex',
                outcome: 'failed',
                cause: 'needs-admin',
                reason: 'It needs admin rights.',
                manualCommand: 'sudo install codex',
                output: [],
              },
            ],
          };
        },
      });
      view = await mount(run.tree);
      await settle();
      await interact(() => box('codex')?.click());
      await next();
      await later(300);
      await interact(() => view?.container.querySelector<HTMLElement>('[data-install-retry="codex"]')?.click());
      await later(300);
      expect(view?.container.querySelector('[data-install-retry-error]')?.textContent).toBe(message);
    });
  }

  it('while a Retry runs Next is off; when the Retry fails Next is on again, nothing is said above it, and the next press works', async () => {
    let calls = 0;
    let end: (() => void) | undefined;
    const run = setup({
      scan: 'plans',
      machines: [machine()],
      installAnswer: () => {
        calls += 1;
        if (calls === 1)
          return {
            outcomes: [
              {
                harness: 'codex',
                outcome: 'failed',
                cause: 'needs-admin',
                reason: 'It needs admin rights.',
                manualCommand: 'sudo install codex',
                output: [],
              },
            ],
          };
        // The Retry hangs until the test lets it fail.
        if (calls === 2)
          return new Promise((_, reject) => {
            end = () => reject(Object.assign(new Error('The connection to this machine was lost.'), { status: 500 }));
          });
        return { outcomes: [{ harness: 'codex', outcome: 'installed', command: 'install codex', output: [] }] };
      },
    });
    view = await mount(run.tree);
    await settle();
    await interact(() => box('codex')?.click());
    await next();
    await later(300);
    const nextButton = (): HTMLButtonElement | null | undefined =>
      view?.container.querySelector<HTMLButtonElement>('[data-step-next]');
    // CHANGED ROW (the installing page): Next is not lit while a failed row has no answer; the failure is said on its row only.
    expect(nextButton()?.disabled).toBe(true);
    expect(view?.container.querySelector('[data-flow-commit-error]')).toBeNull(); // the failed install is said on its card only
    await interact(() => view?.container.querySelector<HTMLElement>('[data-install-retry="codex"]')?.click());
    await later(100);
    expect(nextButton()?.disabled, 'Next is off while the Retry runs').toBe(true);
    end?.();
    await later(300);
    // A Retry that could not even start (the connection) leaves no failed row: the page says why and Next is on again.
    expect(nextButton()?.disabled, 'Next is on again after the Retry failed').not.toBe(true);
    expect(view?.container.querySelector('[data-flow-commit-error]')).toBeNull();
    await next();
    await later(300);
    expect(calls).toBe(3);
  });

  it('an install refused because the command changed: the first press says so and shows the new command, the second press installs it', async () => {
    let command = 'install codex';
    const sent: string[] = [];
    const run = setup({
      scan: 'plans',
      machines: [machine()],
      codexCommand: () => command,
      installAnswer: body => {
        const shown = body.shown.find(row => row.harness === 'codex')?.command ?? '';
        sent.push(shown);
        if (shown !== 'install codex v2') {
          command = 'install codex v2';
          return failedWith(
            409,
            'fleet_setup_refused',
            'The install command for Codex is not the one that was shown (it is now: install codex v2); nothing was run.',
          )();
        }
        return { outcomes: [{ harness: 'codex', outcome: 'installed', command: shown, output: [] }] };
      },
    });
    view = await mount(run.tree);
    await settle();
    await interact(() => box('codex')?.click());
    await next();
    await later(300);
    expect(view?.container.querySelector('[data-install-retry-error]')?.textContent).toContain('nothing was run');
    expect(view?.container.textContent).toContain('install codex v2');
    await next();
    await later(300);
    expect(sent).toEqual(['install codex', 'install codex v2']);
  });

  it('ticking Codex too, from the first page, walks both segments in order; unticking Claude drops its pages', async () => {
    const run = setup({ scan: 'plans', machines: [machine()] });
    view = await mount(run.tree);
    await settle();
    await interact(() => box('codex')?.click());
    await next();
    await next();
    await settle();
    expect(pageKey()).toBe('claude-code.installed');
    await next();
    await settle();
    expect(pageKey()).toBe('codex.installed');

    // Back to the first page and drop Claude: Back from the name page, then forward again passes Claude over.
    await press('[data-step-back]');
    await press('[data-step-back]');
    await press('[data-step-back]');
    await settle();
    expect(pageKey()).toBe('onboarding.agents');
    await interact(() => box('claude-code')?.click());
    await next();
    await settle();
    expect(pageKey()).toBe('onboarding.name');
    await next();
    await settle();
    expect(pageKey()).toBe('codex.installed');
  });

  it('a run resumed after a Codex-only pick asks the picker again, so the pending Claude pages are not walked', async () => {
    // The machine recorded the picker (and the name) as answered, but the pick itself lived in memory and is gone.
    const run = setup({
      scan: 'plans',
      machines: [machine({ 'onboarding.agents': 'done', 'onboarding.name': 'done' })],
    });
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('onboarding.agents');
    expect(box('claude-code')?.checked).toBe(true);
    await interact(() => box('claude-code')?.click());
    await interact(() => box('codex')?.click());
    await next();
    await settle();
    expect(pageKey()).toBe('codex.installed');
    await next();
    await settle();
    // Nothing of Claude was walked, and the machine hears of it only that it was skipped.
    expect(told(run, 'claude-code')).toEqual(['skipped']);
  });

  it('a resumed run whose harness pages were all answered does not ask the picker again', async () => {
    const run = setup({
      machines: [
        machine({
          'onboarding.agents': 'done',
          'onboarding.name': 'done',
          'claude-code.installed': 'done',
          'codex.installed': 'done',
        }),
      ],
    });
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).not.toBe('onboarding.agents');
  });

  it('changing the pick after pages were answered keeps their state: nothing is told to the machine over them', async () => {
    // Claude was already found before this run; Codex is asked now.
    const found = setup({ scan: 'plans', machines: [machine({ 'claude-code.installed': 'found' })] });
    view = await mount(found.tree);
    await settle();
    await interact(() => box('claude-code')?.click());
    await interact(() => box('codex')?.click());
    await next();
    await next();
    await settle();
    expect(pageKey()).toBe('codex.installed');
    await next();
    await settle();
    expect(view?.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(told(found, 'claude-code')).toEqual([]);
    await view?.unmount();

    // Claude answered DURING this run, then the person goes back and unticks it: the answer stands, nothing more is told.
    const during = setup({ scan: 'plans', machines: [machine()] });
    view = await mount(during.tree);
    await settle();
    await next();
    await next();
    await settle();
    expect(pageKey()).toBe('claude-code.installed');
    await next();
    await settle();
    // The end page, then Back to Claude, to the name page, and to the picker.
    await press('[data-step-back]');
    await press('[data-step-back]');
    await press('[data-step-back]');
    await settle();
    expect(pageKey()).toBe('onboarding.agents');
    await interact(() => box('claude-code')?.click());
    await interact(() => box('codex')?.click());
    await next();
    await next();
    await settle();
    expect(pageKey()).toBe('codex.installed');
    await next();
    await settle();
    expect(view?.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(told(during, 'claude-code')).toEqual(['done']);
  });

  it('an empty pick holds Next and says so; Later leaves the question for another time', async () => {
    const run = setup({ machines: [machine()] });
    view = await mount(run.tree);
    await settle();
    await interact(() => box('claude-code')?.click());
    expect(view?.container.querySelector('[data-agent-none]')).not.toBeNull();
    await next();
    await settle();
    expect(pageKey()).toBe('onboarding.agents');
    expect(view?.container.querySelector('[data-flow-commit-error]')?.textContent).toContain('at least one');
    const answered = () => run.arrived.filter(row => row.step !== '');
    expect(answered()).toEqual([]);
    await press('[data-flow-later]');
    await settle();
    expect(pageKey()).not.toBe('onboarding.agents');
    expect(answered()).toEqual([{ step: 'agents', state: 'later' }]);
  });
});

describe("the machine's own setup is read the moment the flow opens (C59 O8-15)", () => {
  it('a first-time setup starts the scan before the steps list has answered, once', async () => {
    const run = setup({ hangReads: new Set([A]) });
    view = await mount(run.tree);
    await settle();
    // The steps list never answers, and the scan has been asked once, no later than the first steps read.
    expect(run.reads).toHaveLength(1);
    expect(run.scans).toEqual([{ daemon: A, at: 0 }]);
  });

  /** A first-time machine whose first page is a Claude Code page (a harness page the scan is for). */
  const claudeMachine = (): Machine => ({
    id: A,
    name: 'Studio',
    steps: [
      {
        plugin: 'claude-code',
        id: 'installed',
        title: 'Install Claude Code',
        order: 20,
        side: 'daemon' as const,
        group: 'Claude Code',
        stepHost: true,
        state: 'pending' as const,
      },
    ],
  });

  it('a steps list that arrives AFTER the scan settled starts no second scan: exactly one through the first harness page', async () => {
    let release: () => void = () => undefined;
    const run = setup({
      machines: [claudeMachine()],
      holdSteps: new Promise<void>(resolve => {
        release = resolve;
      }),
    });
    view = await mount(run.tree);
    await settle();
    // The scan has been asked and has settled while the steps list is still out.
    expect(run.scans).toHaveLength(1);
    release();
    await settle();
    await settle();
    expect(pageKey()).toBe('claude-code.installed');
    expect(run.scans).toHaveLength(1);
    await next();
    await settle();
    expect(run.scans).toHaveLength(1);
  });

  it('"Try again" on the steps list rereads the steps and never rescans', async () => {
    const refuse = new Set([A]);
    const run = setup({ machines: [claudeMachine()], refuseReads: refuse });
    view = await mount(run.tree);
    await settle();
    expect(view.container.querySelector('[data-flow-failed]')).not.toBeNull();
    expect(run.scans).toHaveLength(1);
    refuse.delete(A);
    await press('[data-flow-retry]');
    await settle();
    await settle();
    expect(pageKey()).toBe('claude-code.installed');
    expect(run.reads).toHaveLength(2);
    expect(run.scans).toHaveLength(1);
  });

  it('a device only pairing to an already set up machine reads no scan', async () => {
    const run = setup({ hangReads: new Set([A]), search: '?journey=pair' });
    view = await mount(run.tree);
    await settle();
    expect(run.scans).toEqual([]);
  });
});

describe("a pick leads through each tool's sign-in, import and runtime (O9-6)", () => {
  const STEPS = ['installed', 'sign-in', 'import-choice', 'import-run', 'permission', 'ready'];
  const walk = (plugin: string, first: number): Machine['steps'] =>
    STEPS.map((id, index) => ({
      plugin,
      id,
      title: id,
      order: first + index,
      side: 'daemon' as const,
      group: plugin,
      stepHost: true as const,
      state: 'pending' as const,
    }));
  const machine = (): Machine => ({
    id: A,
    name: 'Studio',
    harnesses: [
      { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } },
      { key: 'codex', label: 'Codex', install: { found: false, reason: 'Codex is not on this computer' } },
    ],
    steps: [
      ...['agents', 'name'].map((id, index) => ({
        plugin: 'onboarding',
        id,
        title: id,
        order: index === 0 ? 2 : 5,
        side: 'daemon' as const,
        group: 'onboarding',
        stepHost: true as const,
        state: 'pending' as const,
      })),
      ...walk('claude-code', 20),
      ...walk('codex', 40),
    ],
  });
  const box = (name: string): HTMLInputElement | null | undefined =>
    view?.container.querySelector<HTMLInputElement>(`[data-choice="${name}"] input`);
  const headline = (): string | undefined =>
    view?.container.querySelector('[data-ready-headline]')?.textContent ?? undefined;
  /** Next until the flow reaches `key`, collecting every page it passed. */
  const walkTo = async (key: string): Promise<string[]> => {
    const seen: string[] = [];
    for (let guard = 0; guard < 30 && pageKey() !== key; guard += 1) {
      seen.push(String(pageKey()));
      await next();
      await settle();
    }
    return seen;
  };

  it('Claude + Codex: each tool\'s sign-in, import and Ready page is walked in order, and each ends "is ready" with its runtime', async () => {
    const run = setup({
      scan: 'plans',
      machines: [machine()],
      runtimes: [
        { id: 'claude-code-default', name: 'Claude (you)', harness: 'claude-code' },
        { id: 'codex-default', name: 'Codex (you)', harness: 'codex' },
      ],
    });
    view = await mount(run.tree);
    await settle();
    await interact(() => box('codex')?.click());
    const seen = await walkTo('claude-code.ready');
    expect(seen).toEqual([
      'onboarding.agents',
      'onboarding.name',
      'claude-code.installed',
      'claude-code.sign-in',
      'claude-code.import-choice',
      'claude-code.import-run',
      'claude-code.permission',
    ]);
    expect(headline()).toBe('Claude Code is ready');
    expect(view?.container.querySelector('[data-ready-names]')?.textContent).toBe('Runtime: Claude (you).');
    const rest = await walkTo('codex.ready');
    expect(rest).toEqual([
      'claude-code.ready',
      'codex.installed',
      'codex.sign-in',
      'codex.import-choice',
      'codex.import-run',
      'codex.permission',
    ]);
    expect(headline()).toBe('Codex is ready');
    expect(view?.container.querySelector('[data-ready-names]')?.textContent).toBe('Runtime: Codex (you).');
    // Back goes to the page the person came from.
    await press('[data-step-back]');
    await settle();
    expect(pageKey()).toBe('codex.permission');
  });

  it('a tool whose sign-in was left for later ends with "No runtime was made" and how to add one; the other tool is still ready', async () => {
    const run = setup({
      scan: 'plans',
      machines: [machine()],
      runtimes: [{ id: 'claude-code-default', name: 'Claude (you)', harness: 'claude-code' }],
    });
    view = await mount(run.tree);
    await settle();
    await interact(() => box('codex')?.click());
    await walkTo('claude-code.ready');
    expect(headline()).toBe('Claude Code is ready');
    await walkTo('codex.sign-in');
    await click('Skip for now');
    await settle();
    await walkTo('codex.ready');
    expect(headline()).toBe('No runtime was made for Codex');
    expect(view?.container.querySelector('[data-ready-later]')?.textContent).toContain('Settings › Logins');
  });

  it('the default pick (Claude only) never reaches a Codex page, its Ready page included', async () => {
    const run = setup({
      machines: [machine()],
      runtimes: [{ id: 'claude-code-default', name: 'Claude (you)', harness: 'claude-code' }],
    });
    view = await mount(run.tree);
    await settle();
    const seen = await walkTo('claude-code.ready');
    expect(seen).toContain('claude-code.sign-in');
    expect(seen).toContain('claude-code.import-run');
    await next();
    await settle();
    expect(String(pageKey()).startsWith('codex.')).toBe(false);
  });
});

describe('StepHost.picked: the tools ticked on "Which AI tools"', () => {
  const pickerThenPicked = (): Machine => ({
    id: A,
    name: 'Studio',
    harnesses: [
      { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } },
      { key: 'codex', label: 'Codex', install: { found: true, version: '0.71.0' } },
    ],
    steps: [
      ['onboarding', 'agents', 2],
      ['fake-pack', 'picked', 20],
    ].map(([plugin, id, order]) => ({
      plugin: String(plugin),
      id: String(id),
      title: String(id),
      order: Number(order),
      side: 'daemon' as const,
      group: String(plugin),
      stepHost: true,
      state: 'pending' as const,
    })),
  });

  it('a later page reads the harnesses that were left ticked, and not the one that was unticked', async () => {
    const run = setup({ machines: [pickerThenPicked()], scan: 'finds' });
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('onboarding.agents');
    await interact(() => view?.container.querySelector<HTMLInputElement>('[data-choice="codex"] input')?.click());
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.picked');
    expect(view.container.querySelector('[data-picked]')?.textContent).toBe('claude-code');
  });
});

describe('the AI picker reads only the scan the flow started (O8-15 B2)', () => {
  /** The picker first, then a page that is another reader of the machine's scan (the Settings import is one). */
  const pickerThenReader = (): Machine => ({
    id: A,
    name: 'Studio',
    harnesses: [{ key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } }],
    steps: [
      ['onboarding', 'agents', 2],
      ['fake-pack', 'scan-reader', 20],
    ].map(([plugin, id, order]) => ({
      plugin: String(plugin),
      id: String(id),
      title: String(id),
      order: Number(order),
      side: 'daemon' as const,
      group: String(plugin),
      stepHost: true,
      state: 'pending' as const,
    })),
  });
  /** The rows that say "signed in": only a scan that answered knows it (the registry's own words say only "Installed"). */
  const chips = (): (string | null | undefined)[] =>
    [...(view?.container.querySelectorAll('[data-choice]') ?? [])]
      .filter(row => row.textContent?.includes('signed in'))
      .map(row => row.getAttribute('data-choice'));

  it('a read ahead that FAILED: picker, another scan reader, picker again: the picker asks the machine for nothing', async () => {
    const run = setup({ machines: [pickerThenReader()], scan: 'fails' });
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('onboarding.agents');
    // The flow's own read, and nothing from the picker.
    expect(run.scans).toHaveLength(1);
    await next();
    await settle();
    expect(pageKey()).toBe('fake-pack.scan-reader');
    // The other reader asks for itself (the flow draws the page more than once while it slides in: every draw asks).
    const withReader = run.scans.length;
    expect(withReader).toBeGreaterThan(1);
    await press('[data-step-back]');
    await settle();
    expect(pageKey()).toBe('onboarding.agents');
    expect(chips()).toEqual([]);
    expect(run.scans).toHaveLength(withReader);
  });

  it('a read ahead that FOUND Claude: the chip stands through another scan reader, and the picker asks nothing', async () => {
    const run = setup({ machines: [pickerThenReader()], scan: 'finds' });
    view = await mount(run.tree);
    await settle();
    expect(chips()).toEqual(['claude-code']);
    expect(run.scans).toHaveLength(1);
    await next();
    await settle();
    const withReader = run.scans.length;
    expect(withReader).toBeGreaterThan(1);
    await press('[data-step-back]');
    await settle();
    expect(chips()).toEqual(['claude-code']);
    expect(run.scans).toHaveLength(withReader);
  });
});

describe('the flow ends in project setup (C59 O8-13)', () => {
  const folders = {
    plugin: 'projects',
    id: 'first-ferret',
    title: 'Your first ferret',
    order: 90,
    side: 'client' as const,
    group: 'Projects',
    stepHost: true as const,
    state: 'pending' as const,
  };
  const atlas = (): Machine => {
    const machine = fakeDaemon(A, 'Studio', { withFake: false });
    return { ...machine, steps: [...machine.steps.map(step => ({ ...step, state: 'done' as const })), folders] };
  };
  const ledgerWithAppearance = (): Map<string, string> =>
    new Map([
      [CLIENT_LEDGER_KEY, JSON.stringify({ format: 1, steps: { 'onboarding.appearance': { at: AT, daemons: [A] } } })],
    ]);

  it('project setup is the LAST page, after the device pages, with its own bar segment and "Skip for now"', async () => {
    view = await mount(setup({ machines: [atlas()] }).tree);
    await settle();
    expect(pageKey()).toBe('onboarding.appearance');
    await next();
    await settle();
    expect(pageKey()).toBe('projects.first-ferret');
    expect(progressText()).toStartWith('Step 2 of 2 · Projects');
    expect(buttonText('Skip for now')).toBeDefined();
    expect(buttonText('Later')).toBeUndefined();
  });

  it('finishing it ends on the project: the way on is "Open <project>", not the machine', async () => {
    view = await mount(setup({ machines: [atlas()], storage: ledgerWithAppearance() }).tree);
    await settle();
    expect(pageKey()).toBe('projects.first-ferret');
    await next();
    await settle();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(view.container.querySelector('[data-step-next]')?.textContent).toBe('Open Atlas');
  });

  it('a started first ferret opens its conversation once the defaults are settled, with no end page in between (O7)', async () => {
    startedFerret.value = true;
    try {
      view = await mount(
        <RouterProvider>{setup({ machines: [atlas()], storage: ledgerWithAppearance() }).tree}</RouterProvider>,
      );
      await settle();
      expect(pageKey()).toBe('projects.first-ferret');
      await next();
      await settle();
      await settle();
      expect(window.location.pathname).toBe('/d/fy_daemon_a/ferrets/f1/chat');
      expect(view.container.querySelector('[data-flow-end]')).toBeNull();
    } finally {
      startedFerret.value = false;
    }
  });

  /** The first ferret has started and the setup is at its end, with these defaults still to settle; `gate` holds the machine's replies. */
  const CHAT = '/d/fy_daemon_a/ferrets/f1/chat';
  const toTheFerret = async (
    defaults: readonly (readonly [plugin: string, id: string, title: string, side?: 'client'])[],
    options: Pick<Parameters<typeof setup>[0], 'gate' | 'failSteps' | 'grants'> = {},
  ) => {
    window.history.replaceState(null, '', '/d/fy_daemon_a/onboarding/setup');
    const run = finishingSetup(defaults, options);
    view = await mount(<RouterProvider>{run.tree}</RouterProvider>);
    await settle();
    expect(pageKey()).toBe('projects.first-ferret');
    await next();
    return run;
  };
  const finishingSetup = (
    defaults: readonly (readonly [plugin: string, id: string, title: string, side?: 'client'])[],
    options: Pick<Parameters<typeof setup>[0], 'gate' | 'failSteps' | 'holdSteps' | 'grants'> = {},
  ) => {
    const base = atlas();
    const steps = defaults.map(([plugin, id, title, side], index) => ({
      plugin,
      id,
      title,
      order: 60 + index,
      side: side ?? ('daemon' as const),
      stepHost: true as const,
      asked: false as const,
      state: 'pending' as const,
    }));
    return setup({
      machines: [{ ...base, steps: [...steps, ...base.steps] }],
      storage: ledgerWithAppearance(),
      ...options,
    });
  };
  const asFerretStarts = async (body: () => Promise<void>): Promise<void> => {
    startedFerret.value = true;
    try {
      await body();
    } finally {
      startedFerret.value = false;
    }
  };
  const waiting = (): boolean => (view?.container.querySelector('[data-flow-opening]') ?? null) !== null;
  /** On the ferret page, and the setup page taken down, as the app's router does. */
  const leftForTheFerret = async (): Promise<void> => {
    expect(window.location.pathname).toBe(CHAT);
    await view?.unmount();
    view = undefined;
  };
  const unsavedNames = (): readonly string[] => [...(readNotSaved().get(A)?.values() ?? [])];

  it('goes to the ferret when the last answer is saved, in whatever order the replies land (it stood there for good)', async () => {
    await asFerretStarts(async () => {
      const held = new Map<string, () => void>();
      const run = await toTheFerret(
        [
          ['warden', 'warden', 'Warden'],
          ['lessons', 'lessons', 'Lessons'],
        ],
        { gate: (_state, step) => new Promise<void>(resolve => held.set(step, resolve)) },
      );
      await later(40);
      // Both are settled and both records are out; the replies land one by one, each drawn by itself.
      expect([...held.keys()].sort()).toEqual(['lessons', 'warden']);
      expect(waiting()).toBe(true);
      must(held.get('warden'), 'the warden record')();
      await later(20);
      // One reply is still out: a page that left now could not say that it failed.
      expect(window.location.pathname).not.toBe(CHAT);
      must(held.get('lessons'), 'the lessons record')();
      await later(20);
      expect(window.location.pathname).toBe(CHAT);
      expect(run.answers.map(answer => `${answer.step}:${answer.state}`).sort()).toEqual([
        'lessons:done',
        'warden:done',
      ]);
      expect(unsavedNames()).toEqual([]);
    });
  });

  it('a machine that never answers holds the person 10 seconds at most, and what is not saved is kept to be said there', async () => {
    await asFerretStarts(async () => {
      const held: (() => void)[] = [];
      await toTheFerret([['lessons', 'lessons', 'Lessons']], {
        gate: () => new Promise<void>(resolve => held.push(resolve)),
      });
      await later(9_000);
      expect(waiting()).toBe(true);
      expect(window.location.pathname).not.toBe(CHAT);
      await later(1_000);
      expect(window.location.pathname).toBe(CHAT);
      expect(unsavedNames()).toEqual(['Lessons']);
      // The reply comes after all: it is saved, so nothing is said any more.
      for (const release of held) release();
      await later(20);
      expect(unsavedNames()).toEqual([]);
    });
  });

  it('a default whose page never says a word holds nobody longer either, and is named', async () => {
    await asFerretStarts(async () => {
      const run = await toTheFerret([['fake-pack', 'silent', 'Quiet step']]);
      await later(10_100);
      expect(window.location.pathname).toBe(CHAT);
      expect(unsavedNames()).toEqual(['Quiet step']);
      expect(run.answers.filter(answer => answer.state === 'done')).toEqual([]);
    });
  });

  it('a default that had not run when the 10 seconds are over is named, and the setup opened again from Settings runs it', async () => {
    await asFerretStarts(async () => {
      // The first default runs alone, and it never says a word: the Warden's has not started.
      const run = await toTheFerret([
        ['fake-pack', 'silent', 'Quiet step'],
        ['warden', 'warden', 'Warden'],
      ]);
      defaults.writes = [];
      await later(9_600);
      await leftForTheFerret();
      await later(1_000);
      expect(unsavedNames()).toEqual(['Quiet step', 'Warden']);
      expect(defaults.writes).toEqual([]);
      // Nothing is recorded for either, so both stay pending: what Settings › Setup counts (tests/unit/parity/app.test.tsx S-0504).
      expect(run.answers).toEqual([]);
    });
    // "Open the setup steps" there: the same machine, a new page.
    const [plugin, id] = ['warden', 'warden'];
    const again = setup({
      machines: [
        {
          ...atlas(),
          steps: [
            { plugin, id, title: 'Warden', order: 61, side: 'daemon', stepHost: true, asked: false, state: 'pending' },
          ] as never,
        },
      ],
      storage: ledgerWithAppearance(),
    });
    view = await mount(again.tree);
    await later(200);
    expect(defaults.writes).toEqual(['warden.warden=rules']);
    expect(again.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['warden:done']);
  });

  it('"Open the ferret" goes there at once while it waits', async () => {
    await asFerretStarts(async () => {
      await toTheFerret([['lessons', 'lessons', 'Lessons']], { gate: () => new Promise<void>(() => undefined) });
      await later(200);
      expect(waiting()).toBe(true);
      expect(buttonText('Open the ferret')).toBeDefined();
      await press('[data-flow-open-now]');
      expect(window.location.pathname).toBe(CHAT);
      expect(unsavedNames()).toEqual(['Lessons']);
    });
  });

  it('a save under way when the person leaves is not cut off: it ends, is recorded done, and the line goes', async () => {
    await asFerretStarts(async () => {
      let release: () => void = () => undefined;
      defaults.hold = new Promise<void>(resolve => {
        release = resolve;
      });
      defaults.writes.length = 0;
      try {
        const run = await toTheFerret([['warden', 'warden', 'Warden']]);
        await later(1_000);
        await press('[data-flow-open-now]');
        await leftForTheFerret();
        expect(unsavedNames()).toEqual(['Warden']);
        expect(run.answers).toEqual([]);
        release();
        await later(100);
        expect(defaults.writes).toEqual(['warden.warden=rules']);
        expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['warden:done']);
        expect(unsavedNames()).toEqual([]);
      } finally {
        defaults.hold = undefined;
      }
    });
  });

  it('a save of 12 seconds: the page leaves before, and when the save lands it is recorded done and the line goes', async () => {
    await asFerretStarts(async () => {
      let release: () => void = () => undefined;
      defaults.hold = new Promise<void>(resolve => {
        release = resolve;
      });
      defaults.writes = [];
      try {
        const run = await toTheFerret([
          ['warden', 'warden', 'Warden'],
          ['lessons', 'lessons', 'Lessons'],
        ]);
        await later(9_600);
        await leftForTheFerret();
        await later(2_400);
        expect(unsavedNames()).toEqual(['Warden', 'Lessons']);
        // Nobody gave up on the save: nothing is recorded, not even "later".
        expect(run.answers).toEqual([]);
        release();
        await later(100);
        expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['warden:done']);
        // Lessons had not run: it stays named, and pending on the machine.
        expect(unsavedNames()).toEqual(['Lessons']);
      } finally {
        defaults.hold = undefined;
      }
    });
  });

  it('a device step that is not needed after all is not said to be unsaved any more', async () => {
    await asFerretStarts(async () => {
      leaveNotSaved(A, new Map([['fake-pack.passes', 'Speed-ups']]));
      const held: (() => void)[] = [];
      await toTheFerret(
        [
          ['fake-pack', 'passes', 'Speed-ups', 'client'],
          ['lessons', 'lessons', 'Lessons'],
        ],
        { gate: () => new Promise<void>(resolve => held.push(resolve)) },
      );
      await later(100);
      expect(waiting()).toBe(true);
      expect(unsavedNames()).toEqual([]);
    });
  });

  it('a record the machine refused brings the closing page, and Try again waits anew instead of leaving at once', async () => {
    await asFerretStarts(async () => {
      const failSteps = new Set(['lessons']);
      let hold = false;
      await toTheFerret([['lessons', 'lessons', 'Lessons']], {
        failSteps,
        gate: () => (hold ? new Promise<void>(() => undefined) : Promise.resolve()),
      });
      await later(100);
      expect(waiting()).toBe(false);
      expect(finishingOf(A)).toBeUndefined();
      await later(20_000);
      failSteps.clear();
      hold = true;
      await press('[data-flow-retry-save]');
      await later(500);
      expect(waiting()).toBe(true);
      expect(window.location.pathname).not.toBe(CHAT);
      await later(9_100);
      expect(window.location.pathname).toBe(CHAT);
      expect(unsavedNames()).toEqual(['Lessons']);
    });
  });

  /** The Warden's default is being written when `act` happens; its write lands only after `release()`. */
  const whileFinishing = async (
    act: (run: Awaited<ReturnType<typeof toTheFerret>>, release: () => void) => Promise<void>,
  ): Promise<void> =>
    asFerretStarts(async () => {
      let release: () => void = () => undefined;
      defaults.hold = new Promise<void>(resolve => {
        release = resolve;
      });
      defaults.writes = [];
      try {
        const run = await toTheFerret([['warden', 'warden', 'Warden']]);
        await later(500);
        expect(waiting()).toBe(true);
        await act(run, release);
      } finally {
        defaults.hold = undefined;
      }
    });

  it('the machine gone for a moment and back while it finishes: the plan is not read again, and it leaves only when the default is written', async () => {
    await whileFinishing(async (run, release) => {
      const reads = run.reads.length;
      await interact(() => run.reach(false));
      await later(100);
      expect(waiting()).toBe(true);
      await interact(() => run.reach(true));
      await later(200);
      expect(waiting()).toBe(true);
      expect(window.location.pathname).not.toBe(CHAT);
      expect(run.reads.length).toBe(reads);
      release();
      await later(100);
      expect(window.location.pathname).toBe(CHAT);
      expect(defaults.writes).toEqual(['warden.warden=rules']);
      expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['warden:done']);
      expect(unsavedNames()).toEqual([]);
    });
  });

  it('drawn anew by the shell while it finishes: it goes on finishing, asks nothing again and writes the default', async () => {
    await whileFinishing(async () => {
      await view?.unmount();
      defaults.hold = undefined;
      const again = finishingSetup([['warden', 'warden', 'Warden']]);
      view = await mount(<RouterProvider>{again.tree}</RouterProvider>);
      expect(waiting()).toBe(true);
      expect(view.container.querySelector('[data-flow-loading]')).toBeNull();
      expect(pageKey()).toBeUndefined();
      await later(200);
      expect(defaults.writes).toEqual(['warden.warden=rules']);
      expect(again.answers.map(answer => `${answer.step}:${answer.state}`)).toContain('warden:done');
      expect(window.location.pathname).toBe(CHAT);
      expect(unsavedNames()).toEqual([]);
    });
  });

  it('drawn anew and its plan never read: it still leaves within the 10 seconds of the first wait, and names what was open', async () => {
    await whileFinishing(async () => {
      await later(4_500);
      await view?.unmount();
      const again = finishingSetup([['warden', 'warden', 'Warden']], { holdSteps: new Promise<void>(() => undefined) });
      view = await mount(<RouterProvider>{again.tree}</RouterProvider>);
      await later(3_000);
      // An unread plan has nothing in it, which is not "nothing is open".
      expect(waiting()).toBe(true);
      expect(window.location.pathname).not.toBe(CHAT);
      await later(2_000);
      expect(window.location.pathname).toBe(CHAT);
      expect(unsavedNames()).toEqual(['Warden']);
    });
  });

  it('the wait names the place it goes to: a Settings page of Express is "Open Settings", not the ferret', async () => {
    await asFerretStarts(async () => {
      startedFerret.href = '/d/fy_daemon_a/settings/runtimes';
      try {
        await toTheFerret([['lessons', 'lessons', 'Lessons']], { gate: () => new Promise<void>(() => undefined) });
        await later(500);
        const cover = must(view?.container.querySelector('[data-flow-opening]'), 'the wait');
        expect(cover.textContent).toContain('Opening Settings…');
        expect(cover.querySelector('[data-flow-open-now]')?.textContent).toBe('Open Settings');
        await press('[data-flow-open-now]');
        expect(window.location.pathname).toBe('/d/fy_daemon_a/settings/runtimes');
      } finally {
        startedFerret.href = undefined;
      }
    });
  });

  it('a default the machine refused to write is never called done: it is left for later and named on the ferret page', async () => {
    await asFerretStarts(async () => {
      defaults.refuse.add('warden.warden');
      try {
        const run = await toTheFerret([['warden', 'warden', 'Warden']]);
        await later(100);
        expect(window.location.pathname).toBe(CHAT);
        expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['warden:later']);
        expect(unsavedNames()).toEqual(['Warden']);
      } finally {
        defaults.refuse.clear();
      }
    });
  });

  /** The machine is away while the defaults run: the Warden's save fails, the ones after it are not started, no record lands. */
  const awayAtTheEnd = async (
    body: (run: ReturnType<typeof setup>, back: () => Promise<void>) => Promise<void>,
    grants?: () => Promise<unknown>,
  ): Promise<void> =>
    asFerretStarts(async () => {
      const failSteps = new Set(['warden', 'lessons', 'speedups']);
      defaults.writes = [];
      defaults.refuse.add('warden.warden');
      try {
        const run = await toTheFerret(
          [
            ['warden', 'warden', 'Warden'],
            ['lessons', 'lessons', 'Lessons'],
          ],
          { failSteps, ...(grants === undefined ? {} : { grants }) },
        );
        await interact(() => run.reach(true, false));
        await later(3_100);
        expect(window.location.pathname).not.toBe(CHAT);
        expect(defaults.writes).toEqual(['warden.warden=rules']);
        await body(run, async () => {
          failSteps.clear();
          defaults.refuse.clear();
          await interact(() => run.reach(true));
        });
      } finally {
        defaults.refuse.clear();
        defaults.hold = undefined;
        defaults.writes = [];
      }
    });

  it('a default whose save failed while the machine was away is saved when it is back, before the ferret page opens', async () => {
    await awayAtTheEnd(async (run, back) => {
      let release: () => void = () => undefined;
      defaults.hold = new Promise<void>(resolve => (release = resolve));
      await back();
      await later(500);
      expect(window.location.pathname).not.toBe(CHAT);
      release();
      await later(200);
      expect(defaults.writes).toEqual(['warden.warden=rules', 'warden.warden=rules']);
      expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['warden:done', 'lessons:done']);
      expect(window.location.pathname).toBe(CHAT);
      expect(unsavedNames()).toEqual([]);
    });
  });

  it('a "later" that lands after a short cut does not open the ferret before the save has run again', async () => {
    await asFerretStarts(async () => {
      let land: () => void = () => undefined;
      let release: () => void = () => undefined;
      defaults.writes = [];
      defaults.refuse.add('warden.warden');
      try {
        const run = await toTheFerret([['warden', 'warden', 'Warden']], {
          gate: state => (state === 'later' ? new Promise<void>(resolve => (land = resolve)) : undefined),
        });
        await later(40);
        await interact(() => run.reach(true, false));
        await later(1_000);
        await interact(() => run.reach(true));
        defaults.refuse.clear();
        defaults.hold = new Promise<void>(resolve => (release = resolve));
        await interact(() => land());
        await later(200);
        expect(window.location.pathname).not.toBe(CHAT);
        release();
        await later(200);
        expect(defaults.writes).toEqual(['warden.warden=rules', 'warden.warden=rules']);
        expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['warden:later', 'warden:done']);
        expect(window.location.pathname).toBe(CHAT);
      } finally {
        release();
        defaults.refuse.clear();
        defaults.hold = undefined;
        defaults.writes = [];
      }
    });
  });

  it('Try all again while another default still runs waits for it, then saves the one that failed', async () => {
    await asFerretStarts(async () => {
      const failSteps = new Set(['warden']);
      let release: () => void = () => undefined;
      defaults.writes = [];
      defaults.hold = new Promise<void>(resolve => (release = resolve));
      defaults.holds = 'voice.speedups';
      defaults.refuse.add('warden.warden');
      try {
        // Lessons ends alone, first; then the two others run side by side: the Warden's save fails, the other one hangs.
        const run = await toTheFerret(
          [
            ['lessons', 'lessons', 'Lessons'],
            ['warden', 'warden', 'Warden'],
            ['voice', 'speedups', 'Speed-ups'],
          ],
          { failSteps },
        );
        await later(100);
        expect(defaults.writes).toEqual(['warden.warden=rules']);
        failSteps.clear();
        defaults.refuse.clear();
        await press('[data-flow-retry-save]');
        await later(100);
        expect(defaults.writes).toHaveLength(1);
        release();
        await later(200);
        expect(defaults.writes).toEqual(['warden.warden=rules', 'voice.speedups=off', 'warden.warden=rules']);
        expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual([
          'lessons:done',
          'speedups:done',
          'warden:done',
        ]);
        expect(window.location.pathname).toBe(CHAT);
      } finally {
        release();
        defaults.refuse.clear();
        defaults.hold = undefined;
        defaults.holds = undefined;
        defaults.writes = [];
      }
    });
  });

  it('with a passkey for every act no default is saved by itself: they stay named, and Try all again saves them', async () => {
    await awayAtTheEnd(
      async (run, back) => {
        await back();
        await later(5_000);
        expect(defaults.writes).toHaveLength(1);
        expect(run.answers).toEqual([]);
        expect(window.location.pathname).not.toBe(CHAT);
        await press('[data-flow-retry-save]');
        await later(200);
        expect(defaults.writes).toHaveLength(2);
        expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['warden:done', 'lessons:done']);
      },
      async () => ({ capabilities: [fleetConfigure(false, 'step-up-required')] }),
    );
  });

  it('a record the machine refuses keeps the end page, which says so with Try again', async () => {
    await asFerretStarts(async () => {
      await toTheFerret([['lessons', 'lessons', 'Lessons']], { failSteps: new Set(['lessons']) });
      await later(10_500);
      expect(window.location.pathname).not.toBe(CHAT);
      expect(view?.container.querySelector('[data-flow-end] [role="alert"]')).not.toBeNull();
      expect(view?.container.querySelector('[data-step-next]')?.textContent).toBe('Open your ferret');
    });
  });

  it('without a router the first ferret still ends on the end page, which opens its conversation', async () => {
    startedFerret.value = true;
    try {
      view = await mount(setup({ machines: [atlas()], storage: ledgerWithAppearance() }).tree);
      await settle();
      await next();
      await settle();
      expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
      expect(view.container.querySelector('[data-step-next]')?.textContent).toBe('Open your ferret');
    } finally {
      startedFerret.value = false;
    }
  });

  it('Skip for now goes to the end page with the machine as the way on, and records later on this device', async () => {
    const run = setup({ machines: [atlas()], storage: ledgerWithAppearance() });
    view = await mount(run.tree);
    await settle();
    await click('Skip for now');
    await settle();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(view.container.querySelector('[data-step-next]')?.textContent).toBe('Open this machine');
    const later = JSON.parse(run.store.get(CLIENT_LATER_KEY) ?? '{}') as { steps: object };
    expect(Object.keys(later.steps)).toEqual(['projects.first-ferret']);
  });

  const DRAFT = `fy.projects.first-ferret.${A}`;

  it('Skip for now leaves no folder draft behind on this device (E-257 MUST 3)', async () => {
    const run = setup({ machines: [atlas()], storage: ledgerWithAppearance() });
    run.store.set(DRAFT, JSON.stringify({ picks: ['/home/k/atlas'], madeIds: [] }));
    view = await mount(run.tree);
    await settle();
    await click('Skip for now');
    await settle();
    expect(run.store.has(DRAFT)).toBe(false);
  });

  it('a run that reaches its end leaves no folder draft behind (E-257 MUST 3)', async () => {
    const run = setup({ machines: [atlas()], storage: ledgerWithAppearance() });
    run.store.set(DRAFT, JSON.stringify({ picks: ['/home/k/atlas'], madeIds: [] }));
    view = await mount(run.tree);
    await settle();
    await next();
    await settle();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(run.store.has(DRAFT)).toBe(false);
  });

  it('opening the flow on project setup keeps the draft: only Skip for now and the end of the run forget it (E-257 MUST 3)', async () => {
    const run = setup({ machines: [atlas()], storage: ledgerWithAppearance() });
    run.store.set(DRAFT, JSON.stringify({ picks: ['/home/k/atlas'], madeIds: [] }));
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('projects.first-ferret');
    expect(run.store.has(DRAFT)).toBe(true);
  });

  it('resumes in project setup: with everything else answered, the run starts on it, not at machine setup', async () => {
    view = await mount(setup({ machines: [atlas()], storage: ledgerWithAppearance() }).tree);
    await settle();
    expect(pageKey()).toBe('projects.first-ferret');
    expect(view.container.querySelector('[data-step-back]')).toBeNull();
  });
});

describe('Connect GitHub never pulls a finished setup back (O9-10)', () => {
  const clientStep = (id: string, title: string, order: number) => ({
    plugin: 'projects',
    id,
    title,
    order,
    side: 'client' as const,
    group: 'Projects',
    stepHost: true as const,
    state: 'pending' as const,
  });
  /** A machine whose own setup is finished, upgraded to carry Projects' two device pages, in the order the manifest gives them: Connect GitHub (89) BEFORE Your first ferret (90). */
  const upgraded = (): Machine => {
    const machine = fakeDaemon(A, 'Studio', { withFake: false });
    return {
      ...machine,
      steps: [
        ...machine.steps.map(step => ({ ...step, state: 'done' as const })),
        clientStep('github', 'Connect GitHub', 89),
        clientStep('first-ferret', 'Your first ferret', 90),
      ],
    };
  };
  const ledgerOf = (...keys: string[]): Map<string, string> =>
    new Map([
      [
        CLIENT_LEDGER_KEY,
        JSON.stringify({ format: 1, steps: Object.fromEntries(keys.map(key => [key, { at: AT, daemons: [A] }])) }),
      ],
    ]);
  const GUIDED_REPAIR = '?phase=client&journey=pair';
  const ended = () => view?.container.querySelector('[data-flow-end]') !== null;
  const row = (key: string) => view?.container.querySelector(`[data-end-row="${key}"]`);
  afterEach(() => {
    machineHasProject.value = false;
  });

  it('an upgraded device that finished before, guided back through pairing, starts at the END (it is not asked to connect)', async () => {
    const run = setup({
      machines: [upgraded()],
      search: GUIDED_REPAIR,
      storage: ledgerOf('onboarding.appearance', 'projects.first-ferret'),
    });
    view = await mount(run.tree);
    await settle();
    expect(ended()).toBe(true);
    // Nothing was answered or recorded on the way, and the summary neither lists nor asks for Connect GitHub.
    expect(run.writes).toEqual([]);
    expect(row('client:projects.github')).toBeNull();
    expect(view.container.querySelector('[data-onboarding-summary-set]')).not.toBeNull();
  });

  /** A machine with Runtimes' "Start fresh or copy" page still to answer (answering is choosing, whatever came of it). */
  const withStart = (): Machine => {
    const machine = fakeDaemon(A, 'Studio', { withFake: false });
    return {
      ...machine,
      steps: [
        ...machine.steps,
        {
          plugin: 'runtimes',
          id: 'start',
          title: 'Start fresh or copy',
          order: 10,
          group: 'Runtimes',
          stepHost: true as const,
          state: 'pending' as const,
        },
      ],
    };
  };

  /** Answers every page with Next until the end page shows (a page the machine adds is never an endless walk). */
  const walkToEnd = async (): Promise<void> => {
    await settle();
    for (let pages = 0; pages < 6 && !ended(); pages += 1) {
      await next();
      await settle();
    }
  };

  /** The ferret on the end page's ledge. */
  const endPose = (): string | null | undefined =>
    view?.container.querySelector('[data-flow-end] .fy-spf__ferret, .fy-spf__ferret')?.getAttribute('data-pose');

  it('the done page does not tick Runtimes when no runtime was made', async () => {
    view = await mount(setup({ machines: [withStart()] }).tree);
    await walkToEnd();
    expect(ended()).toBe(true);
    expect(row('daemon:runtimes')?.getAttribute('data-end-state')).toBe('later');
    expect(row('daemon:runtimes')?.querySelector('[data-mark="done"]')).toBeNull();
    // Something is left: the ferret sits, it does not cheer.
    expect(endPose()).toBe('sit');
  });

  it('and does not tick a page that was shown and left with nothing decided (Lessons, Shells), but ticks the rest', async () => {
    const base = withStart();
    const machine: Machine = {
      ...base,
      steps: [
        ...base.steps,
        {
          plugin: 'lessons',
          id: 'choose',
          title: 'Learn rules',
          order: 20,
          group: 'Lessons',
          stepHost: true as const,
          state: 'pending' as const,
        },
      ],
    };
    view = await mount(setup({ machines: [machine] }).tree);
    await walkToEnd();
    expect(ended()).toBe(true);
    expect(row('daemon:lessons')?.getAttribute('data-end-state')).toBe('later');
    expect(row('daemon:lessons')?.querySelector('[data-mark="done"]')).toBeNull();
    expect(row('daemon:onboarding')?.getAttribute('data-end-state') ?? 'done').toBe('done');
  });

  it('nor when the machine has runtimes but none can start', async () => {
    view = await mount(
      setup({
        machines: [withStart()],
        runtimes: [{ id: 'codex-default', name: 'Codex (you)', harness: 'codex', available: false }],
      }).tree,
    );
    await walkToEnd();
    expect(ended()).toBe(true);
    expect(row('daemon:runtimes')?.getAttribute('data-end-state')).toBe('later');
  });

  it('and ticks it once the machine has a runtime', async () => {
    view = await mount(
      setup({
        machines: [withStart()],
        runtimes: [{ id: 'codex-default', name: 'Codex (you)', harness: 'codex' }],
      }).tree,
    );
    await walkToEnd();
    expect(ended()).toBe(true);
    expect(row('daemon:runtimes')?.getAttribute('data-end-state')).toBe('done');
    // Everything is done: the ferret cheers (the deleted end-mascot test was the only one that named it).
    expect(endPose()).toBe('cheer');
  });

  it('the same device whose project page was left for later (Skip for now) also ends', async () => {
    const store = ledgerOf('onboarding.appearance', 'projects.first-ferret');
    store.set(CLIENT_LATER_KEY, JSON.stringify({ format: 1, steps: { 'projects.first-ferret': AT } }));
    view = await mount(setup({ machines: [upgraded()], search: GUIDED_REPAIR, storage: store }).tree);
    await settle();
    expect(ended()).toBe(true);
  });

  it('and so does one whose machine already has a project and whose first ferret was answered (nothing is drawn before Connect GitHub, so it passes itself over)', async () => {
    machineHasProject.value = true;
    view = await mount(
      setup({
        machines: [upgraded()],
        search: GUIDED_REPAIR,
        storage: ledgerOf('onboarding.appearance', 'projects.first-ferret'),
      }).tree,
    );
    await settle();
    expect(ended()).toBe(true);
    expect(row('client:projects.github')).toBeNull();
  });

  it('a run that DID draw a page offers it, in the manifest order: Connect GitHub (89), then project setup (90), then the end', async () => {
    view = await mount(setup({ machines: [upgraded()], search: GUIDED_REPAIR }).tree);
    await settle();
    expect(pageKey()).toBe('onboarding.appearance');
    await next();
    await settle();
    expect(pageKey()).toBe('projects.github');
    // Connect GitHub is counted up front (O12 S3): the total on Projects is already the total on the first ferret.
    expect(progressText()).toStartWith('Step 2 of 3 · Projects');
    await next();
    await settle();
    expect(pageKey()).toBe('projects.first-ferret');
    expect(progressText()).toStartWith('Step 3 of 3 · Projects');
    await press('[data-step-back]');
    await settle();
    expect(progressText()).toStartWith('Step 2 of 3 · Projects');
  });

  describe('the mark the pages leave must never reopen setup at every start (second device, machine with projects)', () => {
    const asStorage = (store: Map<string, string>) => ({
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    });

    it('closed on the GitHub page: setup comes back (the mark is open)', async () => {
      machineHasProject.value = true;
      const run = setup({ machines: [upgraded()], search: GUIDED_REPAIR });
      view = await mount(run.tree);
      await settle();
      await next(); // appearance
      await settle();
      expect(pageKey()).toBe('projects.github');
      expect(unfinishedProjectSetup(asStorage(run.store))).toBe(A);
    });

    it('walked to the end (Next, or Skip for now, then the first ferret answered or passed): no mark stays', async () => {
      machineHasProject.value = true;
      const run = setup({ machines: [upgraded()], search: GUIDED_REPAIR });
      view = await mount(run.tree);
      await settle();
      for (let pages = 0; pages < 6 && !ended(); pages += 1) {
        await next();
        await settle();
      }
      expect(ended()).toBe(true);
      expect(unfinishedProjectSetup(asStorage(run.store))).toBeUndefined();
    });

    it('a finished setup (the first ferret answered) opens no mark and is not reopened', async () => {
      machineHasProject.value = true;
      const run = setup({
        machines: [upgraded()],
        search: GUIDED_REPAIR,
        storage: ledgerOf('onboarding.appearance', 'projects.first-ferret'),
      });
      view = await mount(run.tree);
      await settle();
      expect(ended()).toBe(true);
      expect(unfinishedProjectSetup(asStorage(run.store))).toBeUndefined();
    });
  });

  it('Skip for now on project setup forgets the folder draft at once, before the next page (E-257 MUST 3)', async () => {
    const run = setup({ machines: [upgraded()], search: GUIDED_REPAIR, storage: ledgerOf('onboarding.appearance') });
    const draft = `fy.projects.first-ferret.${A}`;
    run.store.set(draft, JSON.stringify({ picks: ['/home/k/atlas'], madeIds: [] }));
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('projects.github');
    // Skip for now on Connect GitHub leads straight to the first ferret; skipping THAT forgets the folder draft at once.
    await click('Skip for now');
    await settle();
    expect(pageKey()).toBe('projects.first-ferret');
    await click('Skip for now');
    await settle();
    expect(run.store.has(draft)).toBe(false);
  });

  it('a machine with a project still offers it to a run that drew an earlier page', async () => {
    machineHasProject.value = true;
    view = await mount(setup({ machines: [upgraded()], search: GUIDED_REPAIR }).tree);
    await settle();
    await next(); // appearance
    await settle();
    expect(pageKey()).toBe('projects.github');
  });

  it('Back from project setup lands on Connect GitHub and STAYS there, even when the machine has a project by then', async () => {
    machineHasProject.value = true; // the machine has one by the time the person is back here: the run made it
    const run = setup({ machines: [upgraded()], search: GUIDED_REPAIR, storage: ledgerOf('onboarding.appearance') });
    machineHasProject.value = false;
    view = await mount(run.tree);
    await settle();
    expect(pageKey()).toBe('projects.github');
    await next();
    await settle();
    expect(pageKey()).toBe('projects.first-ferret');
    machineHasProject.value = true;
    await press('[data-step-back]');
    await settle();
    expect(pageKey()).toBe('projects.github');
    await settle();
    expect(pageKey()).toBe('projects.github');
  });

  it('Skip for now on Connect GitHub ends, remembers it for later, and "Finish later" opens the GitHub accounts page', async () => {
    const run = setup({
      machines: [upgraded()],
      search: GUIDED_REPAIR,
      storage: ledgerOf('onboarding.appearance', 'projects.first-ferret'),
    });
    // Everything else is answered, so the offer is only reached by a run that drew something: a Back-and-forth is not one, so start unanswered.
    run.store.delete(CLIENT_LEDGER_KEY);
    view = await mount(run.tree);
    await settle();
    await next(); // appearance
    await settle();
    expect(pageKey()).toBe('projects.github');
    await click('Skip for now');
    await settle();
    // Skip for now leads straight to the first ferret, never to a second question about GitHub.
    expect(pageKey()).toBe('projects.first-ferret');
    await next();
    await settle();
    expect(ended()).toBe(true);
    const later = JSON.parse(run.store.get(CLIENT_LATER_KEY) ?? '{}') as { steps: object };
    expect(Object.keys(later.steps)).toEqual(['projects.github']);
    const link = row('client:projects.github')?.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/d/fy_daemon_a/settings/git-accounts/accounts');
    expect(row('client:projects.github')?.textContent).toContain('Finish later');
  });
});

describe('steps the setup never asks (asked: false)', () => {
  /** The accessible name of a row's link, computed as a browser does: the labelledby parts, in their order, joined by a space. */
  const nameOf = (key: string): string => {
    const link = must(view?.container.querySelector(`[data-defaults-change="${key}"]`), `${key} link`);
    const ids = (link.getAttribute('aria-labelledby') ?? '').split(' ').filter(id => id !== '');
    return ids
      .map(id => {
        // Parts marked aria-hidden (the chevron) are left out of a name, as the accessible-name computation does.
        const part = view?.container.querySelector(`[id="${id}"]`)?.cloneNode(true) as HTMLElement | undefined;
        for (const hidden of part?.querySelectorAll('[aria-hidden="true"]') ?? []) hidden.remove();
        return (part?.textContent ?? '').trim();
      })
      .join(' ');
  };
  const unasked = (plugin: string, id: string, title: string, order: number, side: 'daemon' | 'client' = 'daemon') => ({
    plugin,
    id,
    title,
    order,
    side,
    stepHost: true as const,
    asked: false as const,
    state: 'pending' as const,
  });
  const welcome = fakeDaemon(A, 'Studio').steps.find(step => step.id === 'welcome');
  const machine = (state: 'pending' | 'done' = 'pending'): Machine => ({
    id: A,
    name: 'Studio',
    steps: [
      { ...must(welcome, 'a welcome step'), state },
      { ...unasked('voice', 'speedups', 'Speed-ups', 6), state },
      { ...unasked('warden', 'warden', 'Let the Warden watch your ferrets?', 60), state },
      unasked('projects', 'github', 'Connect GitHub', 89, 'client'),
    ],
  });
  const settleAll = async (): Promise<void> => {
    for (let round = 0; round < 6; round += 1) await settle();
  };
  const reachEnd = async (run: ReturnType<typeof setup>): Promise<void> => {
    view = await mount(run.tree);
    await settle();
    await next();
    await settleAll();
  };
  const rowKeys = (): string[] =>
    [...(view?.container.querySelectorAll('[data-defaults-row]') ?? [])].map(row =>
      String(row.getAttribute('data-defaults-row')),
    );
  const reset = (): void => {
    defaults.writes = [];
    defaults.refuse = new Set();
  };

  it('never draws a page for it, and the bar and the total count only the asked steps', async () => {
    reset();
    view = await mount(setup({ machines: [machine()] }).tree);
    await settle();
    expect(pageKey()).toBe('fake-pack.welcome');
    expect(progressText()).toStartWith('Step 1 of 1');
    expect(view.container.querySelector('[data-default-page]')).toBeNull();
    expect(defaults.writes).toEqual([]);
    await next();
    await settleAll();
    expect(view.container.querySelector('[data-default-page]')).toBeNull();
    expect(view.container.querySelector('[data-flow-page="voice.speedups"]')).toBeNull();
  });

  it('answers each with its OWN default at the closing page: written once, recorded done, listed with a working Change link', async () => {
    reset();
    const run = setup({ machines: [machine()] });
    await reachEnd(run);
    expect(view?.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(defaults.writes).toEqual(['voice.speedups=off', 'warden.warden=rules']);
    expect(run.answers.filter(answer => answer.state === 'done').map(answer => answer.step)).toEqual(
      expect.arrayContaining(['speedups', 'warden']),
    );
    // Every row's Change link goes to its own Settings page.
    expect(rowKeys()).toEqual(['warden.warden', 'voice.speedups']);
    const change = (key: string) =>
      view?.container.querySelector(`[data-defaults-change="${key}"]`)?.getAttribute('href');
    expect(change('voice.speedups')).toBe(`/d/${A}/settings/voice/speedups`);
    expect(change('warden.warden')).toBe(`/d/${A}/settings/warden`);
    expect(view?.container.querySelector('[data-defaults-pending]')).toBeNull();
  });

  it('makes the WHOLE row the one tap target of its Change link, named after the row', async () => {
    reset();
    const base = machine();
    const look = unasked('onboarding', 'appearance', 'Appearance', 7, 'client');
    const run = setup({ machines: [{ ...base, steps: [...base.steps, look] }] });
    await reachEnd(run);
    const rows = [...(view?.container.querySelectorAll('[data-defaults-row]') ?? [])];
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      const key = String(row.getAttribute('data-defaults-row'));
      // One link per row, and it holds the row's own words: the tap target is the row, not the two words at its end.
      const links = row.querySelectorAll('a');
      expect(links, `${key}: one link per row`).toHaveLength(1);
      const link = must(links[0], `${key} link`);
      expect(link.getAttribute('data-defaults-change'), key).toBe(key);
      expect(link.contains(row.querySelector('.fy-end__name')), `${key}: the name is inside the link`).toBe(true);
      expect(link.contains(row.querySelector('.fy-end__mark')), `${key}: the mark is inside the link`).toBe(true);
    }
    // The link's accessible NAME is the row's name, its note and its action, in that order: an aria-label would replace the note,
    // and "Ferrets act without asking"-style notes are safety sentences a screen reader must still hear.
    expect(nameOf('voice.speedups')).toBe('Speed-ups Off until you add a key. Change');
    expect(nameOf('onboarding.appearance')).toMatch(/^Look .+ Change$/u);
    expect(view?.container.querySelector('[data-defaults-change]')?.hasAttribute('aria-label')).toBe(false);
  });

  it('sends the Look row to the Look and feel page, which holds the look now, not to This device', async () => {
    reset();
    const base = machine();
    const look = unasked('onboarding', 'appearance', 'Appearance', 7, 'client');
    const run = setup({ machines: [{ ...base, steps: [...base.steps, look] }] });
    await reachEnd(run);
    const href = view?.container.querySelector('[data-defaults-change="onboarding.appearance"]')?.getAttribute('href');
    expect(href).toBe(`/d/${A}/settings/appearance`);
    expect(href).not.toContain('/settings/device');
  });

  it('offers GitHub on the closing page and never answers it for the person', async () => {
    reset();
    const run = setup({ machines: [machine()] });
    await reachEnd(run);
    const offer = view?.container.querySelector('[data-flow-end-offer="github"]');
    expect(offer).not.toBeNull();
    expect(view?.container.querySelector('[data-flow-end-offer-link="github"]')?.getAttribute('href')).toBe(
      `/d/${A}/settings/git-accounts/accounts`,
    );
    expect(rowKeys()).not.toContain('projects.github');
    expect(run.store.get(CLIENT_LEDGER_KEY) ?? '').not.toContain('projects.github');
  });

  it('the small card goes when a GitHub account is already there, and stays when none is or the list wants the passkey', async () => {
    for (const [accounts, shown] of [
      [[{ id: 'github-1', login: 'anna' }], false],
      [[], true],
      ['passkey', true],
    ] as const) {
      reset();
      const run = setup({ machines: [machine()], gitAccounts: accounts });
      await reachEnd(run);
      await settleAll();
      expect(view?.container.querySelector('[data-flow-end-offer="github"]') !== null, JSON.stringify(accounts)).toBe(
        shown,
      );
      await view?.unmount();
      view = undefined;
    }
  });

  it('draws no card while the account read is still out (it would show and go), and the card comes with a "none"', async () => {
    reset();
    const run = setup({ machines: [machine()], gitAccounts: 'hang' });
    await reachEnd(run);
    await settleAll();
    expect(view?.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(view?.container.querySelector('[data-flow-end-offer="github"]')).toBeNull();
  });

  it('a page that is never drawn and remembers "unfinished" (Lessons headless) is set, not left: the heading reads "You\'re set."', async () => {
    reset();
    const base = machine();
    const lessons = unasked('lessons', 'lessons', 'Lessons', 70);
    const run = setup({ machines: [{ ...base, steps: [...base.steps, lessons] }] });
    await reachEnd(run);
    expect(view?.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(view?.container.querySelector('.fy-spf__title')?.textContent).toBe("You're set.");
    expect(
      view?.container.querySelector('[data-defaults-row="lessons.lessons"]')?.getAttribute('data-defaults-state'),
    ).toBe('set');
  });

  it('a reload after the defaults were recorded writes nothing again', async () => {
    reset();
    await reachEnd(setup({ machines: [machine()] }));
    expect(defaults.writes).toHaveLength(2);
    await view?.unmount();
    // The machine now holds both answers; a fresh flow resumes at the closing page.
    view = await mount(setup({ machines: [machine('done')] }).tree);
    await settleAll();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(defaults.writes).toHaveLength(2);
    expect(rowKeys()).toEqual(['warden.warden', 'voice.speedups']);
  });

  it('a reload with only the first recorded writes only the second, and the first is never written twice', async () => {
    reset();
    const half: Machine = {
      ...machine(),
      steps: machine().steps.map(step => (step.id === 'speedups' ? { ...step, state: 'done' as const } : step)),
    };
    view = await mount(setup({ machines: [half] }).tree);
    await settle();
    await next();
    await settleAll();
    expect(defaults.writes).toEqual(['warden.warden=rules']);
  });

  /** The machine holds "later" for the Warden's default; `named`: the line on the page before still names it. */
  const wardenLeft = async (named: boolean): Promise<ReturnType<typeof setup>> => {
    const left: Machine = {
      ...machine('done'),
      steps: machine('done').steps.map(step => (step.id === 'warden' ? { ...step, state: 'later' as const } : step)),
    };
    if (named) leaveNotSaved(A, new Map([['warden.warden', 'Warden']]));
    const run = setup({ machines: [left] });
    view = await mount(<RouterProvider>{run.tree}</RouterProvider>);
    await settleAll();
    return run;
  };

  it('Open setup from "steps not finished" saves the default it names, and only then is the line gone', async () => {
    reset();
    const run = await wardenLeft(true);
    expect(defaults.writes).toEqual(['warden.warden=rules']);
    expect(run.answers.map(answer => `${answer.step}:${answer.state}`)).toEqual(['warden:done']);
    expect(readNotSaved().get(A)).toBeUndefined();
  });

  it('refused again, the line still names it after the page is left', async () => {
    reset();
    defaults.refuse = new Set(['warden.warden']);
    await wardenLeft(true);
    await press('[data-step-next]');
    const said = [...(readNotSaved().get(A)?.values() ?? [])];
    reset();
    expect(said).toHaveLength(1);
  });

  it('a default left for later that no line names is not written by opening the setup', async () => {
    reset();
    await wardenLeft(false);
    expect(defaults.writes).toEqual([]);
  });

  it('a refused default is left for later and stops the rest: nothing else is written, one refusal meets the person', async () => {
    reset();
    defaults.refuse = new Set(['voice.speedups']);
    const run = setup({ machines: [machine()] });
    await reachEnd(run);
    expect(defaults.writes).toEqual(['voice.speedups=off']);
    expect(run.answers.filter(answer => answer.state === 'later').map(answer => answer.step)).toEqual(
      expect.arrayContaining(['speedups', 'warden']),
    );
    const row = view?.container.querySelector('[data-defaults-row="voice.speedups"]');
    expect(row?.getAttribute('data-defaults-state')).toBe('later');
    // Not applied: no tick, and the line says only what is true. The link still says Change (there is a setting to look at).
    expect(row?.querySelector('[data-mark="none"]')).not.toBeNull();
    expect(nameOf('voice.speedups')).toBe('Speed-ups Setup could not confirm this. Change');
  });

  // 2d: a row tells what is TRUE. The default's own words stand only when THIS run applied the default, the write was answered as in
  // effect, and nobody pressed Change since; everything else is the neutral line (never a reading, so always true).
  const noteOf = (key: string): string | undefined =>
    view?.container.querySelector(`[data-defaults-row="${key}"] .fy-end__note`)?.textContent ?? undefined;

  it('2d (applied here): the default words stand, with a tick', async () => {
    reset();
    await reachEnd(setup({ machines: [machine()] }));
    expect(noteOf('voice.speedups')).toBe('Off until you add a key.');
    expect(noteOf('warden.warden')).toBe('Watches your ferrets with rules only: free, and no key needed.');
  });

  it('2d (found / earlier run): setup opened again another day says only what is always true, and writes nothing', async () => {
    reset();
    view = await mount(setup({ machines: [machine('done')] }).tree);
    await settleAll();
    expect(defaults.writes).toEqual([]);
    expect(noteOf('voice.speedups')).toBe('Kept as it is on this machine.');
    expect(noteOf('warden.warden')).toBe('Kept as it is on this machine.');
    expect(
      view.container.querySelector('[data-defaults-row="voice.speedups"]')?.getAttribute('data-defaults-state'),
    ).toBe('set');
  });

  it('2d (device row): the same neutral line says "on this device"', async () => {
    reset();
    const base = machine('done');
    const look = unasked('onboarding', 'appearance', 'Appearance', 7, 'client');
    const ledger = new Map<string, string>([
      [CLIENT_LEDGER_KEY, JSON.stringify({ format: 1, steps: { 'onboarding.appearance': { at: AT, daemons: [A] } } })],
    ]);
    view = await mount(setup({ machines: [{ ...base, steps: [...base.steps, look] }], storage: ledger }).tree);
    await settleAll();
    expect(noteOf('onboarding.appearance')).toBe('Kept as it is on this device.');
  });

  it('2d (Change pressed): the person took the row over, so it no longer claims the default, though this run applied it', async () => {
    reset();
    await reachEnd(setup({ machines: [machine()] }));
    expect(noteOf('voice.speedups')).toBe('Off until you add a key.');
    await press('[data-defaults-change="voice.speedups"]');
    await settle();
    expect(noteOf('voice.speedups')).toBe('Kept as it is on this machine.');
    // Only that row: the other default of this run still says what this run did.
    expect(noteOf('warden.warden')).toBe('Watches your ferrets with rules only: free, and no key needed.');
  });

  it('2d (middle click on Change): opening it in a new tab with the middle button also takes the row over', async () => {
    reset();
    await reachEnd(setup({ machines: [machine()] }));
    expect(noteOf('voice.speedups')).toBe('Off until you add a key.');
    await interact(() =>
      view?.container
        .querySelector('[data-defaults-change="voice.speedups"]')
        ?.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 })),
    );
    await settle();
    expect(noteOf('voice.speedups')).toBe('Kept as it is on this machine.');
  });
});

describe('the closing page after the Permissions question was left unanswered', () => {
  const CLAUDE = { key: 'claude-code', label: 'Claude Code' };
  /** Walks this device's pages (nothing is recorded on this device yet) to the closing page. */
  const toEnd = async (): Promise<void> => {
    for (let round = 0; round < 8 && view?.container.querySelector('[data-flow-end]') === null; round += 1) {
      await next();
      for (let again = 0; again < 4; again += 1) await settle();
    }
  };
  const left = (configFiles: Readonly<Record<string, string | null>>): ReturnType<typeof setup> => {
    const base = fakeDaemon(A, 'Studio');
    const steps = base.steps.map(step => ({ ...step, state: 'done' as const }));
    const permissions = {
      plugin: 'onboarding',
      id: 'permissions',
      title: 'How much may ferrets do alone?',
      order: 6,
      side: 'daemon' as const,
      stepHost: true as const,
      state: 'later' as const,
    };
    return setup({
      machines: [{ ...base, steps: [...steps, permissions], harnesses: [CLAUDE] } as unknown as Machine],
      configFiles,
    });
  };
  const rowWords = (): string | undefined =>
    view?.container.querySelector('[data-defaults-row="onboarding.permissions"] .fy-end__note')?.textContent ??
    undefined;

  it('says what each tool is doing now: without asking when nothing is written, limits after Keep within limits, waits for your OK', async () => {
    view = await mount(left({}).tree);
    await toEnd();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(rowWords()).toBe('Claude Code acts without asking.');
    await view.unmount();
    view = await mount(left({ 'harness-claude-code.yaml': 'permissionMode: auto\n' }).tree);
    await toEnd();
    expect(rowWords()).toBe('Claude Code stays within limits.');
  });

  it('says it could not read, never an answer, when the file cannot be read (and there is always a row for a step left for later)', async () => {
    view = await mount(left({ 'harness-claude-code.yaml': null }).tree);
    await toEnd();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(rowWords()).toBe('Could not read what applies for Claude Code.');
    // Nothing in effect is known, so the row carries no tick.
    expect(
      view.container.querySelector('[data-defaults-row="onboarding.permissions"]')?.getAttribute('data-defaults-state'),
    ).toBe('later');
  });

  it('carries the tick only when every tool is in effect', async () => {
    view = await mount(left({ 'harness-claude-code.yaml': 'permissionMode: auto\n' }).tree);
    await toEnd();
    expect(
      view.container.querySelector('[data-defaults-row="onboarding.permissions"]')?.getAttribute('data-defaults-state'),
    ).toBe('set');
  });
});

/**
 * PERMISSIONS THROUGH THE REAL FLOW (the reviewers' probes J, M, N, O, Q as tests): the real Permissions page and the real closing page over
 * a fake machine whose files can refuse a write, hang, or not check. What counts is what the person sees and what the machine records.
 */
describe('Permissions through the real flow: time and the last answer', () => {
  const CL = { key: 'claude-code', label: 'Claude Code', install: { found: true as const, version: '2.1.0' } };
  const CX = { key: 'codex', label: 'Codex', install: { found: true as const, version: '1.0.0' } };
  const row = (): string | null =>
    view?.container.querySelector('[data-defaults-row="onboarding.permissions"] .fy-end__note')?.textContent ?? null;
  const atEnd = (): boolean => view?.container.querySelector('[data-flow-end]') !== null;
  const states = (run: ReturnType<typeof setup>): string[] =>
    run.answers.filter(answer => answer.step === 'permissions').map(answer => answer.state);
  const pick = (mode: string) => press(`input[value="${mode}"]`);
  const toEnd = async (): Promise<void> => {
    for (let round = 0; round < 8 && !atEnd(); round += 1) {
      await next();
      await later(300);
    }
  };
  const begin = async (
    files: Record<string, string | null>,
    harnesses: readonly unknown[],
    extra: { readonly refusePut?: Set<string> } = {},
    agents = false,
  ): Promise<ReturnType<typeof setup>> => {
    const base = fakeDaemon(A, 'Studio');
    const steps = base.steps.map(step => ({ ...step, state: 'done' as const }));
    const make = (id: string, order: number) => ({
      plugin: 'onboarding',
      id,
      title: id,
      order,
      side: 'daemon' as const,
      group: 'This machine',
      stepHost: true as const,
      state: 'pending' as const,
    });
    const run = setup({
      machines: [
        {
          ...base,
          steps: [...steps, ...(agents ? [make('agents', 2)] : []), make('permissions', 6)],
          harnesses,
        } as unknown as Machine,
      ],
      configFiles: files,
      ...extra,
    });
    view = await mount(run.tree);
    await later(500);
    await settle();
    return run;
  };

  /** A one-tool fake machine whose WRITE is slow, so a test can say what happens while it is out. */
  const slowWrite = (ms: number) => {
    const file = { mode: 'skip', etag: 1 };
    const chaos = async (route: string, request: unknown): Promise<unknown> => {
      if (route === 'GET /v1/onboarding') return [CL];
      if (route === 'GET /v1/config/file')
        return {
          text: `permissionMode: ${file.mode}\n`,
          etag: `e${file.etag}`,
          absolutePath: '/fy/config/harness-claude-code.yaml',
        };
      const body = (request as { body: { text: string } }).body;
      await new Promise(resolve => setTimeout(resolve, ms));
      file.mode = body.text.includes('permissionMode: auto') ? 'auto' : 'skip';
      file.etag += 1;
      return { outcome: 'applied' };
    };
    return { file, chaos };
  };
  const beginSlow = async (ms: number) => {
    const world = slowWrite(ms);
    const base = fakeDaemon(A, 'Studio');
    const steps = base.steps.map(step => ({ ...step, state: 'done' as const }));
    const permissions = {
      plugin: 'onboarding',
      id: 'permissions',
      title: 'permissions',
      order: 6,
      side: 'daemon' as const,
      group: 'This machine',
      stepHost: true as const,
      state: 'pending' as const,
    };
    const run = setup({
      machines: [{ ...base, steps: [...steps, permissions], harnesses: [CL] } as unknown as Machine],
      configFiles: {},
      chaos: world.chaos,
    });
    view = await mount(run.tree);
    await later(500);
    return { run, world };
  };
  const decideLater = (): HTMLButtonElement | null =>
    view?.container.querySelector<HTMLButtonElement>('[data-permissions-decide-later]') ?? null;

  /** One tool whose reads and writes take as long as the test says (by the number of the call), with a log of what was sent. */
  const timed = async (options: { read?: (n: number) => number; write?: (n: number) => number; tools?: 1 | 2 }) => {
    const log: string[] = [];
    const twoTools = options.tools === 2;
    const file = { mode: 'skip', etag: 1 };
    const second = { mode: 'skip', etag: 1 };
    let reads = 0;
    let writes = 0;
    let out = 0;
    const chaos = async (route: string, request: unknown): Promise<unknown> => {
      if (route === 'GET /v1/onboarding') return twoTools ? [CL, CX] : [CL];
      if (route === 'GET /v1/config/file') {
        const path = (request as { query: { path: string } }).query.path;
        const which = path.includes('codex') ? second : file;
        reads += 1;
        const mine = reads;
        log.push(`read${mine}`);
        await new Promise(resolve => setTimeout(resolve, options.read?.(mine) ?? 0));
        return { text: `permissionMode: ${which.mode}\n`, etag: `e${which.etag}`, absolutePath: `/fy/config/${path}` };
      }
      writes += 1;
      const mine = writes;
      log.push(`write${mine}`);
      const body = (request as { body: { path: string; text: string } }).body;
      out += 1;
      if (out > 1) log.push('TWO-OUT');
      await new Promise(resolve => setTimeout(resolve, options.write?.(mine) ?? 0));
      out -= 1;
      const target = body.path.includes('codex') ? second : file;
      target.mode = body.text.includes('permissionMode: auto') ? 'auto' : 'skip';
      target.etag += 1;
      return { outcome: 'applied' };
    };
    const base = fakeDaemon(A, 'Studio');
    const steps = base.steps.map(step => ({ ...step, state: 'done' as const }));
    const permissions = {
      plugin: 'onboarding',
      id: 'permissions',
      title: 'permissions',
      order: 6,
      side: 'daemon' as const,
      group: 'This machine',
      stepHost: true as const,
      state: 'pending' as const,
    };
    const run = setup({
      machines: [
        { ...base, steps: [...steps, permissions], harnesses: twoTools ? [CL, CX] : [CL] } as unknown as Machine,
      ],
      configFiles: {},
      chaos,
    });
    view = await mount(run.tree);
    await later(500);
    return { run, file, second, log };
  };

  it('W1: Decide later while Next is still reading sends nothing after it: no write is started behind the person', async () => {
    // reads 1 (the page) is quick; read 2 (Next\'s own, before it writes) takes 25 s
    const { run, file, log } = await timed({ read: n => (n === 2 ? 25_000 : 0) });
    await pick('auto');
    await next();
    await later(10_500);
    expect(decideLater()).not.toBeNull();
    await press('[data-permissions-decide-later]');
    await later(300);
    expect(states(run)).toEqual(['later']);
    await later(30_000); // the read lands; the save must not go on to write
    expect(log.filter(entry => entry.startsWith('write'))).toEqual([]);
    expect(file.mode).toBe('skip');
  });

  it('W2: Back after that, a new visit that picks the safe answer: the old save stays stopped and loosens nothing', async () => {
    const { run, file, log } = await timed({ read: n => (n === 2 ? 25_000 : 0) });
    await pick('auto');
    await next();
    await later(10_500);
    await press('[data-permissions-decide-later]');
    await later(300);
    await press('[data-step-back]');
    await later(700);
    await pick('skip');
    await next();
    await later(30_000);
    expect(log.filter(entry => entry.startsWith('write'))).toEqual([]);
    expect(file.mode).toBe('skip');
    expect(states(run).at(-1)).toBe('done');
  });

  it('W3: a write already out when the person leaves may end, and no second tool is written behind them', async () => {
    const { run, file, second, log } = await timed({ tools: 2, write: n => (n === 1 ? 12_000 : 0) });
    await pick('auto');
    await next();
    await later(10_500);
    await press('[data-permissions-decide-later]');
    await later(300);
    await later(30_000);
    expect(log.filter(entry => entry.startsWith('write'))).toEqual(['write1']);
    expect(file.mode).toBe('auto');
    expect(second.mode).toBe('skip');
    expect(states(run)[0]).toBe('later');
  });

  it('a write has no timer: one that takes 60 s keeps Saving, never says it did not answer, and ends done when it lands', async () => {
    const { run, file, second, log } = await timed({ tools: 2, write: n => (n === 1 ? 60_000 : 0) });
    await pick('auto');
    await next();
    await later(55_000);
    expect(view?.container.querySelector('[data-permissions-checking]')).not.toBeNull();
    expect(view?.container.textContent).not.toContain('did not answer');
    expect(view?.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(true);
    await later(6_000);
    expect(file.mode).toBe('auto');
    await later(500);
    // the second tool is written only after the first write has ended: never two writes out at once
    expect(log).not.toContain('TWO-OUT');
    expect(second.mode).toBe('auto');
    expect(states(run)).toEqual(['done']);
  });

  it('a write has no timer: one that takes 12 s keeps Next and the choice off, never says it did not answer, and ends done when it lands', async () => {
    const { run, world } = await beginSlow(12_000);
    await pick('auto');
    await next();
    await later(9_000);
    expect(view?.container.querySelector('[data-permissions-checking]')).not.toBeNull();
    expect(view?.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(true);
    expect(view?.container.querySelector<HTMLInputElement>('input[value="skip"]')?.disabled).toBe(true);
    expect(view?.container.textContent).not.toContain('did not answer');
    expect(decideLater()).toBeNull(); // not yet: 10 s of holding Next
    await later(1_500);
    expect(decideLater()).not.toBeNull(); // 10 s of holding Next: the way out
    await later(2_500);
    expect(world.file.mode).toBe('auto');
    await later(500);
    expect(states(run)).toEqual(['done']);
  });

  it('Decide later while a write is out: recorded later, and the closing row reads again only when the write has ended', async () => {
    const { run, world } = await beginSlow(25_000);
    await pick('auto');
    await next();
    await later(10_500);
    await press('[data-permissions-decide-later]');
    await later(300);
    expect(states(run)).toEqual(['later']);
    await toEnd();
    expect(row()).toBe('Checking what applies…'); // the write has not ended: nothing is said yet
    await later(26_000);
    expect(world.file.mode).toBe('auto');
    expect(row()).toBe('Claude Code stays within limits.');
  });

  it('a write that broke off with no answer says so, then what the file says', async () => {
    const file = { mode: 'skip' };
    const base = fakeDaemon(A, 'Studio');
    const steps = base.steps.map(step => ({ ...step, state: 'done' as const }));
    const run = setup({
      machines: [
        {
          ...base,
          steps: [
            ...steps,
            {
              plugin: 'onboarding',
              id: 'permissions',
              title: 'permissions',
              order: 6,
              side: 'daemon' as const,
              group: 'This machine',
              stepHost: true as const,
              state: 'pending' as const,
            },
          ],
          harnesses: [CL],
        } as unknown as Machine,
      ],
      configFiles: {},
      chaos: async (route: string) => {
        if (route === 'GET /v1/onboarding') return [CL];
        if (route === 'GET /v1/config/file')
          return {
            text: `permissionMode: ${file.mode}\n`,
            etag: 'e',
            absolutePath: '/fy/config/harness-claude-code.yaml',
          };
        throw new Error('The connection was lost.');
      },
    });
    view = await mount(run.tree);
    await later(500);
    await pick('auto');
    await next();
    await later(500);
    const said = view?.container.textContent ?? '';
    expect(said).toContain('No answer for Claude Code.');
    expect(said).not.toContain('Nothing was changed');
    expect(states(run)).toEqual([]);
  });

  it('J: a tool whose install fact has not arrived is never "no tools": the question waits, Next is off, and the cover says Decide later (recorded later, never skipped)', async () => {
    const run = await begin({ 'harness-claude-code.yaml': '' }, [{ key: 'claude-code', label: 'Claude Code' }]);
    expect(pageKey()).toBe('onboarding.permissions');
    expect(view?.container.querySelector('[data-permissions-defaults]')).toBeNull();
    expect(view?.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(true);
    expect(states(run)).toEqual([]);
    await later(10_500);
    const way = must(view?.container.querySelector<HTMLButtonElement>('[data-flow-skip]'), 'the cover way out');
    expect(way.textContent).toBe('Decide later');
    await press('[data-flow-skip]');
    await later(300);
    expect(states(run)).toEqual(['later']);
  });

  it('M: done for one tool, then a second is added and its file does not check: the record becomes LATER, with a row that says so', async () => {
    const files: Record<string, string | null> = { 'harness-claude-code.yaml': '', 'harness-codex.yaml': '' };
    const run = await begin(files, [CL, CX], {}, true);
    await press('input[value="codex"], [data-agent="codex"] input');
    await next();
    await later(500);
    await pick('auto');
    await next();
    await later(300);
    expect(states(run)).toEqual(['done']);
    for (let n = 0; n < 4 && pageKey() !== 'onboarding.agents'; n += 1) {
      await press('[data-step-back]');
      await later(300);
    }
    files['harness-codex.yaml'] = 'BAD';
    await press('input[value="codex"], [data-agent="codex"] input');
    await next();
    await later(500);
    await pick('auto');
    await next();
    await later(300);
    await next();
    await later(300);
    await toEnd();
    expect(states(run).at(-1)).toBe('later');
    expect(row()).toContain('Could not read what applies for Codex.');
    expect(
      view?.container
        .querySelector('[data-defaults-row="onboarding.permissions"]')
        ?.getAttribute('data-defaults-state'),
    ).toBe('later');
  });

  it('Q: done for one tool, then a second tool refuses the write: LATER replaces done, and the row says what applies', async () => {
    const files: Record<string, string | null> = { 'harness-claude-code.yaml': '', 'harness-codex.yaml': '' };
    const run = await begin(files, [CL, CX], { refusePut: new Set(['harness-codex.yaml']) }, true);
    await press('input[value="codex"]');
    await next();
    await later(500);
    await pick('auto');
    await next();
    await later(300);
    for (let n = 0; n < 4 && pageKey() !== 'onboarding.agents'; n += 1) {
      await press('[data-step-back]');
      await later(300);
    }
    await press('input[value="codex"]');
    await next();
    await later(500);
    await pick('auto');
    await next();
    await later(300);
    await next();
    await later(300);
    await toEnd();
    expect(states(run).at(-1)).toBe('later');
    expect(row()).toContain('Codex acts without asking.');
  });

  it('N: the closing row never keeps an old reading while a new one is taken; a read that does not come is said', async () => {
    const files: Record<string, string | null> = { 'harness-claude-code.yaml': '', 'harness-codex.yaml': '' };
    const run = await begin(files, [CL, CX], { refusePut: new Set(['harness-codex.yaml']) });
    await pick('auto');
    await next();
    await later(300);
    await next();
    await later(300);
    await toEnd();
    expect(row()).toBe('Claude Code stays within limits. Codex acts without asking.');
    for (let n = 0; n < 8 && pageKey() !== 'onboarding.permissions'; n += 1) {
      await press('[data-step-back]');
      await later(300);
    }
    files['harness-codex.yaml'] = 'BAD';
    await pick('skip');
    await next();
    await later(300);
    await next();
    await later(300);
    files['harness-claude-code.yaml'] = 'HANG';
    await toEnd();
    await later(3000);
    expect(row()).toBe('Checking what applies…');
    await later(8000);
    expect(row()).toBe('Could not read what applies.');
    expect(states(run).at(-1)).toBe('later');
  });
});

describe('optional tools on the closing page', () => {
  const tool = (id: string, state: string, needed = 'optional') => ({
    id,
    label: id,
    state,
    needed,
    line: `${id} line.`,
  });
  const line = (): string | null =>
    view?.container.querySelector('[data-flow-end-optional-tools]')?.textContent ?? null;
  const toEnd = async (): Promise<void> => {
    for (let round = 0; round < 10 && view?.container.querySelector('[data-flow-end]') === null; round += 1) {
      await next();
      for (let again = 0; again < 4; again += 1) await settle();
    }
  };

  it('says one line with the optional tools that are missing and where to get them (Settings, Tools)', async () => {
    view = await mount(setup({ hostTools: [tool('git', 'present'), tool('cloudflared', 'missing')] }).tree);
    await toEnd();
    expect(line()).toBe(
      'Optional tools not on this machine: cloudflared (the tunnel). Each adds one feature. Get them in Settings, Computer tools.',
    );
  });

  it('says nothing when the read fails (never that all is well), and nothing when every optional tool is here', async () => {
    view = await mount(setup({ hostTools: 'fails' }).tree);
    await toEnd();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(line()).toBeNull();
    await view.unmount();
    view = await mount(setup({ hostTools: [tool('git', 'present')] }).tree);
    await toEnd();
    expect(view.container.querySelector('[data-flow-end]')).not.toBeNull();
    expect(line()).toBeNull();
  });
});

describe('Permissions: one way out for every state', () => {
  const CL = { key: 'claude-code', label: 'Claude Code', install: { found: true as const, version: '2.1.0' } };
  const decideLater = (): HTMLButtonElement | null =>
    view?.container.querySelector<HTMLButtonElement>('[data-permissions-decide-later]') ?? null;

  it('a file that never answers: after the wait it says so with Try again, and after the second failure Decide later is there and records LATER', async () => {
    const base = fakeDaemon(A, 'Studio');
    const steps = base.steps.map(step => ({ ...step, state: 'done' as const }));
    const permissions = {
      plugin: 'onboarding',
      id: 'permissions',
      title: 'permissions',
      order: 6,
      side: 'daemon' as const,
      group: 'This machine',
      stepHost: true as const,
      state: 'pending' as const,
    };
    const run = setup({
      machines: [{ ...base, steps: [...steps, permissions], harnesses: [CL] } as unknown as Machine],
      configFiles: { 'harness-claude-code.yaml': 'HANG' },
    });
    view = await mount(run.tree);
    await later(500);
    expect(decideLater()).toBeNull();
    await later(30_000); // the read gives up after 30 s: the page says it did not answer, with Try again
    expect(view.container.querySelector('[data-permissions-retry]')).not.toBeNull();
    expect(decideLater()).toBeNull(); // failed once only
    await later(50); // a person takes a moment to press it
    await press('[data-permissions-retry]');
    await later(500);
    expect(decideLater()).toBeNull(); // not in the first second of a new read (a double tap on Try again)
    await later(30_000);
    expect(view.container.querySelector('[data-permissions-retry]')).not.toBeNull();
    expect(decideLater()).not.toBeNull(); // failed twice
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(true);
    await press('[data-permissions-decide-later]');
    await later(300);
    expect(run.answers.filter(answer => answer.step === 'permissions').map(answer => answer.state)).toEqual(['later']);
  });

  it('Try again that never ends: Next stays off and, after 10 s of holding, Decide later is offered', async () => {
    const base = fakeDaemon(A, 'Studio');
    const steps = base.steps.map(step => ({ ...step, state: 'done' as const }));
    const permissions = {
      plugin: 'onboarding',
      id: 'permissions',
      title: 'permissions',
      order: 6,
      side: 'daemon' as const,
      group: 'This machine',
      stepHost: true as const,
      state: 'pending' as const,
    };
    const files: Record<string, string | null> = { 'harness-claude-code.yaml': null };
    const run = setup({
      machines: [{ ...base, steps: [...steps, permissions], harnesses: [CL] } as unknown as Machine],
      configFiles: files,
    });
    view = await mount(run.tree);
    await later(500);
    expect(view.container.querySelector('[data-permissions-retry]')).not.toBeNull();
    files['harness-claude-code.yaml'] = 'HANG';
    await press('[data-permissions-retry]');
    await later(500);
    expect(view.container.querySelector('[data-permissions-reading]')).not.toBeNull();
    expect(view.container.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled).toBe(true);
    await later(9_700);
    expect(decideLater()).not.toBeNull(); // held for 10 s: a way out, while the read is still out
    await press('[data-permissions-decide-later]');
    await later(300);
    expect(run.answers.filter(answer => answer.step === 'permissions').map(answer => answer.state)).toEqual(['later']);
  });
});

/**
 * A RANDOM WALK over the real Permissions panel, page and flow (as the Merging walk did). A fake daemon answers every read and write at
 * random: fast, slow (up to 40 s), never, 500, a 403, the passkey step-up, held, a file that does not check, an install fact that is not
 * there yet, a write that lands 8 to 40 s late, a write that never answers, a write whose answer is lost, a file that really changes
 * under a real etag (a write against an old etag is refused, 409). A person's steps are random too: pick, Next, Back, Try again, Decide
 * later, tick or untick a tool on the agents page, wait. Fixed seeds, the page's fake clock. After EVERY step:
 *   a) within 10 s of fake time there is an enabled way on (a choice, Next, Decide later, Go on, Try again) or the page left;
 *   b) the step is recorded `done` only if every covered tool's file really has the last pick in effect (Back after a pick that did not
 *      take records later, so the record follows the machine);
 *   c) no line says "within limits" for a tool whose mode in effect is not auto, nor "acts without asking" for one that is not skip,
 *      once its last read has landed (a file a late write changed after its last read is not judged); nothing is said while it reads;
 *   d) nothing is written that was not the last pick at the press of Next, and only to a tool that is ticked.
 * A seed that fails is a finding: it is fixed and kept as its own test. By hand: WALK_SEEDS=101-120 WALK_STEPS=1000.
 */
describe('Permissions: a random walk keeps four rules', () => {
  const CL = { key: 'claude-code', label: 'Claude Code', install: { found: true as const, version: '2.1.0' } };
  const CX = { key: 'codex', label: 'Codex', install: { found: true as const, version: '1.0.0' } };
  const PATH = { 'claude-code': 'harness-claude-code.yaml', codex: 'harness-codex.yaml' } as const;
  const KEYS = ['claude-code', 'codex'] as const;
  const LABEL = { 'claude-code': 'Claude Code', codex: 'Codex' } as const;

  /** A small seeded generator, so a failing walk can be replayed from its seed. */
  const generator = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  interface WorldFile {
    mode: 'auto' | 'skip';
    pending: boolean;
    /** Changes whenever the file changes: what a read hands out as its etag and a write must hand back. */
    etag: number;
    /** The file was changed by someone else since it was last read (nothing here could have seen it): not judged until read. */
    outside: boolean;
    /** The step in which a page that is there to hear it last read the file since it changed outside (null: not yet). */
    seenStep: number | null;
  }

  const walk = async (seed: number, steps: number, agents = true): Promise<string[]> => {
    const rnd = generator(seed);
    const world: Record<string, WorldFile> = {
      [PATH['claude-code']]: { mode: 'skip', pending: false, etag: 1, outside: false, seenStep: null },
      [PATH.codex]: { mode: 'skip', pending: false, etag: 1, outside: false, seenStep: null },
    };
    const found: string[] = [];
    const say = (text: string): number => found.push(`seed ${seed}: ${text}`);
    /** The pick that was ticked at the last press of Next (d, b). */
    const press = { pick: null as 'auto' | 'skip' | null, visit: -1 };
    /** Counts the visits to pages: it goes up whenever the page on screen changes (a page that is left and comes back is a new visit). */
    let visits = 0;
    let lastKey: string | null | undefined;
    /** The tools ticked on the agents page now (both by default). */
    let ticked = new Set<string>(KEYS);
    const slow = (min = 100, span = 3900): Promise<void> =>
      new Promise(resolve => setTimeout(resolve, min + Math.floor(rnd() * span)));
    const fail = (status: number, code: string, message: string): Error =>
      Object.assign(new Error(message), { status, code });
    const fileAt = (path: string): WorldFile => world[path] as WorldFile;
    let step = 0;
    /** Changed outside and not yet heard by a page that stayed to process it (a read that lands in the very step the page was left is not heard). */
    const unseen = (file: WorldFile): boolean =>
      file.outside &&
      !(
        file.seenStep !== null &&
        (file.seenStep < step ||
          pageKey() === 'onboarding.permissions' ||
          view?.container.querySelector('[data-flow-end]') != null)
      );
    /** Writes that will answer (one that never answers is not counted: it never lands). */
    let inflight = 0;
    /** What the last recorded done was for. */
    let doneFor: 'auto' | 'skip' | null = null;
    let doneTools = new Set<string>();

    /** A write lands (or is refused for an old etag) at the moment it reaches the file. */
    const land = (path: string, mode: 'auto' | 'skip', sentEtag: string, held: boolean): void => {
      const file = fileAt(path);
      if (sentEtag !== `e${file.etag}`) throw fail(409, 'conflict', 'The file changed since it was read.');
      file.etag += 1;
      if (held) file.pending = true;
      else {
        file.mode = mode;
        file.pending = false;
      }
    };

    const chaos = async (route: string, request: unknown): Promise<unknown> => {
      const roll = rnd();
      if (route === 'GET /v1/onboarding') {
        if (roll < 0.04) return new Promise(() => undefined);
        if (roll < 0.1) throw new Error('The daemon answered 500.');
        if (roll < 0.2) await slow();
        if (roll > 0.97) await slow(25_000, 15_000);
        return roll > 0.9
          ? [
              { key: 'claude-code', label: 'Claude Code' },
              { key: 'codex', label: 'Codex' },
            ]
          : [CL, CX];
      }
      if (route === 'GET /v1/config/file') {
        const path = (request as { query: { path: string } }).query.path;
        const file = fileAt(path);
        if (roll < 0.03) return new Promise(() => undefined);
        if (roll < 0.08) throw new Error('The daemon answered 500.');
        if (roll < 0.22) await slow();
        if (roll > 0.97) await slow(25_000, 15_000);
        // The read says what the file is at the moment it answers.
        // (a read whose page has gone is seen by nobody: only a page that is there to hear it counts as having seen the file)
        const body = {
          text: `permissionMode: ${file.mode}\n`,
          etag: `e${file.etag}`,
          absolutePath: `/fy/config/${path}`,
        };
        if (file.pending) return { ...body, state: 'pending' };
        return roll > 0.94 && roll <= 0.97 ? { ...body, state: 'invalid' } : body;
      }
      const body = (request as { body: { path: string; text: string; etag: string } }).body;
      const mode = body.text.includes('permissionMode: auto') ? 'auto' : 'skip';
      // d) only the pick that was ticked when Next was pressed is ever written, and only to a tool that is ticked.
      const on = (view?.container.querySelector<HTMLInputElement>('[data-permissions-defaults] input:checked')?.value ??
        null) as string | null;
      if (on !== null && on !== mode) say(`wrote ${mode} to ${body.path} while ${on} is ticked on the page`);
      if (press.pick === null || mode !== press.pick)
        say(`wrote ${mode} to ${body.path} but the pick at Next was ${press.pick}`);
      // e) no write is SENT once the visit to the page that pressed Next is over (Decide later, Back, Go on)
      if (press.visit !== visits) say(`wrote to ${body.path} after the visit that pressed Next was over`);
      const tool = KEYS.find(key => PATH[key] === body.path);
      if (tool === undefined || !ticked.has(tool)) say(`wrote to ${body.path} but that tool is not ticked`);
      if (roll < 0.07) throw fail(500, 'internal', 'The daemon answered 500.');
      if (roll < 0.12) throw fail(403, 'forbidden', 'The daemon answered 403.');
      if (roll < 0.17) throw fail(403, STEP_UP_REFUSAL_CODE, 'The daemon answered 403.');
      if (roll >= 0.37 && roll < 0.41) return new Promise(() => undefined); // never answers, never lands
      inflight += 1;
      try {
        if (roll < 0.27) await slow();
        else if (roll < 0.37) await slow(8_000, 32_000); // lands 8 to 40 s late
        if (roll >= 0.41 && roll < 0.51) {
          land(body.path, mode, body.etag, true);
          return { outcome: 'pending' };
        }
        land(body.path, mode, body.etag, false);
        // a lost answer: the write landed and the call broke off with no answer from the machine
        if (roll > 0.95) throw new Error('The connection was lost.');
        return { outcome: 'applied' };
      } finally {
        inflight -= 1;
      }
    };

    const base = fakeDaemon(A, 'Studio');
    const steps0 = base.steps.map(step => ({ ...step, state: 'done' as const }));
    const make = (id: string, order: number) => ({
      plugin: 'onboarding',
      id,
      title: id,
      order,
      side: 'daemon' as const,
      group: 'This machine',
      stepHost: true as const,
      state: 'pending' as const,
    });
    const run = setup({
      machines: [
        {
          ...base,
          steps: [...steps0, ...(agents ? [make('agents', 2)] : []), make('permissions', 6)],
          harnesses: [CL, CX],
        } as unknown as Machine,
      ],
      configFiles: {},
      chaos,
    });
    view = await mount(run.tree);
    new MutationObserver(() => {
      const key = pageKey();
      if (key !== lastKey) {
        lastKey = key;
        visits += 1;
      }
    }).observe(view.container, {
      attributes: true,
      childList: true,
      subtree: true,
      attributeFilter: ['data-flow-page'],
    });
    await later(500);

    const q = <T extends Element>(selector: string): T | null => view?.container.querySelector<T>(selector) ?? null;
    const states = (): string[] =>
      run.answers.filter(answer => answer.step === 'permissions').map(answer => answer.state);
    const checkedPick = (): 'auto' | 'skip' | null =>
      (q<HTMLInputElement>('[data-permissions-defaults] input:checked')?.value as 'auto' | 'skip' | undefined) ?? null;
    const enabled = (el: HTMLButtonElement | HTMLInputElement | null): boolean => el !== null && !el.disabled;
    const wayOn = (): boolean =>
      pageKey() !== 'onboarding.permissions' ||
      enabled(q<HTMLButtonElement>('[data-step-next]')) ||
      q('[data-permissions-decide-later]') !== null ||
      q('[data-permissions-pass-over]') !== null ||
      q('[data-flow-decide-later]') !== null ||
      q('[data-flow-skip]') !== null ||
      q('[data-permissions-retry]') !== null ||
      [...(view?.container.querySelectorAll<HTMLInputElement>('[data-permissions-defaults] input') ?? [])].some(
        input => !input.disabled,
      );
    const actions = [
      'pick-auto',
      'pick-skip',
      'next',
      'next',
      'next',
      'back',
      'back',
      'retry',
      'later',
      'wait',
      'tick-claude-code',
      'tick-codex',
    ] as const;
    const readTicked = (): void => {
      // Only once the list has been drawn (before that the default pick, both tools, stands).
      if (pageKey() === 'onboarding.agents' && q('[data-choice]') !== null)
        ticked = new Set(KEYS.filter(key => q<HTMLInputElement>(`[data-choice="${key}"] input`)?.checked === true));
    };
    readTicked();
    let recorded = 0;
    /** Next was pressed on the Permissions page and the page has not been left since (Back puts it down). */
    let nextPressed = false;
    let wasOn = true;

    for (let n = 0; n < steps; n += 1) {
      step = n;
      readTicked();
      const action = actions[Math.floor(rnd() * actions.length)] as (typeof actions)[number];
      // A file really changes under the machine's feet (only where no page of ours speaks about it: the agents page).
      if (pageKey() === 'onboarding.agents' && rnd() < 0.08) {
        const file = fileAt(PATH[KEYS[Math.floor(rnd() * 2)] as (typeof KEYS)[number]]);
        file.mode = file.mode === 'auto' ? 'skip' : 'auto';
        file.etag += 1;
        file.outside = true;
        file.seenStep = null;
      }
      if (action === 'pick-auto' || action === 'pick-skip') {
        const input = q<HTMLInputElement>(`[data-permissions-defaults] input[value="${action.slice(5)}"]`);
        if (enabled(input)) await press_(input as HTMLInputElement);
      } else if (action === 'next') {
        const button = q<HTMLButtonElement>('[data-step-next]');
        if (enabled(button)) {
          if (pageKey() === 'onboarding.permissions') {
            press.pick = checkedPick();
            press.visit = visits;
            nextPressed = true;
          }
          await press_(button as HTMLButtonElement);
        }
      } else if (action === 'back') {
        const button = q<HTMLButtonElement>('[data-step-back]');
        if (enabled(button)) {
          if (pageKey() === 'onboarding.permissions') nextPressed = false;
          await press_(button as HTMLButtonElement);
        }
      } else if (action === 'retry') {
        const button = q<HTMLButtonElement>('[data-permissions-retry]');
        if (button !== null) await press_(button);
      } else if (action === 'later') {
        const button =
          q<HTMLButtonElement>('[data-permissions-decide-later]') ??
          q<HTMLButtonElement>('[data-permissions-pass-over]') ??
          q<HTMLButtonElement>('[data-flow-decide-later]') ??
          q<HTMLButtonElement>('[data-flow-skip]');
        if (button !== null) await press_(button);
      } else if (action === 'tick-claude-code' || action === 'tick-codex') {
        const input = q<HTMLInputElement>(`[data-choice="${action.slice(5)}"] input`);
        if (pageKey() === 'onboarding.agents' && enabled(input)) await press_(input as HTMLInputElement);
      }
      readTicked();
      if (process.env.WALK_TRACE !== undefined && n >= Number(process.env.WALK_TRACE))
        console.log(
          `[${seed}] step ${n} ${action} page=${pageKey()} ticked=${[...ticked]} pick=${press.pick} files=${KEYS.map(k => fileAt(PATH[k]).mode + (fileAt(PATH[k]).pending ? '*' : '')).join(',')} states=${states().join(',')}`,
        );
      const waited = action === 'wait' || rnd() < 0.25 ? 10_000 : rnd() < 0.15 ? 45_000 : 30 + Math.floor(rnd() * 600);
      await later(waited);

      // A page that has processed its reads (the choice or the failure is drawn, not the wait) has heard of a change made outside.
      if (q('[data-permissions-defaults]') !== null || q('[data-permissions-retry]') !== null)
        for (const key of KEYS)
          if (fileAt(PATH[key]).outside && fileAt(PATH[key]).seenStep === null) fileAt(PATH[key]).seenStep = n;
      // a) a way on within 10 s of fake time
      // (the hold starts a moment after the press: the page mounts, reads, and the cover keeps its minimum; one more second is allowed)
      if (waited >= 10_000 && !wayOn()) await later(1_500);
      if (waited >= 10_000 && !wayOn() && process.env.WALK_DUMP !== undefined)
        require('node:fs').writeFileSync(process.env.WALK_DUMP, q('[data-flow-page]')?.outerHTML ?? '');
      if (waited >= 10_000 && !wayOn())
        say(
          `step ${n} (${action}): no way on after ${waited} ms on ${pageKey()}: ${(q('[data-flow-page]')?.innerHTML ?? '').slice(400, 1500)} | next disabled=${q<HTMLButtonElement>('[data-step-next]')?.disabled}`,
        );
      // b) done only with every covered tool's file in effect with the last pick; Back after a pick that did not take records later
      const now = states();
      const left = wasOn && pageKey() !== 'onboarding.permissions';
      wasOn = pageKey() === 'onboarding.permissions';
      const leftByNext = left && nextPressed;
      if (left) nextPressed = false;
      if ((now.length > recorded || left) && now.at(-1) === 'done') {
        // (a second done is not written again, so a page left forward on a success says the record now stands for this pick)
        if (now.length > recorded || leftByNext) {
          doneFor = press.pick;
          doneTools = new Set(ticked);
        }
        for (const key of KEYS.filter(each => ticked.has(each))) {
          const file = fileAt(PATH[key]);
          // (a file changed outside after its last read is not judged: nothing here could have seen it)
          if (!unseen(file) && (file.pending || file.mode !== press.pick))
            say(
              `step ${n}: recorded done but ${PATH[key]} is ${file.mode}${file.pending ? ' (waiting)' : ''}, last pick ${press.pick}`,
            );
        }
      }
      // b2) a record of done stays true while nobody is changing the files: a write that landed after it (late) must not undo it
      if (now.at(-1) === 'done' && inflight === 0 && pageKey() !== 'onboarding.permissions')
        for (const key of KEYS.filter(each => doneTools.has(each))) {
          const file = fileAt(PATH[key]);
          if (!unseen(file) && (file.pending || file.mode !== doneFor))
            say(
              `step ${n}: the record says done for ${doneFor} but ${PATH[key]} is ${file.mode}${file.pending ? ' (waiting)' : ''}`,
            );
        }
      // e) two tools that have a mode are ticked, so the question is never passed over as "no tools"
      if (ticked.size > 0 && now.includes('skipped'))
        say(`step ${n}: recorded skipped with ${ticked.size} tool(s) ticked`);
      recorded = now.length;
      // c) no old or wrong line, in either direction; nothing said while it reads
      if (q('[data-permissions-checking]') !== null && q('[data-permissions-tool]') !== null)
        say(`step ${n}: tool lines drawn while checking`);
      const wrong = (text: string, file: WorldFile): boolean =>
        !unseen(file) &&
        inflight === 0 &&
        ((text.includes('within limits') && (file.mode !== 'auto' || file.pending)) ||
          (text.includes('acts without asking') && (file.mode !== 'skip' || file.pending)));
      for (const line of view?.container.querySelectorAll('[data-permissions-tool]') ?? []) {
        const key = line.getAttribute('data-permissions-tool') as keyof typeof PATH;
        const file = fileAt(PATH[key]);
        if (wrong(line.textContent ?? '', file))
          say(
            `step ${n}: line for ${key} says "${line.textContent}" but its file is ${file.mode}${file.pending ? ' (waiting)' : ''}`,
          );
      }
      const rowText = q('[data-defaults-row="onboarding.permissions"] .fy-end__note')?.textContent ?? '';
      for (const key of KEYS) {
        const file = fileAt(PATH[key]);
        for (const claim of [`${LABEL[key]} stays within limits`, `${LABEL[key]} acts without asking`])
          if (rowText.includes(claim) && wrong(claim, file))
            say(
              `step ${n}: the closing row says "${claim}" but its file is ${file.mode}${file.pending ? ' (waiting)' : ''}`,
            );
      }
      if (found.length > 0) break;
    }
    return found;
  };
  const press_ = (el: HTMLElement): Promise<void> => interact(() => el.click());

  const range = (text: string): number[] => {
    const [from, to] = text.split('-').map(Number) as [number, number | undefined];
    return Array.from({ length: (to ?? from) - from + 1 }, (_, index) => from + index);
  };
  const SEEDS = process.env.WALK_SEEDS === undefined ? [1, 2, 3] : range(process.env.WALK_SEEDS);
  const STEPS = process.env.WALK_STEPS === undefined ? 150 : Number(process.env.WALK_STEPS);
  for (const seed of SEEDS) {
    it(`seed ${seed}: ${STEPS} random steps keep the four rules`, async () => {
      expect(await walk(seed, STEPS)).toEqual([]);
    });
  }
  for (const seed of process.env.WALK_SEEDS === undefined ? [4, 5] : []) {
    it(`seed ${seed}: starting at Permissions (no pick made before), ${STEPS} random steps keep the four rules`, async () => {
      expect(await walk(seed, STEPS, false)).toEqual([]);
    });
  }
});

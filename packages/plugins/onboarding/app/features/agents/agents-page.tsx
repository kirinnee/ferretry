/**
 * "WHICH AI TOOLS SHOULD YOUR FERRETS USE?" (the first page of setup): one ChoiceList (choose-many) of every harness the daemon's
 * registry lists, in ONE list with no group words, in the one tool order (logins/contract/tool-order.ts): installed or not changes only
 * what a row says, never its place. Ferretry Free and Ferretry Strict are two rows, each ticked on its own.
 * Each row carries ONE value line that is a fact: its version, or how it gets here. A tool whose install fact has not arrived says
 * "Checking…" and the page asks the registry once more shortly after (never a loop). A ticked tool that is not installed and that
 * Ferretry can install is installed when Next is pressed; a tool Ferretry has no install step for says how to get it and is left
 * alone. "Other models" opens the providers the CATALOG lists; each ticked provider then asks "Which coding agent runs it?". Choosing
 * writes nothing: a tick is memory of this run (the flow hides the pages of every harness that was not picked). The page draws no
 * title, progress or footer: the flow owns them, and the one primary is the footer's Next.
 */
import type { StepHost } from '@ferretry/kernel/contract';
import { ChoiceList, type ChoiceListGroup, type ChoiceListOption } from '@ferretry/app';
import type { ToolInstallProgress } from '@ferretry/plugin-runtimes/contract';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  type Harness,
  type HostTool,
  type Pick,
  type Provider,
  installTargets,
  isBuiltin,
  isEmptyPick,
  isInstalled,
  isRecommended,
  isUnchecked,
  listedHarnesses,
  memoryOfPick,
  pickFromMemory,
  resolvedPick,
  withTicked,
  rowFacts,
  statusLine,
  withHarness,
  withProvider,
  withTickedKeys,
} from './agents-model.ts';
import { signsInHere } from '../sign-in/sign-in-model.ts';
import { WaitLine } from '../setup-flow/wait-line.tsx';
import {
  type Answer,
  blind,
  cards,
  type Event,
  foreign,
  InstallFailure,
  initial,
  nextAction,
  noteOf,
  ownNote,
  running,
  step as advance,
  type Watch,
} from '@ferretry/plugin-runtimes/import-kit';
import { SaidOnPage } from '../setup-flow/held-save.ts';
import { InstallingView } from '../setup-flow/installing-view.tsx';
import { type InstallRow } from '@ferretry/app/ui';
import { installingWords } from '../setup-flow/installing-model.ts';

/** The error an install that left tools behind throws (the import kit's): re-offered so a test of this page raises the same one without reaching into Runtimes. */
export { InstallFailure };

/** An install on the same step this long (or progress unreadable this long) frees Next; the daemon alone says when it ended. */
const SLOW_MS = 180_000;
/** How often the page asks what a running install is doing. */
const PROGRESS_MS = 700;

/** How long after the first answer the page asks the registry again for the tools it does not yet know about; then every three times that, for as long as it is open. */
const RECHECK_MS = 1500;
/** How long Next looks for a ticked tool it knows nothing about, and how often it asks meanwhile. */
const LOOK_MS = 20_000;
const LOOK_STEP_MS = 400;
/** After its fact says "not installed", how long Next waits for the scan to bring the tool's plan before it goes on (a tool installed by hand has none). */
const PLAN_MS = 5_000;

/** What a read came to: still reading, failed, or the answer. */
type Read<T> =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly value: T };
type ProviderRead = Read<readonly Provider[]>;

/** A tool Next installs, with the command the person's machine plan showed for it. */
export interface InstallTarget {
  readonly harness: Harness;
  readonly command: string;
  /** Ferretry's own pinned download: its plan text describes the download and is not a command a person can run. */
  readonly pinned: boolean;
}

/** The keys a comma-joined memory holds. */
const keysOf = (value: unknown): ReadonlySet<string> =>
  new Set(typeof value === 'string' ? value.split(',').filter(key => key !== '') : []);

const harnessLabel = (installed: readonly Harness[], key: string): string =>
  installed.find(harness => harness.key === key)?.label ?? key;

/** One ticked provider's "Which coding agent runs it?". */
function HarnessChoice({
  installed,
  provider,
  harness,
  onChoose,
}: {
  readonly installed: readonly Harness[];
  readonly provider: Provider;
  readonly harness: string | undefined;
  readonly onChoose: (key: string) => void;
}): ReactNode {
  const group = useId();
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0 px-4 pb-2" data-agent-harness={provider.id}>
      <legend className="mb-1 p-0 text-cell font-semibold text-fg">Which coding agent runs it?</legend>
      {provider.harnesses.map(key => (
        <label key={key} className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-cell text-fg">
          <input
            type="radio"
            name={group}
            value={key}
            className="h-4 w-4 accent-[var(--accent)]"
            checked={harness === key}
            onChange={() => onChoose(key)}
          />
          {harnessLabel(installed, key)}
        </label>
      ))}
    </fieldset>
  );
}

/** The ONE list of tools, in tool order: no group words, an installed tool and one that is not standing side by side. */
function toolGroups(
  installed: readonly Harness[],
  hosts: Readonly<Record<string, HostTool>>,
  installing: ReadonlySet<string>,
): readonly ChoiceListGroup[] {
  const option = (harness: Harness): ChoiceListOption => {
    const facts = rowFacts(harness, hosts[harness.key], installing.has(harness.key));
    return {
      id: harness.key,
      title: harness.label,
      value: facts.value,
      disabled: facts.disabled,
      // ONE pill per row: the recommended tool wears "Recommended" (its state is the value line); every other row wears its state.
      ...(isRecommended(harness)
        ? { badge: 'Recommended' }
        : facts.status === undefined
          ? {}
          : { status: facts.status, ...(facts.statusLabel === undefined ? {} : { statusLabel: facts.statusLabel }) }),
    };
  };
  const options = listedHarnesses(installed).map(option);
  return options.length === 0 ? [] : [{ id: 'tools', label: 'AI tools', options }];
}

/** The page over the pick and the catalog read it is handed (the real page hands the run's). */
function AgentsChoices({
  installed,
  hosts,
  installing,
  pick,
  onPick,
  read,
  onRetry,
}: {
  readonly installed: readonly Harness[];
  readonly hosts: Readonly<Record<string, HostTool>>;
  readonly installing: ReadonlySet<string>;
  readonly pick: Pick;
  readonly onPick: (next: Pick) => void;
  readonly read: ProviderRead;
  readonly onRetry: () => void;
}): ReactNode {
  const [othersOpen, setOthersOpen] = useState(() => Object.keys(pick.others).length > 0);
  const groups = useMemo(() => toolGroups(installed, hosts, installing), [installed, hosts, installing]);
  const busy = installing.size > 0;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-onboarding-step-body="agents">
      <ChoiceList
        mode="many"
        label="Which AI tools should your ferrets use?"
        groups={groups}
        value={pick.ticked}
        onChange={ids => onPick(withTickedKeys(pick, ids))}
        disabled={busy}
        {...(othersOpen
          ? {}
          : {
              more: {
                title: 'Other models',
                line: 'Kimi, GLM, DeepSeek, Ollama and more, run by a tool above.',
                onOpen: () => setOthersOpen(true),
              },
            })}
      />
      {othersOpen ? (
        <div className="flex min-w-0 flex-col gap-2" data-agent-providers="">
          <p className="m-0 text-cell font-semibold text-fg">Other models</p>
          {read.kind === 'reading' ? (
            <WaitLine mark="data-agent-providers-reading">Looking at the providers this machine offers…</WaitLine>
          ) : read.kind === 'failed' ? (
            <p className="m-0 text-cell text-warn" role="alert" data-agent-providers-failed="">
              Could not read the provider list.{' '}
              <button type="button" className="fy-inline-action" onClick={onRetry}>
                Try again
              </button>
            </p>
          ) : (
            <ChoiceList
              mode="many"
              label="Which other models"
              groups={[
                {
                  id: 'providers',
                  label: 'Other models',
                  options: read.value.map(provider => ({
                    id: provider.id,
                    title: provider.label,
                    value: `Runs in ${provider.harnesses.map(key => harnessLabel(installed, key)).join(' or ')}.`,
                    ...(pick.others[provider.id] === undefined
                      ? {}
                      : {
                          detail: (
                            <HarnessChoice
                              installed={installed}
                              provider={provider}
                              harness={pick.others[provider.id]}
                              onChoose={key => onPick(withHarness(pick, provider, key))}
                            />
                          ),
                        }),
                  })),
                },
              ]}
              value={Object.keys(pick.others)}
              onChange={ids => {
                let next = pick;
                for (const provider of read.value) {
                  const on = ids.includes(provider.id);
                  if (on !== (next.others[provider.id] !== undefined)) next = withProvider(next, provider, on);
                }
                onPick(next);
              }}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

const NO_PROVIDERS: readonly Provider[] = [];
const NO_HARNESSES: readonly Harness[] = [];
const NO_HOSTS: Readonly<Record<string, HostTool>> = {};

/** The page over the registry's harnesses: reads them, then the catalog beside them, and keeps the pick in the run's memory. */
export function AgentsPage({
  step,
  readHarnesses,
  readProviders,
  install,
  readProgress,
  hosts = NO_HOSTS,
  onRecheck,
  recheckMs = RECHECK_MS,
  lookMs = LOOK_MS,
  planMs = PLAN_MS,
  progressMs = PROGRESS_MS,
  slowMs = SLOW_MS,
}: {
  readonly step: StepHost | undefined;
  /** The harnesses the daemon's registry lists, each with its install fact (absent while it is still being checked). */
  readonly readHarnesses: () => Promise<readonly Harness[]>;
  readonly readProviders: (installed: readonly Harness[]) => Promise<readonly Provider[]>;
  /** Installs the tools Next was pressed with (only ticked, not installed, runnable ones); a rejection keeps the page with its sentence. */
  readonly install?: (targets: readonly InstallTarget[]) => Promise<void>;
  /** What the install now running is doing, per tool (the daemon's own steps). Absent: the rows say only "Installing…". */
  readonly readProgress?: () => Promise<ToolInstallProgress>;
  /** What the machine scan says about each tool (its plan and sign-in); empty while the scan has not answered. */
  readonly hosts?: Readonly<Record<string, HostTool>>;
  /** Reads the machine's scan again (its plans): asked together with each look at the registry, so a plan that arrives late can be ticked without a reload. */
  readonly onRecheck?: () => void;
  readonly recheckMs?: number;
  /** How long Next looks for a ticked tool it does not know about before it says so. */
  readonly lookMs?: number;
  /** How long Next waits for the plan of a ticked tool that is known to be missing, before it goes on without installing it. */
  readonly planMs?: number;
  readonly progressMs?: number;
  /** How long an install may stay on the same step, or its progress stay unreadable, before Next is free (the install itself is never given up on). */
  readonly slowMs?: number;
}): ReactNode {
  const [harnessRead, setHarnessRead] = useState<Read<readonly Harness[]>>({ kind: 'reading' });
  const installed = harnessRead.kind === 'ready' ? harnessRead.value : NO_HARNESSES;
  const [chosen, setChosen] = useState<Pick | undefined>(undefined);
  const pick = resolvedPick(chosen ?? pickFromMemory(step?.segment ?? {}, installed), installed);
  const [read, setRead] = useState<ProviderRead>({ kind: 'reading' });
  const [watch, setWatch] = useState<Watch>(() => initial(Date.now(), keysOf(step?.segment.watchSeen)));
  const watchNow = useRef(watch);
  const host = useRef(step);
  host.current = step;
  const providers = read.kind === 'ready' ? read.value : NO_PROVIDERS;
  const listHarnesses = useRef(readHarnesses);
  listHarnesses.current = readHarnesses;
  const look = useRef(readProviders);
  look.current = readProviders;
  const doInstall = useRef(install);
  doInstall.current = install;
  const reading = useRef(readProgress);
  reading.current = readProgress;
  const pickNow = useRef(pick);
  pickNow.current = pick;
  // The save reads what is installed through this, never as a dependency: a list read again after a failed Next would register the save
  // anew, and the frame clears its error on every registration.
  const installedNow = useRef(installed);
  installedNow.current = installed;
  const recheckNow = useRef(onRecheck);
  recheckNow.current = onRecheck;
  /** What Next is looking at while it waits (never a wait without words). */
  const [lookWords, setLookWords] = useState<string | undefined>(undefined);
  /** The tools Next said it could not check: the second press goes on, and the sign-in page shows their cards. */
  const warned = useRef(false);
  const [retryWords, setRetryWords] = useState<string | undefined>(undefined);
  /** A Retry started here is out: Next is held until it ends, however it ends (Next's own install keeps the frame's "Saving…"). */
  const [retrying, setRetrying] = useState(false);
  /** The installing page has been drawn on this visit: all ready then goes on by itself, once. */
  const shown = useRef(false);
  const [wentOn, setWentOn] = useState(false);
  /** The tools this page asked to install (the rows of a tool that waits for somebody else's install). */
  const [asked, setAsked] = useState<readonly string[]>([]);
  /** What the person asked for (Next, or Try again) that the daemon refused because somebody else's install runs: it is started again, once, when that one has ended. */
  const [waiting, setWaiting] = useState<readonly InstallTarget[]>([]);
  /** The install this page started ended well (the daemon answered, nothing failed): with nothing left to install the page goes on by itself even when the daemon's progress lists nothing. */
  const [ranOk, setRanOk] = useState(false);
  /** The daemon said the install ended well and the registry's list is not yet read again: the installing page stays (its rows are done) until it is. */
  const [afterRead, setAfterRead] = useState(false);
  /** Failed tools the person left out ("Choose another"): their old failure stays in the watch, but it is no longer the page's to show until they are installed again. */
  const [left, setLeft] = useState<readonly string[]>([]);
  /** Every event goes through the one model (`install-watch.ts`); the page only feeds it and draws what it says. */
  const fire = useCallback((event: Event): void => {
    const out = advance(watchNow.current, event);
    watchNow.current = out.state;
    setWatch(out.state);
    if (out.tick.length > 0) {
      pickNow.current = out.tick.reduce((now, key) => withTicked(now, key, true), pickNow.current);
      setChosen(pickNow.current);
    }
    if (out.letGo)
      listHarnesses.current().then(
        list => setHarnessRead({ kind: 'ready', value: list }),
        () => undefined,
      );
  }, []);
  /** One numbered read of what the daemon says runs; a read that was sent before an own request started or ended is dropped by the model. */
  const readNow = useCallback(async (): Promise<void> => {
    const asking = reading.current;
    if (asking === undefined) return;
    fire({ type: 'time', now: Date.now() });
    fire({ type: 'sent' });
    const id = watchNow.current.sent;
    try {
      fire({ type: 'read', id, now: Date.now(), progress: await asking() });
    } catch {
      fire({ type: 'lost', id, now: Date.now() });
    }
  }, [fire]);
  const busyNow = running(watch).size > 0 || foreign(watch);
  // The page asks as long as it is open: quickly while something runs, slowly otherwise (a reload and a second device are found either way).
  useEffect(() => {
    if (harnessRead.kind !== 'ready' || reading.current === undefined) return;
    void readNow();
    const timer = setInterval(() => void readNow(), busyNow ? progressMs : progressMs * 5);
    return () => clearInterval(timer);
  }, [harnessRead.kind, busyNow, progressMs, readNow]);
  // The closing page reads what is remembered: what still installs, what was left out because another install ran, what was ticked once.
  useEffect(() => {
    host.current?.remember?.({
      stillInstalling: [...watch.found].join(','),
      notInstalled: [...watch.deferred].join(','),
      watchSeen: [...watch.seen].join(','),
    });
  }, [watch.found, watch.deferred, watch.seen]);
  // Next waits while an install that is not this page's own runs, and is the page's own again when it ends (or has been slow, or unseen, for a while).
  // Next is not lit while anything installs (own or somebody else's, until it has been slow), nor while a failed tool has no answer yet.
  const nextWaits = nextAction(watch, slowMs) === 'wait';
  const failedItems = cards(watch).filter(
    item =>
      item.stage === 'failed' &&
      !left.includes(item.harness) &&
      (pick.ticked.includes(item.harness) || watch.found.has(item.harness)) &&
      !installed.some(tool => tool.key === item.harness && isInstalled(tool)),
  );
  const holdNext = nextWaits || retrying || failedItems.length > 0;
  useEffect(() => {
    if (!holdNext) return;
    host.current?.act?.({ label: 'Next', disabled: true, onClick: () => undefined });
    return () => host.current?.act?.(null);
  }, [holdNext]);
  /** The one re-read is spent once it has been asked (Try again gives it back). */
  const load = useCallback((): void => {
    setHarnessRead({ kind: 'reading' });
    setRead({ kind: 'reading' });
    listHarnesses.current().then(
      list => {
        setHarnessRead({ kind: 'ready', value: list });
        // The page can draw now: what the registry lists is known. The catalog is read beside it, and only Other models waits for it.
        host.current?.ready();
        look.current(list).then(
          providerList => setRead({ kind: 'ready', value: providerList }),
          () => setRead({ kind: 'failed' }),
        );
      },
      () => {
        setHarnessRead({ kind: 'failed' });
        host.current?.ready();
      },
    );
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  // A tool the page does not yet know about (no install fact, or the daemon's look failed) is "Checking…", and the page keeps asking, every few
  // seconds, for as long as it is open and any row is so: the daemon looks again by itself when asked. The scan is read again with it.
  const unchecked = harnessRead.kind === 'ready' && installed.some(isUnchecked);
  useEffect(() => {
    if (!unchecked) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    const ask = (): void => {
      timer = setTimeout(
        () => {
          asked += 1;
          recheckNow.current?.();
          listHarnesses.current().then(
            list => alive && setHarnessRead({ kind: 'ready', value: list }),
            () => alive && setHarnessRead(previous => ({ ...previous })),
          );
          ask();
        },
        asked === 0 ? recheckMs : recheckMs * 3,
      );
    };
    ask();
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [unchecked, recheckMs]);
  // The run's memory follows the pick (the flow hides the pages of every harness left out); nothing is written. Until the
  // registry's harnesses are known there is nothing to follow.
  useEffect(() => {
    if (harnessRead.kind === 'ready') host.current?.remember(memoryOfPick(pick, providers, harnessRead.value));
  }, [pick, providers, harnessRead]);
  const empty = harnessRead.kind === 'ready' && isEmptyPick(pick, providers, installed);
  const nothingListed = harnessRead.kind === 'ready' && installed.length === 0;
  const anyInstalled = installed.some(harness => !isBuiltin(harness) && isInstalled(harness));
  const emptyWords = nothingListed
    ? 'No AI tool is installed on this machine, so there is nothing to set up here yet. Press Skip for now.'
    : unchecked
      ? 'Still checking what is installed on this computer…'
      : anyInstalled
        ? 'Pick at least one AI tool to set up, or press Skip for now.'
        : 'No AI tool is on this computer yet. Tick one below and we install it.';
  const targets = installTargets(pick, installed, hosts);
  const targetKey = targets.map(target => `${target.harness.key}:${target.command}`).join('|');
  /** Ticked tools the page knows nothing about yet: Next must look at them before it goes on, never pass them over in silence. */
  const lookKey = installed
    .filter(harness => pick.ticked.includes(harness.key) && isUnchecked(harness))
    .map(harness => harness.key)
    .join('|');
  /** Ticked tools that are KNOWN to be missing but whose plan the scan has not brought yet: Next must wait for the plan, never go on without installing. */
  const planKey = installed
    .filter(
      harness =>
        pick.ticked.includes(harness.key) &&
        harness.install?.found === false &&
        !isUnchecked(harness) &&
        hosts[harness.key] === undefined,
    )
    .map(harness => harness.key)
    .join('|');
  const wanted = useRef(targets);
  wanted.current = targets;
  const hostsNow = useRef(hosts);
  hostsNow.current = hosts;
  /** ONE way to install, for Next and for Retry: the same request, the same answers (the busy refusal = another install runs, found by the next read). */
  const runInstall = useCallback(
    async (run: readonly InstallTarget[]): Promise<{ readonly kind: Answer['kind']; readonly error?: unknown }> => {
      const keys = run.map(target => target.harness.key);
      setLeft(previous => previous.filter(key => !keys.includes(key)));
      fire({ type: 'started', keys, now: Date.now() });
      let answer: Answer = { kind: 'done' };
      let error: unknown;
      try {
        await doInstall.current?.(run);
      } catch (thrown) {
        error = thrown;
        answer =
          thrown instanceof InstallFailure
            ? { kind: 'failed', words: thrown.byHarness }
            : (thrown as { code?: string }).code === 'fleet_setup_busy'
              ? { kind: 'busy' }
              : { kind: 'error' };
      }
      if (answer.kind === 'done') setAfterRead(true);
      fire({ type: 'answered', answer, now: Date.now() });
      await readNow();
      const listed = listHarnesses.current().then(
        list => setHarnessRead({ kind: 'ready', value: list }),
        () => undefined,
      );
      void listed.finally(() => setAfterRead(false));
      return { kind: answer.kind, ...(error === undefined ? {} : { error }) };
    },
    [fire, readNow],
  );
  const holding = useRef(false);
  // WHAT Next does is read from the latest render at the moment it is pressed; WHETHER Next is held is the only thing registered with the frame. The
  // frame's registration therefore changes only when the hold itself does, so a press can never land between two registrations and be lost.
  const holdKind = empty ? 'empty' : targetKey === '' && lookKey === '' && planKey === '' ? null : 'work';
  const saveNow = useRef<(() => Promise<void>) | null>(null);
  saveNow.current = (() => {
    const save = empty
      ? async () => {
          throw new Error(emptyWords);
        }
      : targetKey === '' && lookKey === '' && planKey === ''
        ? null
        : async () => {
            setRetryWords(undefined);
            const action = nextAction(watchNow.current, slowMs);
            if (action === 'go-on') {
              // Another install runs and has been slow (or unseen) for a while: Next goes on and installs nothing; what was ticked and is
              // neither here nor running is named on the closing page.
              const here = new Set(installedNow.current.filter(isInstalled).map(tool => tool.key));
              fire({ type: 'went-on', ticked: pickNow.current.ticked, here });
              // The frame turns the page the moment this returns, so what the closing page needs is remembered NOW, not by the effect.
              const gone = watchNow.current;
              host.current?.remember?.({
                stillInstalling: [...gone.found].join(','),
                notInstalled: [...gone.deferred].join(','),
                watchSeen: [...gone.seen].join(','),
              });
              return;
            }
            if (action === 'wait')
              throw new Error('An install is running on this machine. Wait for it to finish, then press Next.');
            // A ticked tool nobody has said anything about: Next looks first (with words), then installs what has a plan. A tool still unknown
            // after the look is named, and the second press goes on: the sign-in page shows its install card.
            const unknown = (): readonly Harness[] =>
              installedNow.current.filter(
                harness => pickNow.current.ticked.includes(harness.key) && isUnchecked(harness),
              );
            const started = Date.now();
            try {
              while (unknown().length > 0 && Date.now() - started < lookMs) {
                setLookWords(
                  `Looking at whether ${unknown()
                    .map(harness => harness.label)
                    .join(' and ')} is on this computer…`,
                );
                recheckNow.current?.();
                await listHarnesses.current().then(
                  list => setHarnessRead({ kind: 'ready', value: list }),
                  () => undefined,
                );
                await new Promise<void>(resolve => setTimeout(resolve, LOOK_STEP_MS));
              }
            } finally {
              setLookWords(undefined);
            }
            const left = unknown();
            if (left.length > 0 && !warned.current) {
              warned.current = true;
              // The frame draws nothing for a SaidOnPage, so the page says it itself, above the list, until the next press.
              const sentence = `Could not check whether ${left.map(harness => harness.label).join(' and ')} is on this computer. Press Next to go on: you can install it on the sign-in page.`;
              setRetryWords(sentence);
              throw new SaidOnPage(sentence);
            }
            // A ticked tool that is missing but has no plan yet (the registry says so a moment before the scan brings the plan): Next waits for it,
            // with words, and installs as soon as it is there. No plan after planMs (a tool that is installed by hand): go on, the sign-in page has its card.
            const planless = (): readonly Harness[] =>
              installedNow.current.filter(
                harness =>
                  pickNow.current.ticked.includes(harness.key) &&
                  harness.install?.found === false &&
                  !isUnchecked(harness) &&
                  hostsNow.current[harness.key] === undefined,
              );
            const planStarted = Date.now();
            try {
              while (planless().length > 0 && Date.now() - planStarted < planMs) {
                setLookWords(
                  `Looking at how to install ${planless()
                    .map(harness => harness.label)
                    .join(' and ')}…`,
                );
                recheckNow.current?.();
                await listHarnesses.current().then(
                  list => setHarnessRead({ kind: 'ready', value: list }),
                  () => undefined,
                );
                await new Promise<void>(resolve => setTimeout(resolve, LOOK_STEP_MS));
              }
            } finally {
              setLookWords(undefined);
            }
            if (wanted.current.length === 0) return;
            // THE INSTALLING PAGE takes over: the install runs on its own page, and Next is not lit until it ends, so this save does not wait
            // for it. The page stays (a SaidOnPage says nothing above Next); every ending is shown on the installing page, and all ready
            // goes on by itself.
            const run = wanted.current;
            shown.current = true;
            setWentOn(false);
            setRanOk(false);
            setAsked(run.map(target => target.harness.key));
            void runInstall(run).then(done => {
              // A failed tool says why in its own row, once: nothing is said above the page for it. Somebody else's install ran (busy):
              // the press was the person's word, so the page starts these again by itself when that one has ended.
              if (done.kind === 'error' && !cards(watchNow.current).some(item => item.stage === 'failed'))
                setRetryWords(done.error instanceof Error ? done.error.message : 'The install could not be started.');
              else if (done.kind === 'busy') setWaiting(run);
              else if (done.kind === 'done') setRanOk(true);
            });
            throw new SaidOnPage('Installing');
          };
    return save;
  })();
  useEffect(() => {
    if (harnessRead.kind !== 'ready') return;
    if (holdKind === null && !holding.current) return;
    holding.current = holdKind !== null;
    host.current?.commit(
      holdKind === null
        ? null
        : async () => {
            await saveNow.current?.();
          },
    );
  }, [harnessRead.kind, holdKind]);
  /** Retry one tool that failed: the same path as Next, for that tool only. */
  const retry = (key: string): void => {
    const target = wanted.current.find(candidate => candidate.harness.key === key);
    if (target === undefined) return;
    setRetryWords(undefined);
    setRetrying(true);
    void runInstall([target])
      .then(done => {
        // A failed install has its own card and words. Anything else the daemon or the connection said is said here, above the list.
        if (done.kind === 'error')
          setRetryWords(done.error instanceof Error ? done.error.message : 'The install could not be started.');
        else if (done.kind === 'busy') setWaiting([target]);
        else if (done.kind === 'done') setRanOk(true);
      })
      // Every end lets Next go (a found install, if there is one, holds it by the foreign rule).
      .finally(() => setRetrying(false));
  };
  const installing = running(watch);
  const working = installing.size > 0;
  // A failed tool can be left out and the page goes on only while another ticked tool is already on this machine (then there is something
  // to go on with). When none is, the same button says "Choose another": the failed one is unticked and the list comes back.
  const anotherIsHere = installed.some(tool => pick.ticked.includes(tool.key) && isInstalled(tool));
  const someoneElse = foreign(watch) && watch.own.size === 0;
  // The other install has ended: what was refused is started now, once (busy again = it waits again). A tool that is here by then is not asked for again.
  const otherRuns = foreign(watch);
  useEffect(() => {
    if (waiting.length === 0 || otherRuns || working || retrying) return;
    const timer = setTimeout(() => {
      const run = waiting.filter(
        target => !installedNow.current.some(tool => tool.key === target.harness.key && isInstalled(tool)),
      );
      setWaiting([]);
      if (run.length === 0) return;
      void runInstall(run).then(done => {
        if (done.kind === 'busy') setWaiting(run);
        else if (done.kind === 'done') setRanOk(true);
        else if (done.kind === 'error' && !cards(watchNow.current).some(item => item.stage === 'failed'))
          setRetryWords(done.error instanceof Error ? done.error.message : 'The install could not be started.');
      });
    }, progressMs * 2);
    return () => clearTimeout(timer);
  }, [waiting, otherRuns, working, retrying, runInstall, progressMs]);
  /** Leave one failed tool out: with another tool here the page goes on at once when nothing else is open; else the list comes back. */
  const leave = (key: string): void => {
    const next = withTicked(pick, key, false);
    pickNow.current = next;
    setChosen(next);
    setWaiting(previous => previous.filter(target => target.harness.key !== key));
    setLeft(previous => (previous.includes(key) ? previous : [...previous, key]));
    const open = failedItems.some(item => item.harness !== key) || working || foreign(watch);
    if (!anotherIsHere || open) return;
    // The frame turns the page the moment next() is called: the closing pages read what is remembered NOW.
    host.current?.remember(memoryOfPick(next, providers, installed));
    setWentOn(true);
    host.current?.next();
  };
  // THE INSTALLING PAGE: while anything installs (or a tool failed and has no answer), the list is GONE and the installing page stands in its
  // place; when all is ready it goes on by itself. The way back is the frame's arrow: coming back while it installs shows this page again.
  const progressItems = cards(watch).filter(item =>
    item.stage === 'failed'
      ? failedItems.some(failed => failed.harness === item.harness)
      : working ||
        foreign(watch) ||
        pick.ticked.includes(item.harness) ||
        watch.seen.has(item.harness) ||
        asked.includes(item.harness),
  );
  const rows: readonly InstallRow[] = [
    ...progressItems.map(item => ({
      key: item.harness,
      label: harnessLabel(installed, item.harness),
      stage: item.stage,
      sentence: item.sentence,
      bytes: item.bytes,
    })),
    // A tool of this page's own request that the daemon has not listed yet (or cannot list): the request is out, so it installs.
    ...[...watch.own]
      .filter(key => !progressItems.some(item => item.harness === key))
      .map((key): InstallRow => ({ key, label: harnessLabel(installed, key), stage: 'installing' })),
    // A tool this page asked for that waits behind somebody else's install has no step of its own yet: its row says Waiting.
    ...(someoneElse || (waiting.length > 0 && watch.own.size === 0)
      ? asked
          .filter(
            key =>
              !progressItems.some(item => item.harness === key) &&
              !installed.some(tool => tool.key === key && isInstalled(tool)),
          )
          .map((key): InstallRow => ({ key, label: harnessLabel(installed, key), stage: 'waiting' }))
      : []),
    // Between the daemon's answer and the next read of the registry's list nothing lists these tools: they are done, and the page says so.
    // A failed tool the person left out is not done: it stays off this page.
    ...(afterRead
      ? asked
          .filter(
            key => !progressItems.some(item => item.harness === key) && !watch.own.has(key) && !left.includes(key),
          )
          .map((key): InstallRow => ({ key, label: harnessLabel(installed, key), stage: 'done' }))
      : []),
  ];
  const installingMode =
    harnessRead.kind === 'ready' &&
    (working ||
      foreign(watch) ||
      waiting.length > 0 ||
      failedItems.length > 0 ||
      ((shown.current || afterRead) && !wentOn && rows.length > 0));
  const showInstalling = installingMode;
  if (showInstalling) shown.current = true;
  const words = installingWords(rows, { plural: 'coding agents', byName: true });
  useEffect(() => {
    if (!showInstalling) return;
    host.current?.say?.({ title: words.title, line: words.line, pose: words.pose });
    return () => host.current?.say?.(null);
  }, [showInstalling, words.title, words.line, words.pose]);
  // All ready, and the registry knows it: on to the next page by itself, once.
  const allReady =
    shown.current &&
    !working &&
    !foreign(watch) &&
    waiting.length === 0 &&
    failedItems.length === 0 &&
    rows.every(row => row.stage === 'done') &&
    // The daemon answered that the install this page started is over and nothing failed: that is the word, even while the registry's list is
    // not yet read again. Otherwise the registry itself must say that nothing ticked is left to install.
    (ranOk || (rows.length > 0 && targetKey === '' && lookKey === '' && planKey === ''));
  useEffect(() => {
    if (!allReady || wentOn) return;
    setWentOn(true);
    host.current?.next();
  }, [allReady, wentOn]);
  if (harnessRead.kind !== 'ready')
    return harnessRead.kind === 'reading' ? (
      <WaitLine mark="data-agent-harnesses-reading">Looking at what is installed on this machine…</WaitLine>
    ) : (
      <p className="m-0 text-cell text-warn" role="alert" data-agent-harnesses-failed="">
        Could not read what is installed on this machine.{' '}
        <button type="button" className="fy-inline-action" onClick={load}>
          Try again
        </button>
      </p>
    );
  const saidAbove = (
    <>
      {retryWords === undefined ? null : (
        <p className="m-0 mb-3 text-cell text-warn" role="alert" data-install-retry-error="">
          {retryWords}
        </p>
      )}
      {lookWords === undefined ? null : <WaitLine mark="data-agent-looking">{lookWords}</WaitLine>}
    </>
  );
  const lines = (
    <>
      {[...watch.found].flatMap(key => {
        const note = noteOf(watch, key, harnessLabel(installed, key), slowMs);
        return note === undefined
          ? []
          : [
              <p key={key} className="m-0 mt-2 text-cell text-muted" role="status" data-install-note="">
                {note}
              </p>,
            ];
      })}
      {ownNote(watch, slowMs) === undefined ? null : (
        <p className="m-0 mt-2 text-cell text-muted" role="status" data-install-own-note="">
          {ownNote(watch, slowMs)}
        </p>
      )}
      {blind(watch, slowMs) ? (
        <p className="m-0 mt-2 text-cell text-warn" role="alert" data-install-blind="">
          Could not see how the install is going.{' '}
          <button type="button" className="fy-inline-action" data-install-blind-retry="" onClick={() => void readNow()}>
            Try again
          </button>
        </p>
      ) : null}
    </>
  );
  if (showInstalling)
    return (
      <>
        {saidAbove}
        <InstallingView
          rows={rows}
          runs={progressItems
            .filter(item => item.how !== '')
            .map(item => ({ label: harnessLabel(installed, item.harness), how: item.how }))}
          waitsForOther={someoneElse && rows.some(row => row.stage === 'waiting')}
          onRetry={retry}
          onLeave={leave}
          {...(anotherIsHere ? {} : { leaveWords: () => 'Choose another' })}
        />
        {lines}
      </>
    );
  return (
    <>
      {saidAbove}
      <AgentsChoices
        installed={installed}
        hosts={hosts}
        installing={installing}
        pick={pick}
        onPick={setChosen}
        read={read}
        onRetry={load}
      />
      {/* The summary sits in the page, just above the footer: the shell has no slot beside the action row for it. */}
      <p className="m-0 mt-3 text-cell text-muted" role="status" data-agent-status="">
        {statusLine(pick, providers, installed, hosts, signsInHere)}
      </p>
      {empty ? (
        <p className="m-0 mt-1 text-cell text-muted" role="status" data-agent-none="">
          {emptyWords}
        </p>
      ) : null}
    </>
  );
}

/**
 * "WHICH AI TOOLS SHOULD YOUR FERRETS USE?" (the first page of setup): one ChoiceList (choose-many) of every harness the daemon's
 * registry lists, in two groups: "On this computer" (installed, and ticked) and "More tools" (not installed, or still being checked).
 * Each row carries ONE value line that is a fact: its version, or how it gets here. A tool whose install fact has not arrived says
 * "Checking…" and the page asks the registry once more shortly after (never a loop). A ticked tool that is not installed and that
 * Ferretry can install is installed when Next is pressed; a tool Ferretry has no install step for says how to get it and is left
 * alone. "Other models" opens the providers the CATALOG lists; each ticked provider then asks "Which harness runs it?". Choosing
 * writes nothing: a tick is memory of this run (the flow hides the pages of every harness that was not picked). The page draws no
 * title, progress or footer: the flow owns them, and the one primary is the footer's Next.
 */
import type { StepHost } from '@ferretry/kernel/contract';
import { ChoiceList, type ChoiceListGroup, type ChoiceListOption } from '@ferretry/app';
import type { ToolInstallProgress } from '@ferretry/plugin-runtimes/contract';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  BUILTIN_ROW,
  BUILTIN_TITLE,
  type Harness,
  type HostTool,
  type Pick,
  type Provider,
  installTargets,
  isBuiltin,
  isChecking,
  isEmptyPick,
  isInstalled,
  isOffered,
  isRecommended,
  listedHarnesses,
  memoryOfPick,
  pickFromMemory,
  resolvedPick,
  withTicked,
  rowFacts,
  statusLine,
  tickedRows,
  withHarness,
  withProvider,
  withTickedRows,
} from './agents-model.ts';
import { WaitLine } from '../setup-flow/wait-line.tsx';
import { InstallFailure } from './install-failure.ts';
import { InstallProgressList, shownItems } from './install-progress.tsx';
import { SaidOnPage } from '../setup-flow/held-save.ts';

/** An install on the same step this long (or progress unreadable this long) frees Next; the daemon alone says when it ended. */
const SLOW_MS = 180_000;
/** How often the page asks what a running install is doing. */
const PROGRESS_MS = 700;

/** How long after the first answer the page asks the registry once more for the tools it was still checking. */
const RECHECK_MS = 1500;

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

const harnessLabel = (installed: readonly Harness[], key: string): string =>
  installed.find(harness => harness.key === key)?.label ?? key;

/** One ticked provider's "Which harness runs it?". */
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
      <legend className="mb-1 p-0 text-cell font-semibold text-fg">Which harness runs it?</legend>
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

/** The two groups of tools. Only a group with a row is drawn, so a machine with nothing found shows one plain list. */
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
  const listed = listedHarnesses(installed);
  const tools = listed.filter(harness => !isBuiltin(harness));
  // ONE row covers both built-in keys; its words are the first key's (both say the same thing).
  const builtin = listed.find(isOffered);
  return [
    { id: 'here', label: 'On this computer', options: tools.filter(isInstalled).map(option) },
    { id: 'more', label: 'More tools', options: tools.filter(harness => !isInstalled(harness)).map(option) },
    {
      id: 'builtin',
      label: 'Built in',
      options: builtin === undefined ? [] : [{ ...option(builtin), id: BUILTIN_ROW, title: BUILTIN_TITLE }],
    },
  ].filter(group => group.options.length > 0);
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
        value={tickedRows(pick, installed)}
        onChange={ids => onPick(withTickedRows(pick, ids, installed))}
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
  recheckMs = RECHECK_MS,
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
  readonly recheckMs?: number;
  readonly progressMs?: number;
  /** How long an install may stay on the same step, or its progress stay unreadable, before Next is free (the install itself is never given up on). */
  readonly slowMs?: number;
}): ReactNode {
  const [harnessRead, setHarnessRead] = useState<Read<readonly Harness[]>>({ kind: 'reading' });
  const installed = harnessRead.kind === 'ready' ? harnessRead.value : NO_HARNESSES;
  const [chosen, setChosen] = useState<Pick | undefined>(undefined);
  const pick = resolvedPick(chosen ?? pickFromMemory(step?.segment ?? {}, installed), installed);
  const [read, setRead] = useState<ProviderRead>({ kind: 'reading' });
  const [installing, setInstalling] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<ToolInstallProgress | null>(null);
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
  /** An install this page did not start (a reload, a second device) that the daemon says is still running: Next waits for it. */
  const [adopted, setAdopted] = useState(false);
  /** The install has stayed on one step for `slowMs`, or its progress could not be read for that long: Next is free, with words that are true. */
  const [slow, setSlow] = useState(false);
  const [blind, setBlind] = useState(false);
  const lastOk = useRef(Date.now());
  const lastMoved = useRef({ seen: '', at: Date.now() });
  const tickAgain = useRef<() => void>(() => undefined);
  const working = installing.size > 0;
  // While an install runs, ask the daemon what it is doing (its own steps, never a timer of ours); the last answer stays so a failure is still readable.
  useEffect(() => {
    if (!working || reading.current === undefined) return;
    let stopped = false;
    const tick = (): void => {
      reading.current?.().then(
        next => {
          if (stopped) return;
          const now = Date.now();
          lastOk.current = now;
          setBlind(false);
          const seen = JSON.stringify(next);
          if (seen !== lastMoved.current.seen) lastMoved.current = { seen, at: now };
          setSlow(next.running && now - lastMoved.current.at >= slowMs);
          setProgress(next);
          // The install this page found has ended (or the daemon restarted and knows of none): let go, and read what is installed now.
          if (adopting.current && !next.running) {
            adopting.current = false;
            setAdopted(false);
            setInstalling(new Set());
            listHarnesses.current().then(
              list => setHarnessRead({ kind: 'ready', value: list }),
              () => undefined,
            );
          }
        },
        () => {
          if (!stopped) setBlind(Date.now() - lastOk.current >= slowMs);
        },
      );
    };
    lastOk.current = Date.now();
    tick();
    tickAgain.current = tick;
    const timer = setInterval(tick, progressMs);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [working, progressMs, slowMs]);
  const adopting = useRef(false);
  const pickNow = useRef(pick);
  pickNow.current = pick;
  /** The tools whose running install this page found (their card stays, failed or not, even though nobody ticked them here). */
  const foundKeys = useRef(new Set<string>());
  /** What the install said for each tool that failed (with how to do it yourself): the card shows it in place of the progress sentence. */
  const [failedWords, setFailedWords] = useState<Readonly<Record<string, string>>>({});
  // Is an install already running? (A page that was reloaded, a second device, or a refused second install must find it, never start
  // another.) Asked once the registry is read, and asked AGAIN while the answer does not come, not once for ever.
  const probed = useRef(false);
  const probe = useCallback(async (): Promise<'down' | 'idle' | 'running'> => {
    if (reading.current === undefined) return 'idle';
    let found: ToolInstallProgress;
    try {
      found = await reading.current();
    } catch {
      return 'down';
    }
    const running = found.running
      ? found.items.filter(item => ['waiting', 'installing', 'checking'].includes(item.stage))
      : [];
    if (running.length === 0) return 'idle';
    adopting.current = true;
    for (const item of running) foundKeys.current.add(item.harness);
    // What the person asked for (here before a reload, or on another device) stays asked for: the tools being installed are ticked.
    setChosen(running.reduce((now, item) => withTicked(now, item.harness, true), pickNow.current));
    setAdopted(true);
    setProgress(found);
    setInstalling(new Set(running.map(item => item.harness)));
    return 'running';
  }, []);
  useEffect(() => {
    if (harnessRead.kind !== 'ready' || probed.current) return;
    let stopped = false;
    const ask = (): void => {
      void probe().then(answered => {
        if (answered !== 'down') probed.current = true;
      });
    };
    ask();
    const timer = setInterval(() => (probed.current || stopped ? undefined : ask()), progressMs * 4);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [harnessRead.kind, probe, progressMs]);
  // What was still installing (found running, not done) is remembered, so the closing page can say where to sign in once it lands.
  useEffect(() => {
    host.current?.remember?.({ stillInstalling: adopted ? [...foundKeys.current].join(',') : undefined });
  }, [adopted]);
  // Next waits while an install this page found is running, and is the page's own again when it ends.
  useEffect(() => {
    if (!adopted || slow || blind) return;
    host.current?.act?.({ label: 'Next', disabled: true, onClick: () => undefined });
    return () => host.current?.act?.(null);
  }, [adopted, slow, blind]);
  /** The one re-read is spent once it has been asked (Try again gives it back). */
  const rechecked = useRef(false);
  const load = useCallback((): void => {
    rechecked.current = false;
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
  // A tool whose install fact is still absent is "Checking…": ask the registry ONCE more shortly after, never in a loop. A second
  // answer that is still absent stays "Checking…" and holds nothing back; a failed re-read changes nothing.
  const checking = harnessRead.kind === 'ready' && installed.some(isChecking);
  useEffect(() => {
    if (!checking || rechecked.current) return;
    const timer = setTimeout(() => {
      rechecked.current = true;
      listHarnesses.current().then(
        list => setHarnessRead({ kind: 'ready', value: list }),
        // A failed re-read changes no fact, but the spent re-read still changes the words: draw once more.
        () => setHarnessRead(previous => ({ ...previous })),
      );
    }, recheckMs);
    return () => clearTimeout(timer);
  }, [checking, recheckMs]);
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
    : checking && !rechecked.current
      ? 'Still checking what is installed on this computer…'
      : anyInstalled
        ? 'Pick at least one AI tool to set up, or press Skip for now.'
        : 'No AI tool is on this computer yet. Tick one below and we install it.';
  // A tool whose install is already running (found, or refused as a second one) is never installed again from here.
  const targets = installTargets(pick, installed, hosts).filter(
    target => !(adopted && foundKeys.current.has(target.harness.key)),
  );
  const targetKey = targets.map(target => `${target.harness.key}:${target.command}`).join('|');
  const wanted = useRef(targets);
  wanted.current = targets;
  const holding = useRef(false);
  useEffect(() => {
    if (harnessRead.kind !== 'ready') return;
    const save = empty
      ? async () => {
          throw new Error(emptyWords);
        }
      : targetKey === ''
        ? null
        : async () => {
            const run = wanted.current;
            let found = false;
            setInstalling(new Set(run.map(target => target.harness.key)));
            try {
              await doInstall.current?.(run);
            } catch (error) {
              // Each failed tool says why in its own card, once: the frame adds no second line above Next.
              // Another install is running on this machine (a second device, a reload): it is shown like one started here.
              if ((error as { status?: number }).status === 409 && (await probe()) === 'running') {
                found = true;
                throw new SaidOnPage(String(error));
              }
              if (error instanceof InstallFailure) {
                setFailedWords(words => ({ ...words, ...error.byHarness }));
                throw new SaidOnPage(error.message);
              }
              throw error;
            } finally {
              // An install found running keeps its card and its lock on Next until the daemon says it ended.
              if (!found) setInstalling(new Set());
              // One last look, so how it ended (a failure's sentence) is on the page and not only in the thrown error.
              void reading.current?.().then(setProgress, () => undefined);
            }
          };
    if (save === null && !holding.current) return;
    holding.current = save !== null;
    host.current?.commit(save);
  }, [harnessRead.kind, empty, emptyWords, targetKey, probe]);
  /** Retry one tool that failed: the same install, for that tool only, then the registry is read again so the row follows. */
  const retry = (key: string): void => {
    const target = wanted.current.find(candidate => candidate.harness.key === key);
    if (target === undefined || doInstall.current === undefined) return;
    setInstalling(new Set([key]));
    const finish = (): void => {
      setInstalling(new Set());
      void reading.current?.().then(setProgress, () => undefined);
      listHarnesses.current().then(
        list => setHarnessRead({ kind: 'ready', value: list }),
        () => undefined,
      );
    };
    doInstall.current([target]).then(finish, finish);
  };
  // A failed tool can be left out only while another ticked tool is already on this machine (then there is something to go on with).
  const anotherIsHere = installed.some(tool => pick.ticked.includes(tool.key) && isInstalled(tool));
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
  return (
    <>
      {/* Above the list, so a phone sees what is happening without scrolling to it. */}
      <InstallProgressList
        items={shownItems(progress, working)
          .map(item =>
            item.stage === 'failed' && failedWords[item.harness] !== undefined
              ? { ...item, sentence: failedWords[item.harness] }
              : item,
          )
          .filter(
            item =>
              (item.stage !== 'failed' || pick.ticked.includes(item.harness) || foundKeys.current.has(item.harness)) &&
              !installed.some(tool => tool.key === item.harness && isInstalled(tool)),
          )}
        labelOf={key => harnessLabel(installed, key)}
        busy={working}
        notes={
          adopted && slow
            ? Object.fromEntries(
                [...foundKeys.current].map(key => [
                  key,
                  `Still installing. You can go on; ${harnessLabel(installed, key)} is added when it is ready.`,
                ]),
              )
            : {}
        }
        onRetry={retry}
        {...(anotherIsHere ? { onGoOn: (key: string) => setChosen(withTicked(pick, key, false)) } : {})}
      />
      {adopted && blind ? (
        <p className="m-0 mb-3 text-cell text-warn" role="alert" data-install-blind="">
          Could not see how the install is going.{' '}
          <button
            type="button"
            className="fy-inline-action"
            data-install-blind-retry=""
            onClick={() => tickAgain.current()}
          >
            Try again
          </button>
        </p>
      ) : null}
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
        {statusLine(pick, providers, installed, hosts)}
      </p>
      {empty ? (
        <p className="m-0 mt-1 text-cell text-muted" role="status" data-agent-none="">
          {emptyWords}
        </p>
      ) : null}
    </>
  );
}

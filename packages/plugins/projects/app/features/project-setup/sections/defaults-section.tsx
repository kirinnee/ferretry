/**
 * THE DEFAULTS BODY (wizard step 5, and a setup section later): the runtime a ferret started from this project begins with,
 * the machine's permission choice (read only: it is the machine's, asked once), and where this project's worktrees go, with
 * the offer to adopt the hand-made ones in place.
 *
 * The runtime is controlled (`value` / `onChange`); the page around it saves on Next, so this body writes nothing but an
 * adoption, which is its own act with its own row states. Every read says what it is doing in words (`StepWait`) and a
 * failed one says why beside its own line without blocking the others.
 */
import { Button, SelectBox, Spinner, useHeldLoading } from '@ferretry/app/ui';
import { daemonSettingsHref, useReadTickets, useReread, whenEvent } from '@ferretry/app';
import { Check, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type RuntimeCatalog,
  RuntimesChanged,
  RuntimesDefaultChanged,
  type WordsLogin,
} from '@ferretry/plugin-runtimes/contract';
import type { ProjectInfo } from '../../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../../lib/client.ts';
import { adoptWorktree } from '../../worktrees/worktrees-api.ts';
import {
  MACHINE_DEFAULT,
  type PermissionMode,
  permissionWords,
  runtimeChoices,
  strayWords,
  worktreeRootOf,
} from '../defaults-model.ts';
import {
  readManagedRoot,
  readPermission,
  readRuntimes,
  readSavedRuntime,
  readStrays,
  type Stray,
} from '../read-defaults.ts';
import { StepWait, type StepWaitProps } from '../step-wait.tsx';

export interface DefaultsSectionProps {
  readonly client: ProjectsClient;
  readonly project: Pick<ProjectInfo, 'id' | 'name' | 'path' | 'repos' | 'git'>;
  /** The daemon this project is on: where "Change for this machine" goes. Without it there is no link. */
  readonly daemon?: string;
  /** The runtime picked (`''` is the machine's default). */
  readonly value: string;
  readonly onChange: (runtime: string) => void;
  /** The name the picked choice shows, once the choices are read (`''` before): a page after this one says the same name. */
  readonly onChosenName?: (name: string) => void;
  /** The runtime the project already names, once read: the page saves only what differs from it. */
  readonly onLoaded: (saved: string) => void;
  /** How many worktrees were adopted in all, after each one. */
  readonly onAdopted?: (count: number) => void;
  /** An adoption is running: the page keeps Next from leaving under it. */
  readonly onBusy?: (busy: boolean) => void;
  readonly wait?: Pick<StepWaitProps, 'now' | 'tickMs' | 'gate'>;
}

type Runtimes =
  | { readonly phase: 'reading' }
  | { readonly phase: 'failed'; readonly message: string }
  | {
      readonly phase: 'ready';
      readonly catalog: RuntimeCatalog;
      readonly machineDefault: string | undefined;
      readonly logins: readonly WordsLogin[] | undefined;
    };

type Strays =
  | { readonly phase: 'reading' }
  | { readonly phase: 'failed'; readonly message: string }
  | { readonly phase: 'ready'; readonly strays: readonly Stray[] };

type RowState = { readonly phase: 'idle' | 'busy' | 'done' } | { readonly phase: 'failed'; readonly message: string };

const Problem = ({ children, mark }: { readonly children: string; readonly mark: string }) => (
  <p className="m-0 flex items-start gap-xs text-meta text-warn" role="status" {...{ [mark]: '' }}>
    <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
    {children}
  </p>
);

export function DefaultsSection({
  client,
  project,
  daemon,
  value,
  onChange,
  onChosenName,
  onLoaded,
  onAdopted,
  onBusy,
  wait,
}: DefaultsSectionProps) {
  const [runtimes, setRuntimes] = useState<Runtimes>({ phase: 'reading' });
  const [savedProblem, setSavedProblem] = useState<string | null>(null);
  const [mode, setMode] = useState<Readonly<Record<string, PermissionMode | undefined>>>({});
  const [root, setRoot] = useState<{ readonly path: string | undefined } | { readonly problem: string } | null>(null);
  const [strays, setStrays] = useState<Strays>({ phase: 'reading' });
  const [rows, setRows] = useState<Readonly<Record<string, RowState>>>({});
  const [adopting, setAdopting] = useState(false);
  const adopted = useRef(0);
  // A newer read, or leaving the page, makes an older read's answer stale.
  const ticket = useRef(0);
  /** The runtimes LIST: the first read and every event read share one rule (a read counts when it LANDS WELL, with a higher number than the last drawn). */
  const lists = useReadTickets();

  // The page's callbacks are read when an answer arrives, so a new function from the page never starts a new read.
  const latest = useRef({ onChange, onLoaded, onChosenName });
  latest.current = { onChange, onLoaded, onChosenName };

  const readAll = useCallback(() => {
    const mine = ++ticket.current;
    const live = (): boolean => ticket.current === mine;
    const mineList = lists.start({ restart: true });
    // Asked once per answer: drawing it makes it the last one drawn.
    const liveList = (): boolean => live() && lists.land(mineList);
    setRuntimes({ phase: 'reading' });
    setStrays({ phase: 'reading' });
    readRuntimes(client).then(
      read => liveList() && setRuntimes({ phase: 'ready', ...read }),
      (cause: unknown) => liveList() && setRuntimes({ phase: 'failed', message: reasonOf(cause) }),
    );
    readSavedRuntime(client, project.id).then(
      saved => {
        if (!live()) return;
        setSavedProblem(null);
        latest.current.onLoaded(saved);
        latest.current.onChange(saved);
      },
      (cause: unknown) => live() && setSavedProblem(reasonOf(cause)),
    );
    readManagedRoot(client).then(
      path => live() && setRoot({ path }),
      (cause: unknown) => live() && setRoot({ problem: reasonOf(cause) }),
    );
    readStrays(client, project as ProjectInfo).then(
      found => live() && setStrays({ phase: 'ready', strays: found }),
      (cause: unknown) => live() && setStrays({ phase: 'failed', message: reasonOf(cause) }),
    );
  }, [client, project, lists]);
  useEffect(() => {
    readAll();
    return () => {
      ticket.current += 1;
    };
  }, [readAll]);

  // A runtime that appeared (a login added, a tool that came later) or a new machine default is offered at once: only the LIST is read
  // again, in the background; what was chosen, and what is typed, stay. A read that fails changes nothing (the first read, still on its
  // way, is not thrown away for it). An answer is drawn whatever the list shows now ('reading' or 'failed' too: it IS the list).
  useReread(
    client,
    [whenEvent(RuntimesChanged, changed => changed.runtimes.length > 0), whenEvent(RuntimesDefaultChanged)],
    async call => {
      const mine = lists.start();
      const read = await readRuntimes(client, call.signal);
      // Not the answer of a computer the page has left, and not an older list over a newer one.
      if (!call.signal.aborted && lists.land(mine)) setRuntimes({ phase: 'ready', ...read });
    },
  );

  // The harness whose permission line is drawn: the one the effective runtime drives.
  const harness =
    runtimes.phase === 'ready'
      ? runtimes.catalog.runtimes.find(
          runtime => runtime.name === (value === MACHINE_DEFAULT ? runtimes.machineDefault : value),
        )?.harness
      : undefined;
  useEffect(() => {
    if (harness === undefined || harness in mode) return;
    let stale = false;
    readPermission(client, harness).then(
      read => !stale && setMode(known => ({ ...known, [harness]: read })),
      () => !stale && setMode(known => ({ ...known, [harness]: undefined })),
    );
    return () => {
      stale = true;
    };
  }, [client, harness, mode]);

  const adoptable = strays.phase === 'ready' ? strays.strays.filter(stray => stray.why === undefined) : [];
  const adoptAll = async (): Promise<void> => {
    setAdopting(true);
    onBusy?.(true);
    for (const stray of adoptable) {
      if ((rows[stray.path]?.phase ?? 'idle') === 'done') continue;
      setRows(known => ({ ...known, [stray.path]: { phase: 'busy' } }));
      try {
        await adoptWorktree(client, stray.path);
        adopted.current += 1;
        onAdopted?.(adopted.current);
        setRows(known => ({ ...known, [stray.path]: { phase: 'done' } }));
      } catch (cause) {
        setRows(known => ({ ...known, [stray.path]: { phase: 'failed', message: reasonOf(cause) } }));
      }
    }
    setAdopting(false);
    onBusy?.(false);
  };
  const adoptingShown = useHeldLoading(adopting);
  const remaining = adoptable.filter(stray => rows[stray.path]?.phase !== 'done');

  const choices = useMemo(
    () =>
      runtimes.phase === 'ready'
        ? runtimeChoices(runtimes.catalog, runtimes.machineDefault, value, runtimes.logins)
        : [],
    [runtimes, value],
  );
  const chosenName = choices.find(choice => choice.value === value)?.label ?? '';
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page's callback is read when the name changes, never a trigger
  useEffect(() => {
    latest.current.onChosenName?.(chosenName);
  }, [chosenName]);
  const permission = harness === undefined ? undefined : mode[harness];
  const worktreeRoot = root !== null && 'path' in root ? worktreeRootOf(root.path, project) : undefined;

  return (
    <div className="grid min-w-0 gap-md" data-defaults="">
      <div className="grid gap-xs" data-defaults-runtime="">
        <p className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">Runtime</p>
        {runtimes.phase === 'reading' ? (
          <StepWait active label="Reading this machine’s runtimes…" {...wait} />
        ) : runtimes.phase === 'failed' ? (
          <div className="grid gap-sm" role="alert">
            <Problem mark="data-defaults-runtime-error">{`Could not read the runtimes: ${runtimes.message}`}</Problem>
            <button type="button" className="kt-btn min-h-control justify-self-start" onClick={readAll}>
              Try again
            </button>
          </div>
        ) : (
          <>
            <SelectBox
              label="Runtime for new ferrets here"
              value={value}
              onChange={onChange}
              options={choices}
              disabled={savedProblem !== null}
            />
            <p className="m-0 text-meta text-muted">A ferret started from this project begins on this runtime.</p>
          </>
        )}
        {savedProblem === null ? null : <Problem mark="data-defaults-saved-error">{savedProblem}</Problem>}
      </div>

      {permission === undefined ? null : (
        <p className="m-0 text-ui text-fg" data-defaults-permission="">
          {permissionWords(permission)}{' '}
          {daemon === undefined ? null : (
            <a className="text-accent underline" href={daemonSettingsHref(daemon, 'runtimes', 'agents')}>
              Change for this machine
            </a>
          )}
        </p>
      )}

      <div className="grid gap-xs" data-defaults-worktrees="">
        <p className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">Worktrees</p>
        {root === null ? null : 'problem' in root ? (
          <Problem mark="data-defaults-root-error">{`Could not read where worktrees go: ${root.problem}`}</Problem>
        ) : worktreeRoot === undefined ? null : (
          <p className="m-0 text-ui text-fg" data-defaults-root="">
            New worktrees go to <span className="mono break-all">{worktreeRoot}</span>
          </p>
        )}
        {strays.phase === 'reading' ? (
          <StepWait active label="Looking for worktrees…" {...wait} />
        ) : strays.phase === 'failed' ? (
          <Problem mark="data-defaults-strays-error">{`Could not look for worktrees: ${strays.message}`}</Problem>
        ) : strays.strays.length > 0 ? (
          <>
            <p className="m-0 text-ui text-fg">{strayWords(strays.strays.length)}</p>
            <ul className="m-0 grid list-none gap-xs p-0">
              {strays.strays.map(stray => {
                const row = rows[stray.path] ?? { phase: 'idle' as const };
                return (
                  <li
                    key={stray.path}
                    className="grid min-w-0 gap-0.5 rounded-control bg-surface-2 px-sm py-xs"
                    data-stray={row.phase}
                  >
                    <span className="flex items-start gap-xs">
                      <span className="mono min-w-0 flex-1 break-all text-ui text-fg">{stray.path}</span>
                      {row.phase === 'busy' ? <Spinner size={14} wait /> : null}
                      {row.phase === 'done' ? (
                        <Check className="shrink-0 text-ok" size={14} aria-label="Adopted" />
                      ) : null}
                    </span>
                    {stray.why === undefined ? null : <span className="text-meta text-muted">{stray.why}</span>}
                    {row.phase === 'failed' ? <span className="text-meta text-err">{row.message}</span> : null}
                  </li>
                );
              })}
            </ul>
            {remaining.length === 0 ? null : (
              <Button
                variant="outline"
                className="min-h-control justify-self-start"
                disabled={adopting}
                onClick={() => void adoptAll()}
                data-defaults-adopt=""
              >
                {adoptingShown ? <Spinner size={14} wait /> : null}
                {adoptingShown ? 'Adopting…' : `Adopt ${remaining.length} worktree${remaining.length === 1 ? '' : 's'}`}
              </Button>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

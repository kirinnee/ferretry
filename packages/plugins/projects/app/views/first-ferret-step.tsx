/**
 * THE SETUP FLOW'S LAST STEP, "Your first ferret" (`projects.first-ferret`, onboarding O7): what it should do, where it works,
 * and (only when more than one AI tool is ready) which tool runs it. ONE primary, the footer's "Start ferret": it makes the
 * project, starts the ferret in `auto` mode on the tool's default model, and the flow opens its conversation. The page draws
 * only its body; the shell owns the title, the step bar and the footer (step-host rule 6).
 *
 * - The prompt box comes FIRST, with the first job prefilled and its chip pressed. The chips are four ready-made jobs; a
 *   chip fills the box, and typing something else leaves none pressed.
 * - "Where it works" is a choose-one list: up to three folders the setup scan found (the top one chosen), then "A new empty
 *   project". With nothing found it is the only row, and it is chosen.
 * - Start is REFUSED in one sentence (no tool ready, a refused folder, a refused start); the page stays and the same press
 *   tries again. The start carries one request id kept in this browser, so a repeat or a reload answers the SAME ferret.
 */
import { loginsFrom, RuntimesChanged, WITH_NAMES } from '@ferretry/plugin-runtimes/contract';
import {
  ChoiceList,
  type ChoiceListOption,
  daemonOfClient,
  daemonHomeHref,
  useReadTickets,
  useReread,
  useScreenHref,
  whenEvent,
} from '@ferretry/app';
import { SelectBox, Spinner, Textarea } from '@ferretry/app/ui';
import { type MessageBoxFile, toInitialAttachments } from '@ferretry/core-ferrets/contract';
import type { StepAct, StepHost } from '@ferretry/kernel/contract';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { Check } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { listFolder } from '../features/folder-explorer/folders-api.ts';
import type { ProjectInfo } from '../../contract/index.ts';
import type { ProjectsClient } from '../lib/client.ts';
import { fetchProjects, insideProjectOf, registerProject } from '../lib/projects-api.ts';
import { projectsStoreFor } from './context.ts';
import { FirstMessageBox } from './first-message-box.tsx';
import {
  DEFAULT_JOB,
  FIRST_JOBS,
  NEW_PROJECT,
  NEW_PROJECT_FOLDER,
  NO_RUNTIME_WORDS,
  type Attempt,
  type ReadyRuntime,
  type SuggestedFolder,
  attemptFor,
  clearAttempt,
  defaultFolder,
  jobOf,
  readAttempt,
  readScan,
  readyRuntimes,
  sealedAttempt,
  startBody,
  startFailedWords,
  suggestedFolders,
  writeAttempt,
} from './first-ferret-model.ts';

const SCAN_ROUTE = 'GET /v1/runtimes/setup/scan';
const RUNTIMES_ROUTE = 'GET /v1/runtimes';
const START_ROUTE = 'POST /v1/ferrets';

/** The first start went through and a new message came after it: nothing goes away. It is no error; the page says it in its own line. */
class WentThrough extends Error {}

const StartedSchema = z.object({ id: z.string().min(1) });
const BY_REQUEST_ROUTE = 'GET /v1/ferrets/by-request/:requestId';
/** A ferret that is up (a start still `starting` may yet fail, a `stopped` one may never have run: neither confirms a start). */
const UpSchema = z.object({
  id: z.string().min(1),
  state: z.string().refine(at => at !== 'starting' && at !== 'stopped'),
});

export interface FirstFerretStepProps {
  readonly step: StepHost | undefined;
  readonly client: ProjectsClient;
  readonly daemon: string | undefined;
  /** Where a started ferret's conversation is; the shell's route table when it has one. */
  readonly chatHref?: (daemon: string, ferret: string) => string;
}

type Read =
  | { readonly kind: 'reading' }
  /** The machine did not say which AI tools are ready: the page says so and offers Try again (never a silent "none ready"). */
  | { readonly kind: 'failed' }
  | {
      readonly kind: 'read';
      readonly folders: readonly SuggestedFolder[];
      readonly runtimes: readonly ReadyRuntime[];
    };

const storage = (): Storage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

const chatPath = (daemon: string, ferret: string): string =>
  `${daemonHomeHref(daemon)}/ferrets/${encodeURIComponent(ferret)}/chat`;

export function FirstFerretStep({ step, client, daemon, chatHref = chatPath }: FirstFerretStepProps): ReactNode {
  const [read, setRead] = useState<Read>({ kind: 'reading' });
  const [folder, setFolder] = useState<string | undefined>(undefined);
  const [prompt, setPrompt] = useState(DEFAULT_JOB.prompt);
  const [wrapper, setWrapper] = useState<string | undefined>(undefined);
  const [working, setWorking] = useState(false);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  // The shared message box carries the words and the files; the footer's Start raises `press` and the box sends.
  const [boxDrawn, setBoxDrawn] = useState(false);
  const [press, setPress] = useState(0);
  const [lostFiles, setLostFiles] = useState(false);
  const heldRef = useRef(0);
  const [wentThrough, setWentThrough] = useState<string | undefined>(undefined);
  /** Counts the presses of "Try again": each reads the machine once more. */
  const [attempt, setAttempt] = useState(0);
  const host = useRef(step);
  host.current = step;
  /** The attempt a press made last: a repeat of the same body is sent with the same request id. */
  const held = useRef<Attempt | undefined>(readAttempt(storage(), daemon));
  const working$ = useRef(false);

  // A start that carried files was cut off by a reload: ask the daemon whether it went through, once. Known = the flow goes on; unknown =
  // its files are gone and Start waits until they are added again (or the person says to go on without them).
  const askedBefore = useRef(false);
  useEffect(() => {
    const before = held.current;
    if (askedBefore.current || before?.withFiles !== true || before.digest === undefined) return;
    askedBefore.current = true;
    setLostFiles(true);
    void client
      .call<unknown>(BY_REQUEST_ROUTE, {
        params: { requestId: before.requestId },
        query: { payload: before.digest },
        quiet: true,
      })
      .then(answer => UpSchema.safeParse(answer))
      .then(found => {
        if (!found.success) return;
        setLostFiles(false);
        // Found: the kept start is over, or the next visit would read it as cut off by a reload again.
        held.current = undefined;
        clearAttempt(storage(), daemon);
        host.current?.remember({
          openLabel: 'Open your ferret',
          openHref: daemon === undefined ? undefined : chatHref(daemon, found.data.id),
          firstFerretId: found.data.id,
        });
        host.current?.next();
      })
      .catch(() => undefined);
  }, [client, daemon, chatHref]);

  /** The tools LIST: the first read and every event read share one rule (a read counts when it LANDS WELL, with a higher number than the last drawn). */
  const lists = useReadTickets();
  /** What an event read drew while the first read was still on its way: the first read then takes this list, never the older one. */
  const heard = useRef<readonly ReadyRuntime[] | undefined>(undefined);
  /** What the page shows RIGHT NOW (set with every draw, so an answer that lands later sees the state of that moment). */
  const shown = useRef<Read['kind']>('reading');
  const show = useCallback((next: Read): void => {
    shown.current = next.kind;
    setRead(next);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is how Try again asks for the read once more.
  useEffect(() => {
    let live = true;
    show({ kind: 'reading' });
    heard.current = undefined;
    const mine = lists.start({ restart: true });
    // A read nobody asked for is quiet: it never raises a passkey prompt. A scan that fails is "nothing found" (a new empty
    // project is still offered); a runtimes read that fails is said, with Try again, because "no tool ready" would be untrue.
    const scanned = client.call<unknown>(SCAN_ROUTE, { quiet: true }).then(readScan, () => undefined);
    const listed = Promise.all([
      // The owner's own names come only to a reader that asks for them.
      client.call<unknown>(RUNTIMES_ROUTE, { quiet: true, query: WITH_NAMES }),
      client.call<unknown>('GET /v1/logins', { quiet: true }).then(loginsFrom, () => undefined),
    ])
      .then(([runtimesAnswer, logins]) => ({ runtimes: readyRuntimes(runtimesAnswer, logins) }))
      .catch(() => undefined);
    Promise.all([scanned, listed]).then(([scan, list]) => {
      if (!live) return;
      // This read's own list is drawn only when it is the newest to land; a newer list an event read already drew stands instead.
      const drawn = list !== undefined && lists.land(mine);
      const runtimes = drawn ? list.runtimes : (heard.current ?? list?.runtimes);
      if (runtimes === undefined) {
        // Failed, and no event read has a list either: say so (Try again).
        show({ kind: 'failed' });
      } else {
        show({ kind: 'read', folders: suggestedFolders(scan), runtimes });
      }
      host.current?.ready();
    });
    return () => {
      live = false;
    };
  }, [client, attempt, lists, show]);

  // A tool that became ready while this page is open (a login added, a sign-in finished) is offered at once. Only the runtimes are read
  // again, in the background; the folders found, the prompt and the tool already chosen stay. A read that fails leaves the list.
  useReread(client, [whenEvent(RuntimesChanged, changed => changed.runtimes.length > 0)], async call => {
    // A read that fails throws here and changes nothing: the first read, still on its way, is not thrown away for it.
    const mine = lists.start();
    const [runtimesAnswer, logins] = await Promise.all([
      client.call<unknown>(RUNTIMES_ROUTE, { ...call, query: WITH_NAMES }),
      client.call<unknown>('GET /v1/logins', call).then(loginsFrom, () => undefined),
    ]);
    const runtimes = readyRuntimes(runtimesAnswer, logins);
    // The answer of a computer the page has left is never drawn; nor an older list over a newer one.
    if (call.signal.aborted || !lists.land(mine)) return;
    // Kept for the first read, when it lands after this: it takes this list, and its own folders.
    heard.current = runtimes;
    // The page that already says it FAILED (a dropped link): the tools are there now, so ask again as Try again does, folders and
    // tools both. Looked at when this read LANDS, not when it started: the first read may have failed while this one was on its way.
    // A read that fails changes nothing, so this cannot loop.
    if (shown.current === 'failed') {
      setAttempt(count => count + 1);
      return;
    }
    setRead(previous => (previous.kind === 'read' ? { ...previous, runtimes } : previous));
  });

  const folders = read.kind === 'read' ? read.folders : [];
  const runtimes = read.kind === 'read' ? read.runtimes : [];
  const chosenFolder = folder ?? defaultFolder(folders);
  const chosenRuntime = runtimes.find(runtime => runtime.wrapper === wrapper) ?? runtimes[0];
  const noneReady = read.kind === 'read' && runtimes.length === 0;
  const words = refused ?? (noneReady ? NO_RUNTIME_WORDS : undefined);

  /**
   * The project the folder choice names: an existing folder is registered, "new" makes one under the home folder. A folder
   * INSIDE a project is refused registration; the ferret then starts in the chosen folder and belongs to that project.
   */
  const projectFor = useCallback(
    async (choice: string): Promise<Pick<ProjectInfo, 'id' | 'name' | 'path'>> => {
      if (choice !== NEW_PROJECT) {
        return registerProject(client, { kind: 'existing-folder', path: choice }).catch((cause: unknown) => {
          const holder = insideProjectOf(cause);
          if (holder === undefined) throw cause;
          return { id: holder.id, name: holder.name, path: choice };
        });
      }
      const home = (await listFolder(client, undefined, false)).path;
      const path = `${home.replace(/\/$/u, '')}/${NEW_PROJECT_FOLDER}`;
      try {
        return await registerProject(client, { kind: 'new-folder', path, initializeGit: true });
      } catch (cause) {
        // A press repeated after a reload finds the folder made already: the project is that folder.
        return registerProject(client, { kind: 'existing-folder', path }).catch(() => {
          throw cause;
        });
      }
    },
    [client],
  );

  /** Starts the ferret with these files. A refusal throws its sentence (the box shows it); the footer without a box shows it on the page. */
  const run = useCallback(
    async (files: readonly MessageBoxFile[]): Promise<void> => {
      if (working$.current) return;
      working$.current = true;
      setWorking(true);
      setRefused(undefined);
      try {
        if (chosenRuntime === undefined) throw new Error(NO_RUNTIME_WORDS);
        const known = await fetchProjects(client).then(
          rows => new Set(rows.map(project => project.id)),
          () => undefined,
        );
        const project = await projectFor(chosenFolder);
        const body = startBody(chosenRuntime.wrapper, project.path, prompt, await toInitialAttachments(files));
        // With files only the request's id and the body's digest are kept over a reload, never the files.
        const before = held.current;
        const fresh = attemptFor(body, before, () => crypto.randomUUID());
        held.current = fresh;
        // The same files again after a reload are the SAME start: the held request id, so the daemon answers the ferret it has.
        const sealed = await sealedAttempt(fresh);
        const attempt =
          before?.withFiles === true &&
          before.payload === '' &&
          before.digest !== undefined &&
          sealed.digest === before.digest
            ? { ...sealed, requestId: before.requestId }
            : sealed;
        // A DIFFERENT start while a restored one is still open: the daemon is asked once more, and a ferret it knows (in any state) is opened.
        if (
          before?.withFiles === true &&
          before.payload === '' &&
          before.digest !== undefined &&
          attempt.requestId !== before.requestId
        ) {
          const known = await client
            .call<unknown>(BY_REQUEST_ROUTE, {
              params: { requestId: before.requestId },
              query: { payload: before.digest },
              quiet: true,
            })
            .then(answer => z.object({ id: z.string().min(1) }).safeParse(answer))
            .catch(() => undefined);
          if (known?.success === true) {
            // Nothing goes away: the box keeps the words and files, the link to the first ferret stands, the next press starts a new one.
            held.current = undefined;
            clearAttempt(storage(), daemon);
            setLostFiles(false);
            setWentThrough(known.data.id);
            throw new WentThrough('This new message is still here; press Start again to send it as another ferret.');
          }
        }
        held.current = attempt;
        writeAttempt(storage(), daemon, attempt);
        const started = StartedSchema.parse(
          await client.call(START_ROUTE, { body, headers: { 'x-fy-request-id': attempt.requestId } }),
        );
        // Answered: a start that carried files must not read as "cut off by a reload" at the next visit.
        if (attempt.withFiles === true) {
          held.current = undefined;
          clearAttempt(storage(), daemon);
        }
        await projectsStoreFor(client)
          .refresh()
          .catch(() => undefined);
        // Where the flow goes on: this ferret's conversation. No account is linked to this project here: it is picked on the
        // project's page.
        host.current?.remember({
          openLabel: 'Open your ferret',
          openHref: daemon === undefined ? undefined : chatHref(daemon, started.id),
          firstFerretId: started.id,
          ...(known !== undefined && !known.has(project.id)
            ? { linkProjectId: project.id, linkProjectName: project.name }
            : { linkProjectId: undefined, linkProjectName: undefined }),
        });
        host.current?.next();
      } catch (cause) {
        if (cause instanceof WentThrough) throw cause;
        throw new Error(startFailedWords(cause));
      } finally {
        working$.current = false;
        setWorking(false);
      }
    },
    [chosenFolder, chosenRuntime, chatHref, client, daemon, projectFor, prompt],
  );
  const start = useCallback(async (): Promise<void> => {
    await run([]).catch((cause: unknown) => {
      if (!(cause instanceof WentThrough)) setRefused(startFailedWords(cause));
    });
  }, [run]);

  // The page's own act is the footer's primary, in place of Next (step-host rule 10).
  const startNow = useRef(start);
  startNow.current = start;
  const boxPress = useRef(boxDrawn);
  boxPress.current = boxDrawn;
  const filesBlocker = lostFiles
    ? 'The page was reloaded and its files are gone. Add the files again, or start without them.'
    : undefined;
  useEffect(() => {
    if (read.kind !== 'read') return undefined;
    const spec: StepAct = {
      label: 'Start ferret',
      // With the shared box on screen the footer's press goes through it (it holds the files); without, it starts as before.
      onClick: () => (boxPress.current ? setPress(count => count + 1) : void startNow.current()),
      disabled: prompt.trim() === '' || chosenRuntime === undefined || filesBlocker !== undefined,
      busy: working,
      busyLabel: 'Starting…',
    };
    host.current?.act?.(spec);
    return () => host.current?.act?.(null);
  }, [read.kind, prompt, chosenRuntime, working, filesBlocker]);

  // The first read is under the flow's cover (the page is not drawn yet); a Try again read says what it waits on.
  if (read.kind === 'reading')
    return (
      <p className="m-0 flex items-center gap-2 text-cell text-muted" role="status" data-first-ferret-reading="">
        <Spinner size={14} />
        Looking at this machine…
      </p>
    );
  if (read.kind === 'failed')
    return (
      <p className="m-0 text-cell text-warn" role="alert" data-first-ferret-failed="">
        Could not check which AI tools are ready.{' '}
        <button type="button" className="fy-inline-action" onClick={() => setAttempt(count => count + 1)}>
          Try again
        </button>
      </p>
    );

  const pressed = jobOf(prompt)?.id;
  const options: ChoiceListOption[] = [
    ...folders.map(suggested => ({ id: suggested.path, title: suggested.path, value: suggested.value })),
    {
      id: NEW_PROJECT,
      title: 'A new empty project',
      value: `Made for you in your home folder, as ${NEW_PROJECT_FOLDER}`,
    },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-4" data-onboarding-step-body="first-ferret">
      <div className="flex min-w-0 flex-col gap-2" data-first-ferret-job="">
        <label className="kt-label" htmlFor="first-ferret-prompt" id="first-ferret-prompt-label">
          What should it do first?
        </label>
        <FirstMessageBox
          busy={working}
          daemon={daemon ?? ''}
          fallback={
            <Textarea
              id="first-ferret-prompt"
              rows={3}
              value={prompt}
              onChange={event => setPrompt(event.currentTarget.value)}
              data-first-ferret-prompt=""
            />
          }
          labelledBy="first-ferret-prompt-label"
          onDrawn={drawn => {
            setBoxDrawn(drawn);
            // The box went away with files in it: they are gone, and Start waits (never a start without the photo that was added).
            if (!drawn && heldRef.current > 0) {
              heldRef.current = 0;
              setLostFiles(true);
            }
          }}
          onFiles={files => {
            heldRef.current = files.length;
            if (files.length > 0) setLostFiles(false);
          }}
          onSend={files =>
            run(files).catch((cause: unknown) => {
              if (!(cause instanceof WentThrough)) setRefused(startFailedWords(cause));
              throw cause;
            })
          }
          onWords={setPrompt}
          placeholder="What should it do first?"
          press={press}
          words={prompt}
          {...(filesBlocker !== undefined
            ? { blocked: filesBlocker }
            : prompt.trim() === ''
              ? { blocked: 'Say what it should do first.' }
              : chosenRuntime === undefined
                ? { blocked: NO_RUNTIME_WORDS }
                : {})}
        />
        {wentThrough === undefined ? null : (
          <p className="m-0 text-cell text-fg-soft" data-first-ferret-went-through="" role="status">
            Your first start went through.{' '}
            <button
              type="button"
              className="fy-inline-action"
              onClick={() => {
                host.current?.remember({
                  openLabel: 'Open your ferret',
                  openHref: daemon === undefined ? undefined : chatHref(daemon, wentThrough),
                  firstFerretId: wentThrough,
                });
                host.current?.next();
              }}
            >
              Go on to that ferret
            </button>
          </p>
        )}
        {lostFiles ? (
          <p className="m-0 text-cell text-warn" data-first-ferret-lost-files="" role="status">
            {filesBlocker}{' '}
            <button type="button" className="fy-inline-action" onClick={() => setLostFiles(false)}>
              Start without them
            </button>
          </p>
        ) : null}
        <ChipRow>
          {FIRST_JOBS.map(job => (
            <button
              key={job.id}
              type="button"
              className="inline-flex min-h-[44px] shrink-0 items-center gap-xs whitespace-nowrap rounded-control border border-border bg-surface px-control-x text-ui text-fg aria-pressed:border-border-strong"
              aria-pressed={pressed === job.id}
              data-first-ferret-chip={job.id}
              onClick={() => setPrompt(job.prompt)}
            >
              {pressed === job.id ? <Check size={14} aria-hidden="true" /> : null}
              {job.label}
            </button>
          ))}
        </ChipRow>
      </div>
      <ChoiceList
        mode="one"
        label="Where it works"
        groups={[{ id: 'where', label: 'Where it works', options }]}
        value={chosenFolder}
        onChange={setFolder}
        disabled={working}
      />
      {runtimes.length > 1 && chosenRuntime !== undefined ? (
        <div className="flex min-w-0 flex-col gap-2" data-first-ferret-runtime="">
          <label className="kt-label" htmlFor="first-ferret-runtime">
            Runs on
          </label>
          <SelectBox
            id="first-ferret-runtime"
            label="Runs on"
            options={runtimes.map(runtime => ({
              value: runtime.wrapper,
              label: runtime.label,
              hint: runtime.hint,
            }))}
            value={chosenRuntime.wrapper}
            onChange={setWrapper}
          />
          <p className="m-0 text-cell text-muted" data-first-ferret-runtime-status="">
            {chosenRuntime.label} is ready to start.
          </p>
        </div>
      ) : null}
      {words === undefined ? null : (
        <p className="m-0 text-cell text-warn" role="alert" data-first-ferret-refused="">
          {words}
        </p>
      )}
    </div>
  );
}

/** The widest a fade at a scrolling edge is, in px. */
const FADE_PX = 24;

/**
 * THE READY-MADE JOBS, ON ONE ROW (B5-18): they never wrap onto a second line. A row wider than the page scrolls sideways, and
 * a soft fade on each edge that still has more says "more this way" (a hard cut would read as the end).
 */
function ChipRow({ children }: { readonly children: ReactNode }): ReactNode {
  const row = useRef<HTMLElement | null>(null);
  const [edges, setEdges] = useState<{ readonly start: boolean; readonly end: boolean }>({ start: false, end: false });
  const measure = useCallback((): void => {
    const element = row.current;
    if (element === null) return;
    const start = element.scrollLeft > 1;
    const end = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
    setEdges(previous => (previous.start === start && previous.end === end ? previous : { start, end }));
  }, []);
  useLayoutEffect(() => {
    measure();
    const element = row.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);
  const left = edges.start ? `transparent 0, #000 ${FADE_PX}px` : '#000 0';
  const right = edges.end ? `#000 calc(100% - ${FADE_PX}px), transparent 100%` : '#000 100%';
  const mask = edges.start || edges.end ? `linear-gradient(to right, ${left}, ${right})` : undefined;
  return (
    <nav
      aria-label="Ready-made first jobs"
      className="m-0 flex min-w-0 flex-nowrap gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-first-ferret-chips=""
      onScroll={measure}
      ref={row}
      style={mask === undefined ? undefined : { maskImage: mask, WebkitMaskImage: mask }}
    >
      {children}
    </nav>
  );
}

/** The panel Projects places in `onboarding.step` for `projects.first-ferret` (the app half hands it only its own step's subject). */
export function createFirstFerretStep(client: PluginClient): AppComponent<PanelProps> {
  return function FirstFerretStepPanel(props: PanelProps) {
    const screenHref = useScreenHref();
    const chatHref = useCallback(
      (daemon: string, ferret: string): string =>
        screenHref(daemon, 'conversation', 'chat', { ferret }) ?? chatPath(daemon, ferret),
      [screenHref],
    );
    return <FirstFerretStep step={props.step} client={client} daemon={daemonOfClient(client)} chatHref={chatHref} />;
  };
}

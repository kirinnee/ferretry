import { provenanceVersion, publicOriginWords } from '../../../contract/wire/provenance-words.ts';
/**
 * "Install from a file…": open a signed registry file, pick one item and a place, read the review the
 * machine wrote, choose what every secret becomes, and confirm with a passkey.
 *
 * The signature is checked here before anything is shown, and this machine's daemon checks it again
 * before it writes. Nothing is installed by this screen on its own: Install needs an explicit choice for
 * every secret and a fresh passkey.
 */

import {
  type RegistryInstallPreview,
  type RegistryInstalled,
  installHarnessFacts,
  isInstallHarness,
  revealHidden,
} from '../../../contract/wire/index.ts';
import { WebCryptoRelayCrypto, type RelayCrypto } from '@ferretry/app';
import { CircleCheck, FileUp } from 'lucide-react';
import { registryItemKindLabel } from '../../../contract/words.ts';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { Button, SelectBox } from '@ferretry/app/ui';
import { Fingerprint } from '../shared/shared-parts.tsx';
import { listSecrets, type SecretList } from '../../lib/secrets.ts';
import { fingerprintStart, shortDigest } from './registry-review-model.ts';
import { MarkedText, ReviewBody, WarningList } from './registry-review-view.tsx';
import { RegistrySheet, FailureLine } from './registry-parts.tsx';
import { applyRegistryInstall, listRegistryInstallTargets, previewRegistryInstall } from './registry-installs-api.ts';
import {
  type BindingPicks,
  bindableSecretNames,
  bindingNote,
  CHOOSE_PLACEHOLDER,
  EXPIRY_NOTE,
  FILE_LIMIT_NOTE,
  FIRST_INSTALL_NOTE,
  fileItemRows,
  fileSizeProblem,
  fileSummary,
  harnessChoices,
  heldHint,
  INSTALL_BUTTON,
  type InstallRefusal,
  installRefusal,
  ageLine,
  DOWNLOAD_NOW_BUTTON,
  installRequest,
  installState,
  waitLine,
  WAIT_NOTE,
  LEAVE_UNBOUND,
  NO_AUTO_UPDATE,
  type OpenedRegistryFile,
  openRegistryFile,
  pickBinding,
  previewDisagreement,
  previewRequest,
  type TargetDraft,
  type TargetOptions,
  targetProblem,
  toTarget,
  unpickBinding,
  withdrawnNote,
} from './registry-install-model.ts';
import type { RegistryClient, RegistryClientFactory } from './registries-api.ts';

/** What a test or a harness can replace. The app uses the daemon-bound client, the browser's crypto and the known projects. */
export interface InstallHost {
  readonly createClient?: RegistryClientFactory;
  readonly crypto?: RelayCrypto;
  /** The projects to offer, instead of the ones this browser knows. */
  readonly projects?: readonly { readonly name: string; readonly path: string }[];
  /**
   * The projects registered on the TARGET machine, read through that machine's own client. Wins over `projects`: a
   * sheet that installs onto another paired machine must offer that machine's folders, never this screen's.
   */
  readonly readProjects?: (
    connection: DaemonConnection,
  ) => Promise<readonly { readonly name: string; readonly path: string }[]>;
  /**
   * The runtime and profile choices, instead of the ones the TARGET machine answers (`GET /v1/registry-installs/targets`,
   * read through that machine's own client). A harness or a test names them; the app leaves it unset.
   */
  readonly runtimes?: TargetOptions['runtimes'];
}

/** An item a member already opened and verified from a publisher: the file chooser is skipped. */
interface InstallSource {
  readonly opened: OpenedRegistryFile;
  readonly itemId: string;
  /** The person's own name for the publisher. */
  readonly publisherLabel: string;
}

export interface InstallFromFileSheetProps {
  readonly source?: InstallSource;
  /** Where to install unless the person picks another place: seeds the first choice, nothing more. */
  readonly preferredTarget?: TargetDraft;
  readonly connection: DaemonConnection;
  readonly onClose: () => void;
  readonly host?: InstallHost;
}

const NO_RUNTIMES: TargetOptions['runtimes'] = [];

type Project = { readonly name: string; readonly path: string };

const NO_PROJECTS: readonly Project[] = [];

/**
 * The projects registered on the machine being installed onto: read through that machine's own client when the host
 * can (`readProjects`), else the list the host names. A machine whose list cannot be read offers none.
 */
export function useTargetProjects(
  host: InstallHost | undefined,
  connection: DaemonConnection,
  wanted = true,
): readonly Project[] {
  const read = host?.readProjects;
  const [fetched, setFetched] = useState<{ readonly daemonId: string; readonly projects: readonly Project[] } | null>(
    null,
  );
  const daemonId = connection.daemonId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the machine's id is the key; the connection object is rebuilt per render
  useEffect(() => {
    if (!wanted || read === undefined) return;
    let live = true;
    read(connection).then(
      projects => {
        if (live) setFetched({ daemonId, projects });
      },
      () => {
        if (live) setFetched({ daemonId, projects: NO_PROJECTS });
      },
    );
    return () => {
      live = false;
    };
  }, [read, daemonId, wanted]);
  if (!wanted) return NO_PROJECTS;
  if (read === undefined) return host?.projects ?? NO_PROJECTS;
  // A list read for another machine is never offered for this one while its own is still coming.
  return fetched !== null && fetched.daemonId === daemonId ? fetched.projects : NO_PROJECTS;
}

/**
 * The runtimes (each with the profile it launches with) of the machine being installed onto, read through THAT machine's
 * own client once a file or item is open (v4's `readFleetRuntimes`, now Registries' own targets route). The host's own list
 * wins when it names one. A machine that cannot answer offers none, so a project install stays possible. An answer read for
 * another machine is never offered for this one.
 */
export function useTargetRuntimes(
  host: InstallHost | undefined,
  connection: DaemonConnection,
  createClient: RegistryClientFactory,
  wanted: boolean,
): TargetOptions['runtimes'] {
  const named = host?.runtimes;
  const [fetched, setFetched] = useState<{
    readonly daemonId: string;
    readonly runtimes: TargetOptions['runtimes'];
  } | null>(null);
  const daemonId = connection.daemonId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the machine's id is the key; the connection object is rebuilt per render
  useEffect(() => {
    if (named !== undefined || !wanted) return;
    let live = true;
    createClient(connection)
      .then(async client => await listRegistryInstallTargets(client))
      .then(
        targets => {
          if (live)
            setFetched({
              daemonId,
              runtimes: targets.runtimes.map(item => ({
                runtime: item.id,
                profiles: [item.profile],
                harness: item.harness,
              })),
            });
        },
        () => {
          if (live) setFetched({ daemonId, runtimes: NO_RUNTIMES });
        },
      );
    return () => {
      live = false;
    };
  }, [named, wanted, daemonId, createClient]);
  if (named !== undefined) return named;
  return fetched !== null && fetched.daemonId === daemonId ? fetched.runtimes : NO_RUNTIMES;
}

/** The host names the projects: the target machine's registered ones, read from Projects' own list (views/registries-views.tsx). */
export function InstallFromFileSheet(props: InstallFromFileSheetProps) {
  const projects = useTargetProjects(props.host, props.connection);
  return <InstallSheetBody {...props} projects={projects} />;
}

type Landed = RegistryInstalled;

function InstallSheetBody({
  connection,
  onClose,
  host,
  projects,
  source,
  preferredTarget,
}: InstallFromFileSheetProps & { readonly projects: readonly Project[] }) {
  const routed = useDaemonClient();
  const createClient: RegistryClientFactory = host?.createClient ?? routed;
  const crypto = useMemo<RelayCrypto>(() => host?.crypto ?? new WebCryptoRelayCrypto(), [host?.crypto]);
  const fileId = useId();
  const input = useRef<HTMLInputElement>(null);

  const [opened, setOpened] = useState<OpenedRegistryFile | null>(source?.opened ?? null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [itemId, setItemId] = useState<string | null>(source?.itemId ?? null);
  const [draft, setDraft] = useState<TargetDraft>(preferredTarget ?? {});
  const runtimes = useTargetRuntimes(host, connection, createClient, opened !== null);
  const [allowOlder, setAllowOlder] = useState(false);
  const [preview, setPreview] = useState<RegistryInstallPreview | null>(null);
  const [picks, setPicks] = useState<BindingPicks>({});
  const [secrets, setSecrets] = useState<SecretList | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<InstallRefusal | null>(null);
  const [landed, setLanded] = useState<Landed | null>(null);
  // Counts the previews asked for. An answer is kept only if nothing it was asked about has changed since.
  const asked = useRef(0);

  const options = useMemo<TargetOptions>(
    () => ({
      projects: projects.map(project => ({ root: project.path, label: project.name })),
      runtimes,
      machine:
        opened?.manifest.items.some(
          item => item.itemId === itemId && (item.kind === 'tool' || item.kind === 'plugin'),
        ) === true,
      machineOnly: opened?.manifest.items.some(item => item.itemId === itemId && item.kind === 'plugin') === true,
    }),
    [projects, runtimes, opened, itemId],
  );

  const startOver = (): void => {
    setItemId(null);
    setPreview(null);
    setPicks({});
    setFailure(null);
    setAllowOlder(false);
  };

  const openFile = async (file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    asked.current += 1;
    setOpened(null);
    startOver();
    const tooBig = fileSizeProblem(file.size);
    if (tooBig !== null) {
      setFileProblem(tooBig);
      return;
    }
    setBusy(true);
    try {
      const result = await openRegistryFile(await file.text(), crypto);
      if (result.ok) {
        setFileProblem(null);
        setOpened(result.opened);
      } else setFileProblem(result.sentence);
    } catch {
      setFileProblem('This file could not be read. Nothing was installed.');
    } finally {
      setBusy(false);
    }
  };

  const problem = itemId === null ? 'Pick an item.' : targetProblem(draft, options);

  const runPreview = useCallback(
    async (older: boolean): Promise<void> => {
      const target = toTarget(draft);
      if (opened === null || itemId === null || target === null) return;
      const request = previewRequest(opened, itemId, target, older);
      if (request === null) return;
      asked.current += 1;
      const mine = asked.current;
      setBusy(true);
      setFailure(null);
      setPicks({});
      try {
        const client: RegistryClient = await createClient(connection);
        const read = await previewRegistryInstall(client, target.scope, request);
        if (mine !== asked.current) return;
        const disagreement = previewDisagreement(opened, itemId, read);
        if (disagreement !== null) {
          setPreview(null);
          setFailure({ sentence: disagreement, previewAgain: false, olderOffered: false, editedOffered: false });
          return;
        }
        setPreview(read);
        setSecrets(undefined);
        if (read.secrets.length > 0)
          void listSecrets(client)
            .then(list => {
              if (mine === asked.current) setSecrets(list);
            })
            .catch(() => {
              if (mine === asked.current) setSecrets(null);
            });
      } catch (error) {
        if (mine !== asked.current) return;
        setPreview(null);
        setFailure(installRefusal(error, true));
      } finally {
        if (mine === asked.current) setBusy(false);
      }
    },
    [opened, itemId, draft, createClient, connection],
  );

  const install = async (beforeWait = false): Promise<void> => {
    if (preview === null) return;
    const request = installRequest(preview, picks, beforeWait);
    if (request === null) return;
    setBusy(true);
    setFailure(null);
    try {
      const client = await createClient(connection);
      setLanded(await applyRegistryInstall(client, preview.target.scope, request));
    } catch (error) {
      setFailure(installRefusal(error));
    } finally {
      setBusy(false);
    }
  };

  const state = installState(preview, picks, busy);

  if (landed !== null)
    return (
      <RegistrySheet name="install" title="Installed" closeLabel="Close Installed" onClose={onClose}>
        <section className="flex min-w-0 flex-col gap-xs" role="status" data-registry-installed="">
          <p className="m-0 flex items-start gap-2 break-words text-cell font-semibold text-ok">
            <CircleCheck size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
            {landed.install.provenance.name} · version {provenanceVersion(landed.install.provenance)}
          </p>
          <p className="m-0 break-all text-cell text-fg" data-registry-destination="">
            Put into {landed.install.destination}
          </p>
          {landed.notes.map(note => (
            <p key={note} className="m-0 break-words text-cell text-muted" data-registry-note="">
              <MarkedText text={note} />
            </p>
          ))}
          <p className="m-0 text-cell text-muted">{NO_AUTO_UPDATE}</p>
          <Button type="button" onClick={onClose} data-registry-done="">
            Done
          </Button>
        </section>
      </RegistrySheet>
    );

  return (
    <RegistrySheet
      name="install"
      title={source === undefined ? 'Install from a file' : 'Install on a machine'}
      closeLabel={source === undefined ? 'Close Install from a file' : 'Close Install on a machine'}
      onClose={onClose}
    >
      {source === undefined ? (
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={fileId} className="text-meta font-semibold text-muted">
            Registry file
          </label>
          <input
            ref={input}
            id={fileId}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            disabled={busy}
            onChange={event => void openFile(event.target.files?.[0])}
            data-registry-file-input=""
          />
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => input.current?.click()}
            data-registry-pick-file=""
          >
            <FileUp size={16} aria-hidden="true" />
            {opened === null ? 'Choose a .registry.json file' : 'Choose another file'}
          </Button>
          <p className="m-0 text-meta text-faint">{FILE_LIMIT_NOTE}</p>
        </div>
      ) : null}
      {fileProblem === null ? null : <FailureLine sentence={fileProblem} />}
      {opened === null ? null : (
        <OpenedFile
          only={source?.itemId}
          sharedBy={source?.publisherLabel}
          opened={opened}
          itemId={itemId}
          onItem={next => {
            asked.current += 1;
            setItemId(next);
            setPreview(null);
            setFailure(null);
          }}
          draft={draft}
          onDraft={next => {
            asked.current += 1;
            setDraft(next);
            setPreview(null);
            setFailure(null);
          }}
          options={options}
          problem={problem}
          busy={busy}
          onPreview={() => void runPreview(false)}
        />
      )}
      {failure === null ? null : (
        <div className="flex min-w-0 flex-col items-start gap-xs">
          <FailureLine
            sentence={failure.sentence}
            {...(failure.previewAgain ? { again: true, onAgain: () => void runPreview(allowOlder) } : {})}
          />
          {failure.olderOffered ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              busy={busy}
              busyLabel="Reading…"
              onClick={() => {
                setAllowOlder(true);
                void runPreview(true);
              }}
              data-registry-allow-older=""
            >
              Show me the older version anyway
            </Button>
          ) : null}
        </div>
      )}
      {preview === null ? null : (
        <Confirm
          preview={preview}
          picks={picks}
          secrets={secrets}
          onPick={(placeholder, choice) =>
            setPicks(current =>
              choice === undefined ? unpickBinding(current, placeholder) : pickBinding(current, placeholder, choice),
            )
          }
          state={state}
          busy={busy}
          onInstall={beforeWait => void install(beforeWait)}
        />
      )}
    </RegistrySheet>
  );
}

function OpenedFile({
  only,
  sharedBy,
  opened,
  itemId,
  onItem,
  draft,
  onDraft,
  options,
  problem,
  busy,
  onPreview,
}: {
  /** The one item to list, when the item was already chosen. */
  readonly only: string | undefined;
  /** The person's own name for the publisher, when the item came from one. */
  readonly sharedBy: string | undefined;
  readonly opened: OpenedRegistryFile;
  readonly itemId: string | null;
  readonly onItem: (itemId: string) => void;
  readonly draft: TargetDraft;
  readonly onDraft: (draft: TargetDraft) => void;
  readonly options: TargetOptions;
  readonly problem: string | null;
  readonly busy: boolean;
  readonly onPreview: () => void;
}) {
  const rows = fileItemRows(opened).filter(row => only === undefined || row.entry.itemId === only);
  const withdrawn = only === undefined ? withdrawnNote(opened) : null;
  const legend = useId();
  return (
    <section className="flex min-w-0 flex-col gap-sm" aria-label="This file" data-registry-file="">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="m-0 break-words text-cell font-semibold text-fg" data-registry-file-summary="">
          {revealHidden(fileSummary(opened))}
        </p>
        <p className="m-0 break-words text-meta text-muted">From {revealHidden(opened.manifest.publisherName)}</p>
        <Fingerprint
          head={fingerprintStart(opened.manifest.publisher).replace(/…$/u, '')}
          full={opened.manifest.publisher}
        />
        {sharedBy === undefined ? null : (
          <p className="m-0 break-words text-meta text-muted" data-registry-shared-by="">
            You call this publisher: {revealHidden(sharedBy)}
          </p>
        )}
      </div>
      <fieldset className="m-0 flex min-w-0 flex-col gap-xs border-0 p-0" aria-labelledby={legend}>
        <legend id={legend} className="p-0 text-meta font-semibold text-muted">
          Item
        </legend>
        {rows.length === 0 ? <p className="m-0 text-cell text-muted">This file has no items.</p> : null}
        {rows.map(row => (
          <label
            key={row.entry.itemId}
            className="kt-panel flex min-h-[44px] min-w-0 cursor-pointer items-start gap-2 px-control-x py-2"
            data-registry-file-item={row.entry.itemId}
          >
            <input
              type="radio"
              name="registry-file-item"
              className="mt-1"
              checked={itemId === row.entry.itemId}
              disabled={row.unavailable !== null || busy}
              onChange={() => onItem(row.entry.itemId)}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="break-words text-cell text-fg">
                {revealHidden(row.entry.name)} · {registryItemKindLabel(row.entry.kind)} · version {row.entry.version}
              </span>
              <span className="break-words text-meta text-muted">{revealHidden(row.entry.summary)}</span>
              {row.unavailable === null ? null : <span className="text-meta text-err">{row.unavailable}</span>}
            </span>
          </label>
        ))}
        {withdrawn === null ? null : <p className="m-0 text-meta text-muted">{withdrawn}</p>}
      </fieldset>
      <TargetPicker draft={draft} onDraft={onDraft} options={options} busy={busy} />
      {problem === null ? null : (
        <p className="m-0 text-meta text-muted" data-registry-choice-problem="">
          {problem}
        </p>
      )}
      <Button
        type="button"
        variant="primary"
        busy={busy}
        busyLabel="Reading…"
        disabled={problem !== null}
        onClick={onPreview}
        data-registry-preview=""
      >
        Review before installing
      </Button>
    </section>
  );
}

function Field({
  label,
  htmlFor,
  children,
}: {
  readonly label: string;
  readonly htmlFor: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={htmlFor} className="text-meta font-semibold text-muted">
        {label}
      </label>
      {children}
    </div>
  );
}

export function TargetPicker({
  draft,
  onDraft,
  options,
  busy,
}: {
  readonly draft: TargetDraft;
  readonly onDraft: (draft: TargetDraft) => void;
  readonly options: TargetOptions;
  readonly busy: boolean;
}) {
  const where = useId();
  const project = useId();
  const harness = useId();
  const runtime = useId();
  return (
    <div className="flex min-w-0 flex-col gap-sm" data-registry-target="">
      <Field label="Install into" htmlFor={where}>
        <div data-registry-scope="">
          <SelectBox
            id={where}
            label="Install into"
            value={draft.scope ?? ''}
            onChange={scope =>
              onDraft(scope === 'project' || scope === 'runtime' || scope === 'machine' ? { scope } : {})
            }
            disabled={busy}
            options={[
              { value: '', label: CHOOSE_PLACEHOLDER },
              ...(options.machineOnly === true
                ? []
                : [
                    ...(options.projectAllowed === false ? [] : [{ value: 'project', label: 'A project' }]),
                    ...(options.runtimeAllowed === false ? [] : [{ value: 'runtime', label: 'A runtime' }]),
                  ]),
              ...(options.machine === true ? [{ value: 'machine', label: 'This machine' }] : []),
            ]}
          />
        </div>
      </Field>
      {draft.scope === 'project' ? (
        <>
          <Field label="Project" htmlFor={project}>
            <div data-registry-project="">
              <SelectBox
                id={project}
                label="Project"
                value={draft.projectRoot ?? ''}
                onChange={root => {
                  const { harness: kept } = draft;
                  onDraft({
                    scope: 'project',
                    ...(kept === undefined ? {} : { harness: kept }),
                    ...(root === '' ? {} : { projectRoot: root }),
                  });
                }}
                disabled={busy}
                options={[
                  { value: '', label: CHOOSE_PLACEHOLDER },
                  ...options.projects.map(item => ({ value: item.root, label: item.label })),
                ]}
              />
            </div>
          </Field>
          <Field label="For which agent" htmlFor={harness}>
            <div data-registry-harness="">
              <SelectBox
                id={harness}
                label="For which agent"
                value={draft.harness ?? ''}
                onChange={next => {
                  const { projectRoot: kept } = draft;
                  onDraft({
                    scope: 'project',
                    ...(kept === undefined ? {} : { projectRoot: kept }),
                    ...(isInstallHarness(next) ? { harness: next } : {}),
                  });
                }}
                disabled={busy}
                options={[
                  { value: '', label: CHOOSE_PLACEHOLDER },
                  ...harnessChoices(options.runtimes, draft.harness).map(word => ({
                    value: word,
                    label: installHarnessFacts(word).short,
                  })),
                ]}
              />
            </div>
          </Field>
        </>
      ) : null}
      {draft.scope === 'runtime' ? (
        <Field label="Runtime" htmlFor={runtime}>
          <div data-registry-runtime="">
            <SelectBox
              id={runtime}
              label="Runtime"
              value={draft.runtime ?? ''}
              onChange={name => {
                const picked = options.runtimes.find(item => item.runtime === name);
                onDraft(
                  picked === undefined
                    ? { scope: 'runtime' }
                    : {
                        scope: 'runtime',
                        runtime: picked.runtime,
                        ...(picked.profiles[0] === undefined ? {} : { profile: picked.profiles[0] }),
                      },
                );
              }}
              disabled={busy}
              options={[
                { value: '', label: CHOOSE_PLACEHOLDER },
                ...options.runtimes.map(item => ({
                  value: item.runtime,
                  label: `${item.runtime} · ${item.profiles.join(', ')}`,
                })),
              ]}
            />
          </div>
        </Field>
      ) : null}
    </div>
  );
}

/** A short value that shows in full when tapped. */
function TapToExpand({
  short,
  full,
  label,
}: {
  readonly short: string;
  readonly full: string;
  readonly label: string;
}) {
  const [open, setOpen] = useState(false);
  const hint = useId();
  return (
    <>
      <button
        type="button"
        className="min-h-[44px] max-w-full break-all bg-transparent p-0 text-left font-mono text-cell text-fg underline decoration-dotted"
        aria-expanded={open}
        aria-label={`${label}: ${full}`}
        aria-describedby={hint}
        onClick={() => setOpen(value => !value)}
      >
        {open ? full : short}
      </button>
      <span id={hint} className="sr-only">
        {open ? 'Showing in full. Tap to shorten.' : 'Tap to show in full.'}
      </span>
    </>
  );
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-b border-border-soft py-xs last:border-b-0">
      <span className="text-meta font-semibold text-muted">{label}</span>
      <span className="min-w-0 break-words text-cell text-fg [&>button]:align-middle">{children}</span>
    </div>
  );
}

/** The review, the secrets and the one button that writes. `label` and `busyLabel` say what that button does. */
export function Confirm({
  preview,
  picks,
  secrets,
  onPick,
  state,
  busy,
  onInstall,
  label = INSTALL_BUTTON,
  busyLabel = 'Installing…',
  beforeInstall,
  showExpiry = true,
}: {
  readonly preview: RegistryInstallPreview;
  readonly picks: BindingPicks;
  readonly secrets: SecretList | null | undefined;
  readonly onPick: (placeholder: string, choice: string | null | undefined) => void;
  readonly state: ReturnType<typeof installState>;
  readonly busy: boolean;
  /** `beforeWait` is true for Download now: the same confirm, on an item that still waits. */
  readonly onInstall: (beforeWait?: boolean) => void;
  readonly label?: string;
  readonly busyLabel?: string;
  readonly beforeInstall?: ReactNode;
  readonly showExpiry?: boolean;
}) {
  const names = bindableSecretNames(secrets ?? null);
  const now = Date.now();
  const age = ageLine(preview, now);
  const wait = waitLine(preview, now);
  return (
    <section className="flex min-w-0 flex-col gap-sm" aria-label="Confirm" data-registry-confirm="">
      <WarningList warnings={preview.warnings.filter(warning => warning.code !== 'first-publisher')} />
      <div className="flex min-w-0 flex-col">
        <Fact label={preview.provenance.source === 'public' ? 'Source' : 'From'}>
          {preview.provenance.source === 'public' ? (
            publicOriginWords(preview.provenance)
          ) : preview.provenance.source === 'link' ? (
            <>
              From a link, signed by {revealHidden(preview.provenance.publisherName)} (
              <TapToExpand
                label="Signer fingerprint"
                short={preview.provenance.publisher.replace(/^fy_daemon_/u, '').slice(0, 10)}
                full={preview.provenance.publisher.replace(/^fy_daemon_/u, '')}
              />
              )
            </>
          ) : (
            <>
              {revealHidden(preview.provenance.registryName)} · {revealHidden(preview.provenance.publisherName)} ·{' '}
              <TapToExpand
                label="Publisher fingerprint"
                short={fingerprintStart(preview.provenance.publisher)}
                full={preview.provenance.publisher}
              />
            </>
          )}
        </Fact>
        {preview.publisher?.firstSeen ? (
          <p className="m-0 py-xs text-cell font-semibold text-warn" data-registry-first-seen="">
            {preview.provenance.source === 'link' ? 'First time you install from this signer.' : FIRST_INSTALL_NOTE}
          </p>
        ) : null}
        {age === null ? null : (
          <Fact label="Age">
            <span
              className={age.fresh ? 'font-semibold text-warn' : undefined}
              data-registry-age={age.fresh ? 'new' : 'old'}
            >
              {age.text}
            </span>
          </Fact>
        )}
        <Fact label="Into">{preview.destination}</Fact>
        <Fact label="Version">
          {preview.provenance.name} ·{' '}
          {preview.provenance.source === 'public' &&
          preview.provenance.kind === 'skill' &&
          /^[0-9a-f]{40}$/u.test(preview.provenance.revision)
            ? `commit ${preview.provenance.revision.slice(0, 7)}`
            : `version ${provenanceVersion(preview.provenance)}`}
          {preview.replaces === undefined
            ? null
            : typeof preview.replaces.version === 'string' && /^[0-9a-f]{40}$/u.test(preview.replaces.version)
              ? ` · replaces commit ${preview.replaces.version.slice(0, 7)}`
              : ` · replaces version ${preview.replaces.version}`}
        </Fact>
        <Fact label="Digest">
          <TapToExpand label="Digest" short={shortDigest(preview.provenance.digest)} full={preview.provenance.digest} />
        </Fact>
      </div>
      <ReviewBody entries={preview.review} warnings={preview.warnings} audience="installer" />
      {preview.secrets.length === 0 ? null : (
        <section className="flex min-w-0 flex-col gap-sm" aria-label="Secrets" data-registry-secrets="">
          <h4 className="m-0 text-meta font-semibold uppercase text-muted">Secrets it asks for</h4>
          {secrets === null ? (
            <p className="m-0 text-meta text-muted">
              Your secrets could not be read, so you can only leave these unbound.
            </p>
          ) : null}
          {preview.secrets.map(secret => (
            <SecretPicker
              key={secret.placeholder}
              placeholder={secret.placeholder}
              held={secret.held}
              choice={picks[secret.placeholder]}
              names={names}
              onChoice={choice => onPick(secret.placeholder, choice)}
            />
          ))}
        </section>
      )}
      <p className="m-0 text-cell text-muted">{NO_AUTO_UPDATE}</p>
      {showExpiry ? <p className="m-0 text-meta text-faint">{EXPIRY_NOTE}</p> : null}
      {state.reason === null ? null : (
        <p className="m-0 text-cell text-muted" data-registry-install-reason="">
          {state.reason}
        </p>
      )}
      {beforeInstall}
      {wait === null ? (
        <Button
          type="button"
          variant="primary"
          busy={busy}
          busyLabel={busyLabel}
          disabled={!state.enabled}
          onClick={() => onInstall()}
          data-registry-install=""
        >
          {label}
        </Button>
      ) : (
        <>
          <p className="m-0 text-cell text-muted" data-registry-wait-note="">
            {WAIT_NOTE}
          </p>
          <Button type="button" variant="primary" disabled data-registry-install="" data-registry-waiting="">
            {wait}
          </Button>
          <Button
            type="button"
            busy={busy}
            busyLabel={busyLabel}
            disabled={!state.enabled}
            onClick={() => onInstall(true)}
            data-registry-download-now=""
          >
            {DOWNLOAD_NOW_BUTTON}
          </Button>
        </>
      )}
    </section>
  );
}

const UNCHOSEN = '';
const UNBOUND = '\u0000unbound';

function SecretPicker({
  placeholder,
  held,
  choice,
  names,
  onChoice,
}: {
  readonly placeholder: string;
  readonly held: boolean | undefined;
  readonly choice: string | null | undefined;
  readonly names: readonly string[];
  readonly onChoice: (choice: string | null | undefined) => void;
}) {
  const id = useId();
  const note = bindingNote(choice);
  const hint = heldHint(held);
  const value = choice === undefined ? UNCHOSEN : choice === null ? UNBOUND : choice;
  return (
    <div className="flex min-w-0 flex-col gap-1" data-registry-secret={placeholder}>
      <label htmlFor={id} className="break-all font-mono text-meta font-semibold text-fg">
        {placeholder}
      </label>
      <div data-registry-secret-picker="">
        <SelectBox
          id={id}
          label={`Secret for ${placeholder}`}
          value={value}
          onChange={next => onChoice(next === UNCHOSEN ? undefined : next === UNBOUND ? null : next)}
          options={[
            { value: UNCHOSEN, label: CHOOSE_PLACEHOLDER },
            { value: UNBOUND, label: LEAVE_UNBOUND },
            ...names.map(name => ({ value: name, label: name })),
          ]}
        />
      </div>
      {hint === null ? null : <p className="m-0 text-meta text-muted">{hint}</p>}
      {note === null ? null : (
        <p className="m-0 break-words text-cell text-fg" data-registry-secret-note="">
          {note}
        </p>
      )}
    </div>
  );
}

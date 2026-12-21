/** Public bytes enter the existing Confirm and installer. No fetched item is sent back as install authority. */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@ferretry/app/ui';
import {
  RegistryItemNameSchema,
  revealHidden,
  type RegistryInstallPreview,
  type RegistryInstalled,
  type RegistryInstallTarget,
  type RegistryInstallScope,
  type RegistryPublicLocator,
  type RegistryPublicOpened,
  LINK_REVIEW_ENDED_SENTENCE,
} from '../../../contract/wire/index.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { listSecrets, type SecretList } from '../../lib/secrets.ts';
import { RegistrySheet, FailureLine } from './registry-parts.tsx';
import {
  Confirm,
  TargetPicker,
  useTargetProjects,
  useTargetRuntimes,
  type InstallHost,
} from './install-from-file-sheet.tsx';
import {
  type BindingPicks,
  type InstallRefusal,
  type TargetDraft,
  type TargetOptions,
  installRefusal,
  installRequest,
  installState,
  pickBinding,
  targetProblem,
  toTarget,
  unpickBinding,
} from './registry-install-model.ts';
import { applyRegistryInstall } from './registry-installs-api.ts';
import { MarkedText } from './registry-review-view.tsx';
import { registryItemKindLabel } from '../../../contract/words.ts';
import { WILL_INSTALL_LINE } from '../../../contract/wire/registry-site.ts';
import { openPublicItem, previewPublicItem } from './public-installs-api.ts';
import { previewDownload } from './link-open-api.ts';
import {
  CODE_REGISTRY_NOTE,
  PUBLIC_LISTING_NOTE,
  PUBLIC_MCP_REVIEW_NOTE,
  QUERY_OMITTED_NOTE,
  publicAddress,
  publicBranchNote,
  reviewLocator,
  storedMcpHref,
} from './public-install-model.ts';
import type { RegistryClientFactory } from './registries-api.ts';

export interface PublicInstallStart {
  readonly locator: RegistryPublicLocator;
  readonly name: string;
  readonly kind: string;
}
export interface PublicInstallSheetProps {
  readonly connection: DaemonConnection;
  readonly host?: InstallHost;
  readonly initial?: PublicInstallStart;
  readonly onClose: () => void;
}

export function PublicInstallSheet({ connection, host, initial, onClose }: PublicInstallSheetProps) {
  const routed = useDaemonClient();
  const createClient = host?.createClient ?? routed;
  const addressId = useId();
  const nameId = useId();
  const [address, setAddress] = useState('');
  const [skillName, setSkillName] = useState('');
  const [original, setOriginal] = useState<RegistryPublicLocator | null>(initial?.locator ?? null);
  const [opened, setOpened] = useState<RegistryPublicOpened | null>(null);
  const [selected, setSelected] = useState(0);
  const [reading, setReading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [queryOmitted, setQueryOmitted] = useState(false);
  const [target, setTarget] = useState<RegistryInstallTarget | null>(
    initial?.kind === 'mcp' ? { scope: 'machine' } : null,
  );
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  const open = useCallback(
    async (locator: RegistryPublicLocator, omitted = false): Promise<void> => {
      const mine = ++generation.current;
      setReading(true);
      setFailure(null);
      try {
        const result = await openPublicItem(await createClient(connection), locator);
        if (mine !== generation.current) return;
        setOriginal(locator);
        setOpened(result);
        setSelected(0);
        setQueryOmitted(omitted || result.queryOmitted === true);
        setAddress(result.fetchedFrom);
        if (result.items.length === 1 && result.items[0]?.kind === 'mcp') setTarget({ scope: 'machine' });
      } catch (error) {
        if (mine === generation.current) setFailure(installRefusal(error, true).sentence);
      } finally {
        if (mine === generation.current) setReading(false);
      }
    },
    [connection, createClient],
  );
  // A Find MCP opening already names its exact version: it needs no metadata or destination queries.
  useEffect(() => {
    if (initial === undefined || initial.kind === 'mcp') return;
    void open(initial.locator);
  }, [initial, open]);
  const entry = opened?.items[selected];
  const branchNote = publicBranchNote(original, opened);
  const locator = original === null ? null : opened === null ? original : reviewLocator(original, opened, selected);
  const name = entry?.name ?? initial?.name ?? 'Public item';
  const kind = entry?.kind ?? initial?.kind;
  if (target !== null && locator !== null)
    return (
      <PublicReview
        connection={connection}
        createClient={createClient}
        locator={locator}
        target={target}
        name={name}
        isMcp={kind === 'mcp'}
        queryOmitted={queryOmitted}
        branchNote={branchNote}
        onClose={onClose}
      />
    );
  return (
    <RegistrySheet
      touchControls
      name="public-install"
      title={opened === null ? 'Open a public item' : name}
      closeLabel="Close public item"
      onClose={onClose}
    >
      {opened === null && initial === undefined ? (
        <form
          className="flex min-w-0 flex-col gap-sm"
          onSubmit={event => {
            event.preventDefault();
            if (reading) return;
            const parsed = publicAddress(address);
            if (!parsed.ok) setFailure(parsed.sentence);
            else if (skillName.trim() === '') void open(parsed.locator, parsed.queryOmitted);
            else {
              const name = RegistryItemNameSchema.safeParse(skillName.trim());
              if (!name.success) setFailure('Choose a skill name using letters, digits, dashes or underscores.');
              else
                void open(
                  parsed.locator.type === 'list' ? parsed.locator : { ...parsed.locator, name: name.data },
                  parsed.queryOmitted,
                );
            }
          }}
        >
          <label htmlFor={addressId} className="text-meta font-semibold text-muted">
            GitHub folder, SKILL.md or signed export address
          </label>
          <input
            id={addressId}
            type="url"
            value={address}
            onChange={event => setAddress(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            maxLength={8192}
            className="kt-input min-h-11 w-full"
            placeholder="https://…"
            disabled={reading}
            data-public-address=""
          />
          <Button
            type="submit"
            variant="primary"
            className="min-h-11"
            disabled={address.trim() === ''}
            busy={reading}
            busyLabel="Reading…"
            data-public-open=""
          >
            Open for review
          </Button>
          <details className="min-w-0 text-cell text-muted">
            <summary className="cursor-pointer">Name for a skill (optional)</summary>
            <label htmlFor={nameId} className="mt-xs block text-meta">
              Use this name instead of the folder name
            </label>
            <input
              id={nameId}
              value={skillName}
              onChange={event => setSkillName(event.target.value)}
              maxLength={64}
              className="kt-input min-h-11 w-full"
              disabled={reading}
              autoComplete="off"
              spellCheck={false}
              data-public-skill-name=""
            />
          </details>
          <p className="m-0 text-cell text-muted">
            A branch is read once and pinned to its commit. The review shows every file before anything is installed.
          </p>
        </form>
      ) : null}
      {reading && initial !== undefined ? (
        <p role="status" className="m-0 text-cell text-muted">
          Reading this exact version…
        </p>
      ) : null}
      {failure === null ? null : <FailureLine sentence={failure} />}
      {opened === null ? null : (
        <>
          {opened.source === 'public' ? <p className="m-0 text-cell text-warn">{PUBLIC_LISTING_NOTE}</p> : null}
          {branchNote === undefined ? null : <p className="m-0 break-words text-cell text-muted">{branchNote}</p>}
          <p className="m-0 break-all text-cell text-muted" data-public-source="">
            Fetched from {opened.fetchedFrom}
          </p>
          {queryOmitted ? <p className="m-0 text-meta text-muted">{QUERY_OMITTED_NOTE}</p> : null}
          {opened.items.length > 1 ? (
            <fieldset className="m-0 flex min-w-0 flex-col gap-xs border-0 p-0">
              <legend className="mb-xs text-meta font-semibold text-muted">Choose one item</legend>
              {opened.items.map((item, index) => (
                <label
                  key={item.itemId ?? index}
                  className="kt-panel flex min-h-11 cursor-pointer items-start gap-xs p-control-x"
                >
                  <input
                    type="radio"
                    name={addressId}
                    checked={index === selected}
                    onChange={() => setSelected(index)}
                  />
                  <span className="min-w-0 break-words text-cell">
                    <strong>{item.name}</strong>
                    <span className="block text-meta text-muted" data-public-item-kind="">
                      {registryItemKindLabel(item.kind)}
                    </span>
                    <span className="block text-meta text-muted">{item.summary}</span>
                  </span>
                </label>
              ))}
              <p className="m-0 text-cell font-semibold text-warn" data-will-install-line="">
                {WILL_INSTALL_LINE}
              </p>
            </fieldset>
          ) : null}
          {opened.items.length === 1 && opened.items[0] !== undefined ? (
            <div className="flex min-w-0 flex-col gap-xs" data-public-one-item="">
              <p className="m-0 min-w-0 break-words text-cell">
                <strong>{opened.items[0].name}</strong>
                <span className="block text-meta text-muted" data-public-item-kind="">
                  {registryItemKindLabel(opened.items[0].kind)}
                </span>
              </p>
              <p className="m-0 text-cell font-semibold text-warn" data-will-install-line="">
                {WILL_INSTALL_LINE}
              </p>
            </div>
          ) : null}
          {entry?.kind === 'plugin' ? (
            <p className="m-0 text-cell text-warn">{CODE_REGISTRY_NOTE}</p>
          ) : entry?.kind === 'artifact' ? (
            <p className="m-0 text-cell text-muted">This item cannot be installed here.</p>
          ) : entry?.kind === 'mcp' ? (
            <Button
              type="button"
              variant="primary"
              className="min-h-11"
              onClick={() => setTarget({ scope: 'machine' })}
            >
              Review before installing
            </Button>
          ) : (
            <PublicTargetStep
              key={selected}
              connection={connection}
              host={host}
              createClient={createClient}
              machine={entry?.kind === 'tool'}
              onTarget={setTarget}
            />
          )}
        </>
      )}
    </RegistrySheet>
  );
}

/** Mount only for an item that needs a destination. MCP never mounts these project/runtime readers. */
export function PublicTargetStep({
  connection,
  host,
  createClient,
  machine,
  scopes,
  onTarget,
}: {
  readonly connection: DaemonConnection;
  readonly host: InstallHost | undefined;
  readonly createClient: RegistryClientFactory;
  readonly machine: boolean;
  readonly scopes?: readonly RegistryInstallScope[];
  readonly onTarget: (target: RegistryInstallTarget) => void;
}) {
  const projects = useTargetProjects(host, connection, scopes === undefined || scopes.includes('project'));
  const runtimes = useTargetRuntimes(
    host,
    connection,
    createClient,
    scopes === undefined || scopes.includes('runtime'),
  );
  const [draft, setDraft] = useState<TargetDraft>({});
  const options: TargetOptions = {
    projectAllowed: scopes === undefined || scopes.includes('project'),
    runtimeAllowed: scopes === undefined || scopes.includes('runtime'),
    projects:
      scopes !== undefined && !scopes.includes('project')
        ? []
        : projects.map(project => ({ root: project.path, label: project.name })),
    runtimes: scopes !== undefined && !scopes.includes('runtime') ? [] : runtimes,
    machine: machine && (scopes === undefined || scopes.includes('machine')),
  };
  const problem = targetProblem(draft, options);
  return (
    <section className="flex min-w-0 flex-col gap-sm">
      <TargetPicker draft={draft} onDraft={setDraft} options={options} busy={false} />
      {problem === null ? null : <p className="m-0 text-meta text-muted">{problem}</p>}
      <Button
        type="button"
        variant="primary"
        className="min-h-11"
        disabled={problem !== null}
        onClick={() => {
          const target = toTarget(draft);
          if (target !== null) onTarget(target);
        }}
        data-public-review=""
      >
        Review before installing
      </Button>
    </section>
  );
}

export function PublicReview({
  connection,
  createClient,
  locator,
  target,
  name,
  isMcp,
  queryOmitted,
  branchNote,
  onClose,
}: {
  readonly connection: DaemonConnection;
  readonly createClient: RegistryClientFactory;
  readonly locator: RegistryPublicLocator | { readonly openedId: string; readonly expiresAt: string };
  readonly target: RegistryInstallTarget;
  readonly name: string;
  readonly isMcp: boolean;
  readonly queryOmitted: boolean;
  readonly branchNote: string | undefined;
  readonly onClose: () => void;
}) {
  const [preview, setPreview] = useState<RegistryInstallPreview | null>(null);
  const [picks, setPicks] = useState<BindingPicks>({});
  const [secrets, setSecrets] = useState<SecretList | null | undefined>(undefined);
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState<InstallRefusal | null>(null);
  const [landed, setLanded] = useState<RegistryInstalled | null>(null);
  const serial = useRef(0);
  const applying = useRef(false);
  const olderAccepted = useRef(false);
  const run = useCallback(
    async (replaceEdited = false, allowOlder = olderAccepted.current): Promise<void> => {
      olderAccepted.current = allowOlder;
      const mine = ++serial.current;
      setBusy(true);
      setPreview(null);
      setFailure(null);
      setPicks({});
      setSecrets(undefined);
      try {
        const client = await createClient(connection);
        const result =
          'openedId' in locator
            ? await previewDownload(client, {
                openedId: locator.openedId,
                target,
                ...(replaceEdited ? { replaceEdited: true } : {}),
                ...(allowOlder ? { allowOlder: true } : {}),
              })
            : await previewPublicItem(client, {
                public: locator,
                target,
                ...(replaceEdited ? { replaceEdited: true } : {}),
              });
        if (mine !== serial.current) return;
        setPreview(result);
        if (result.secrets.length > 0) {
          const names = await listSecrets(client).catch(() => null);
          if (mine === serial.current) setSecrets(names);
        }
      } catch (error) {
        if (mine === serial.current) {
          const failure = installRefusal(error, true);
          setFailure(
            'openedId' in locator && failure.previewAgain
              ? { ...failure, sentence: LINK_REVIEW_ENDED_SENTENCE }
              : failure,
          );
        }
      } finally {
        if (mine === serial.current) setBusy(false);
      }
    },
    [connection, createClient, locator, target],
  );
  useEffect(() => {
    void run();
    return () => {
      serial.current += 1;
    };
  }, [run]);
  const install = async (beforeWait = false): Promise<void> => {
    if (preview === null || applying.current) return;
    const request = installRequest(preview, picks, beforeWait);
    if (request === null) return;
    applying.current = true;
    setBusy(true);
    setFailure(null);
    const mine = serial.current;
    try {
      const result = await applyRegistryInstall(await createClient(connection), preview.target.scope, request);
      if (mine === serial.current) setLanded(result);
    } catch (error) {
      if (mine === serial.current) setFailure(installRefusal(error));
    } finally {
      applying.current = false;
      if (mine === serial.current) setBusy(false);
    }
  };
  return (
    <RegistrySheet
      touchControls
      name="public-install"
      title={landed === null ? `Review ${name}` : 'Installed'}
      closeLabel="Close public review"
      onClose={onClose}
    >
      {'openedId' in locator && landed === null ? (
        <p className="m-0 text-cell text-muted" data-link-review-end="">
          Review ends at {new Date(locator.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
        </p>
      ) : null}
      {'openedId' in locator && landed === null ? (
        <p className="m-0 text-meta text-muted">
          The signer chose this name. The fingerprint identifies the signing machine.
        </p>
      ) : null}
      {landed !== null ? (
        <section className="flex min-w-0 flex-col gap-sm" role="status" data-public-installed="">
          <p className="m-0 break-words text-cell font-semibold text-ok">{landed.install.provenance.name}</p>
          {landed.notes.map(note => (
            <p key={note} className="m-0 break-words text-cell text-muted">
              <MarkedText text={note} />
            </p>
          ))}
          {isMcp ? (
            <a
              href={storedMcpHref(connection.daemonId, landed.install.provenance.name)}
              className="kt-btn min-h-11 self-start"
              onClick={onClose}
              data-public-stored-link=""
            >
              Open this server in Settings › MCP
            </a>
          ) : null}
          <Button type="button" className="min-h-11" onClick={onClose}>
            Done
          </Button>
        </section>
      ) : (
        <>
          {preview?.provenance.source === 'public' ? (
            <p className="m-0 text-cell text-warn" data-public-listing-note="">
              {PUBLIC_LISTING_NOTE}
            </p>
          ) : null}
          {branchNote === undefined ? null : <p className="m-0 break-words text-cell text-muted">{branchNote}</p>}
          {queryOmitted && !preview?.review.some(entry => entry.text === QUERY_OMITTED_NOTE) ? (
            <p className="m-0 text-meta text-muted">{QUERY_OMITTED_NOTE}</p>
          ) : null}
          {failure === null ? null : <FailureLine sentence={failure.sentence} />}
          {failure !== null && preview !== null ? (
            <Button type="button" disabled={busy} onClick={() => void run()}>
              Read the current version again
            </Button>
          ) : null}
          {failure?.editedOffered ? (
            <Button type="button" className="min-h-11" disabled={busy} onClick={() => void run(true)}>
              Review replacing my edits
            </Button>
          ) : null}
          {'openedId' in locator && failure?.olderOffered ? (
            <Button type="button" className="min-h-11" disabled={busy} onClick={() => void run(false, true)}>
              Review the older version anyway
            </Button>
          ) : null}
          {preview === null ? (
            busy ? (
              <p role="status" className="m-0 text-cell text-muted">
                Reading the complete review…
              </p>
            ) : (
              <Button type="button" className="min-h-11" onClick={() => void run()}>
                Read again
              </Button>
            )
          ) : (
            <Confirm
              preview={preview}
              picks={picks}
              secrets={secrets}
              onPick={(placeholder, choice) =>
                setPicks(current =>
                  choice === undefined
                    ? unpickBinding(current, placeholder)
                    : pickBinding(current, placeholder, choice),
                )
              }
              state={installState(
                preview,
                picks,
                busy || failure !== null || (isMcp && preview.replaces !== undefined && preview.mcpUse === undefined),
              )}
              busy={busy}
              busyLabel={applying.current ? 'Installing…' : 'Reading…'}
              onInstall={beforeWait => void install(beforeWait)}
              showExpiry={!('openedId' in locator)}
              beforeInstall={
                isMcp ? (
                  <p className="m-0 text-cell text-muted" data-public-mcp-note="">
                    {preview.mcpUse?.everywhere || preview.mcpUse?.profiles.length
                      ? 'This server is on for ' +
                        (preview.mcpUse.everywhere
                          ? 'every ferret'
                          : preview.mcpUse.profiles.map(revealHidden).join(', ')) +
                        '. New ferrets use this version.'
                      : preview.replaces === undefined || preview.mcpUse !== undefined
                        ? PUBLIC_MCP_REVIEW_NOTE
                        : 'This machine cannot tell who has this server on. Read the review again after updating Ferretry.'}
                  </p>
                ) : undefined
              }
            />
          )}
        </>
      )}
    </RegistrySheet>
  );
}

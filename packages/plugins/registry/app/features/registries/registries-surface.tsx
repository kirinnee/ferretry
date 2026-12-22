/**
 * Sharing › My registries: the registries this machine publishes, what is in each, and the acts on them.
 *
 * Calm and plain. The list shows names and counts; one registry shows its items with their versions, says
 * when a source changed since it was frozen, and offers + Publish skills (the machine's skills, &B131 A3), Publish
 * update, Withdraw, Rename, Delete and Export file. Subscribing to someone else's registry and installing from a file
 * are not here: they are Subscriptions', so the publisher's page and the store stay apart. Where this device may not use Sharing, the panel says so and how to turn it on, instead of
 * showing buttons that would fail.
 */

import type { OwnedRegistry, OwnedRegistryItem } from '../../../contract/wire/index.ts';
import { CircleAlert, CircleCheck, FileDown, MoreHorizontal, PackagePlus, Share2, Star, Trash2 } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { cn, Loading, readPress } from '@ferretry/app/ui';
import { registryItemKindLabel } from '../../../contract/words.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { ContextMenu, type ContextMenuItem, type MenuAnchor } from '@ferretry/app/ui';
import { Button } from '@ferretry/app/ui';
import { downloadText, type SaveText } from '../../shell.ts';
import type { MachineSkillEntriesLoader } from '../../lib/machine-skills.ts';
import { AddToRegistrySheet } from './add-to-registry-sheet.tsx';
import { FailureLine, SharingOffPanel } from './registry-parts.tsx';
import { formatBytes, plural, shortDigest } from './registry-review-model.ts';
import { MarkedText } from './registry-review-view.tsx';
import {
  type RegistryClientFactory,
  deleteRegistry,
  exportRegistry,
  listRegistry,
  makeDefault,
  updateRegistry,
  withdrawRegistryItem,
} from './registries-api.ts';
import {
  REGISTRIES_INTRO,
  registrySummary,
  EXPORT_NOTE,
  exportFileName,
  itemState,
  type OwnerRefusal,
  ownerRefusal,
  PUBLISH_COPY_NOTE,
  roleLabel,
} from './registries-model.ts';
import { PublishSkillsSheet } from './publish-skills-sheet.tsx';
import { ShareChoiceSheet } from './share-choice-sheet.tsx';
import { DownloadLinksList } from './download-links-list.tsx';
import { VersionsSheet } from './versions-sheet.tsx';
import { MakeSiteButton } from '../sites/make-site-sheet.tsx';
import { PublicRegistryControl } from '../public/public-sheet.tsx';

export interface RegistrySurfaceProps {
  readonly connection: DaemonConnection;
  readonly createClient?: RegistryClientFactory;
  readonly saveFile?: SaveText;
  /** Reads this machine's skills for + Publish skills. A seam for tests and the harness. */
  readonly loadMachineSkills?: MachineSkillEntriesLoader;
}

export type Read =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly registries: readonly OwnedRegistry[];
      /** The registry one tap adds to, when the machine has made one. */
      readonly defaultRegistryId?: string;
    }
  | { readonly kind: 'failed'; readonly refusal: OwnerRefusal };

/** Reads the registries, again whenever `reload` is called. Only the detail view asks for `sourceState`. */
export function useRegistry(
  connection: DaemonConnection,
  createClient: RegistryClientFactory,
  sourceState: boolean,
): { read: Read; reload: () => void } {
  const [read, setRead] = useState<Read>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  // Set by `reload` (a Try again), spent by the very next read: only that one is the person's press.
  const pressed = useRef(false);
  useEffect(() => {
    let live = true;
    // `tick` is the reload trigger: pressing Try again or finishing an act bumps it.
    void tick;
    const press = readPress(pressed.current);
    pressed.current = false;
    void (async () => {
      try {
        const client = await createClient(connection);
        const list = await listRegistry(client, { ...(sourceState ? { sourceState: true } : {}), press });
        if (live)
          setRead({
            kind: 'ready',
            registries: list.registries,
            ...(list.defaultRegistryId === undefined ? {} : { defaultRegistryId: list.defaultRegistryId }),
          });
      } catch (error) {
        if (live) setRead({ kind: 'failed', refusal: ownerRefusal(error) });
      }
    })();
    return () => {
      live = false;
    };
  }, [connection, createClient, sourceState, tick]);
  return {
    read,
    reload: useCallback(() => {
      pressed.current = true;
      setTick(previous => previous + 1);
    }, []),
  };
}

export function RegistrySurface({
  connection,
  createClient: injected,
  saveFile = downloadText,
  loadMachineSkills,
}: RegistrySurfaceProps) {
  const routed = useDaemonClient();
  const createClient: RegistryClientFactory = injected ?? routed;
  const [openId, setOpenId] = useState<string | null>(null);
  const [linksRevision, setLinksRevision] = useState(0);
  const detail = openId !== null;
  const { read, reload } = useRegistry(connection, createClient, detail);

  return (
    <section className="flex min-w-0 flex-col gap-sm" aria-label="Registries" data-registries-surface="">
      <header className="flex min-w-0 flex-col gap-0.5">
        <h3 className="m-0 text-row font-semibold text-fg">Registries</h3>
        <p className="m-0 text-cell text-muted">{REGISTRIES_INTRO}</p>
      </header>
      {read.kind === 'loading' ? (
        <Loading kind="page" label="Reading registries…" />
      ) : read.kind === 'failed' ? (
        read.refusal.sharingOff ? (
          <SharingOffPanel connection={connection} createClient={createClient} />
        ) : (
          <FailureLine sentence={read.refusal.sentence} again onAgain={reload} againLabel="Try again" />
        )
      ) : openId === null ? (
        <RegistryList
          registries={read.registries}
          defaultRegistryId={read.defaultRegistryId}
          onOpen={setOpenId}
          connection={connection}
          createClient={createClient}
          onChanged={reload}
        />
      ) : (
        <RegistryDetail
          connection={connection}
          createClient={createClient}
          registry={read.registries.find(candidate => candidate.id === openId)}
          registries={read.registries}
          defaultRegistryId={read.defaultRegistryId}
          saveFile={saveFile}
          {...(loadMachineSkills === undefined ? {} : { loadMachineSkills })}
          onBack={() => setOpenId(null)}
          onChanged={() => {
            reload();
            setLinksRevision(n => n + 1);
          }}
          onDeleted={() => {
            setOpenId(null);
            reload();
          }}
        />
      )}
      {read.kind === 'ready' ? (
        <DownloadLinksList connection={connection} createClient={createClient} revision={linksRevision} />
      ) : null}
    </section>
  );
}

function DefaultBadge() {
  return (
    <span className="fy-info-chip" data-tone="accent" title="One tap on Add puts a skill here" data-registry-default="">
      default
    </span>
  );
}

function RegistryList({
  registries,
  defaultRegistryId,
  onOpen,
  connection,
  createClient,
  onChanged,
}: {
  readonly registries: readonly OwnedRegistry[];
  readonly defaultRegistryId: string | undefined;
  readonly onOpen: (id: string) => void;
  readonly connection: DaemonConnection;
  readonly createClient: RegistryClientFactory;
  readonly onChanged: () => void;
}) {
  if (registries.length === 0)
    return (
      <p className="m-0 text-cell text-muted" data-registries-empty="">
        You have no registries yet. Open a skill or an MCP server and press Add to registry.
      </p>
    );
  return (
    <ul className="kt-groupcard m-0 list-none p-0" aria-label="Your registries" data-registries-list="">
      {registries.map(registry => (
        <li key={registry.id} className="flex min-w-0 flex-col gap-xs p-2">
          <button
            type="button"
            className="kt-grouprow"
            onClick={() => onOpen(registry.id)}
            data-registry-open={registry.name}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 flex-wrap items-center gap-x-xs">
                <span className="break-words text-ui font-semibold text-fg">{registry.name}</span>
                {roleLabel(registry, defaultRegistryId) === null ? null : <DefaultBadge />}
                {registry.visibility === 'public' ? (
                  <span className="fy-info-chip" data-tone="accent" data-public-chip="">
                    Public
                  </span>
                ) : null}
              </span>
              <span className="text-meta leading-tight text-muted">{registrySummary(registry)}</span>
            </span>
          </button>
          <PublicRegistryControl
            registry={registry}
            connection={connection}
            createClient={createClient}
            onChanged={onChanged}
          />
        </li>
      ))}
    </ul>
  );
}

function RegistryDetail({
  connection,
  createClient,
  registry,
  registries,
  defaultRegistryId,
  saveFile,
  loadMachineSkills,
  onBack,
  onChanged,
  onDeleted,
}: {
  readonly connection: DaemonConnection;
  readonly createClient: RegistryClientFactory;
  readonly registry: OwnedRegistry | undefined;
  readonly registries: readonly OwnedRegistry[];
  readonly defaultRegistryId: string | undefined;
  readonly saveFile: SaveText;
  readonly loadMachineSkills?: MachineSkillEntriesLoader;
  readonly onBack: () => void;
  readonly onChanged: () => void;
  readonly onDeleted: () => void;
}) {
  const [failure, setFailure] = useState<OwnerRefusal | null>(null);
  const [busy, setBusy] = useState(false);
  /** Which button's work is running, so only that one shows the spinner. */
  const [working, setWorking] = useState<'export' | 'delete' | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'delete' | { readonly withdraw: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [publishing, setPublishing] = useState<OwnedRegistryItem | null>(null);
  const [versionsOf, setVersionsOf] = useState<OwnedRegistryItem | null>(null);
  const [sharing, setSharing] = useState(false);
  const [sharingItem, setSharingItem] = useState<OwnedRegistryItem | null>(null);
  const [picking, setPicking] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);

  const act = async (work: (registryId: string) => Promise<void>, what?: 'export' | 'delete'): Promise<void> => {
    if (registry === undefined) return;
    setBusy(true);
    setWorking(what ?? null);
    setFailure(null);
    setNote(null);
    try {
      await work(registry.id);
    } catch (error) {
      setFailure(ownerRefusal(error));
    } finally {
      setBusy(false);
      setWorking(null);
      setConfirm(null);
    }
  };

  const isDefault = registry !== undefined && roleLabel(registry, defaultRegistryId) !== null;
  const menu: ContextMenuItem[] = !isDefault
    ? [
        {
          key: 'make-default',
          label: 'Make default',
          hint: 'One tap on Publish puts a skill here.',
          icon: <Star size={16} aria-hidden="true" />,
          onSelect: () =>
            void act(async id => {
              await makeDefault(await createClient(connection), id);
              setNote(`${registry?.name ?? 'It'} is now the default registry.`);
              onChanged();
            }),
        },
      ]
    : [];

  if (registry === undefined)
    return (
      <div className="flex min-w-0 flex-col items-start gap-xs" data-registry-gone="">
        <p className="m-0 text-cell text-muted">That registry is gone. Go back to the list and look again.</p>
        <Button type="button" onClick={onBack}>
          Back to registries
        </Button>
      </div>
    );

  return (
    <div className="flex min-w-0 flex-col gap-sm" data-registry-detail={registry.name}>
      <div>
        <Button type="button" variant="ghost" className="kt-btn--flush-start" onClick={onBack} data-registry-back="">
          Back to registries
        </Button>
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h4 className="m-0 flex min-w-0 flex-wrap items-center gap-x-xs break-words text-row font-semibold text-fg">
          {registry.name}
          {isDefault ? <DefaultBadge /> : null}
          {registry.visibility === 'public' ? (
            <span className="fy-info-chip" data-tone="accent" data-public-chip="">
              Public
            </span>
          ) : null}
        </h4>
        <p className="m-0 text-meta text-muted">
          {registrySummary(registry)} · signed as {registry.publisherName}
        </p>
        {registry.description === '' ? null : (
          <p className="m-0 whitespace-pre-wrap break-words text-cell text-muted">{registry.description}</p>
        )}
      </div>
      {failure === null ? null : failure.sharingOff ? (
        <SharingOffPanel connection={connection} createClient={createClient} />
      ) : (
        <FailureLine sentence={failure.sentence} />
      )}
      {note === null ? null : (
        <p className="m-0 flex items-start gap-2 break-words text-cell text-ok" role="status" data-registry-note="">
          <CircleCheck size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
          <MarkedText text={note} />
        </p>
      )}
      {editing ? (
        <RenameForm
          registry={registry}
          busy={busy}
          onCancel={() => setEditing(false)}
          onSave={change =>
            void act(async id => {
              await updateRegistry(await createClient(connection), id, change);
              setEditing(false);
              onChanged();
            })
          }
        />
      ) : (
        <div className="flex min-w-0 flex-wrap gap-xs">
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => setPicking(true)}
            data-registry-publish-skills=""
          >
            <PackagePlus size={16} aria-hidden="true" />
            Publish skills
          </Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => setEditing(true)} data-registry-rename="">
            Rename or describe
          </Button>
          <Button
            type="button"
            size="sm"
            busy={working === 'export'}
            busyLabel="Saving the file…"
            icon={<FileDown size={16} aria-hidden="true" />}
            disabled={busy}
            onClick={() =>
              void act(async id => {
                const file = await exportRegistry(await createClient(connection), id);
                const fileName = exportFileName(registry.name);
                saveFile(fileName, JSON.stringify(file));
                setNote(`Saved ${fileName}. ${EXPORT_NOTE}`);
              }, 'export')
            }
            data-registry-export=""
          >
            Export file
          </Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => setSharing(true)} data-registry-share="">
            <Share2 size={16} aria-hidden="true" />
            Share…
          </Button>
          <MakeSiteButton connection={connection} registry={registry} createClient={createClient} disabled={busy} />
          <PublicRegistryControl
            registry={registry}
            connection={connection}
            createClient={createClient}
            onChanged={onChanged}
          />
          {menu.length === 0 ? null : (
            <Button
              ref={moreRef}
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={`More for ${registry.name}`}
              aria-haspopup="menu"
              aria-expanded={anchor !== null}
              onClick={() => {
                const rect = moreRef.current?.getBoundingClientRect();
                setAnchor({ x: rect?.left ?? 0, y: (rect?.bottom ?? 0) + 4 });
              }}
              data-registry-more-menu=""
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
      <ul className="m-0 flex list-none flex-col gap-xs p-0" aria-label="Items" data-registry-items="">
        {registry.items.map(item => (
          <ItemRow
            key={item.itemId}
            item={item}
            busy={busy}
            confirming={typeof confirm === 'object' && confirm !== null && confirm.withdraw === item.itemId}
            onPublish={() => setPublishing(item)}
            onShare={() => setSharingItem(item)}
            onVersions={() => setVersionsOf(item)}
            onAskWithdraw={() => setConfirm({ withdraw: item.itemId })}
            onCancel={() => setConfirm(null)}
            onWithdraw={() =>
              void act(async id => {
                await withdrawRegistryItem(await createClient(connection), id, item.itemId);
                onChanged();
              })
            }
          />
        ))}
      </ul>
      {confirm === 'delete' ? (
        <section
          className="flex min-w-0 flex-col gap-xs rounded-panel border border-err-border bg-err-bg p-panel py-2 text-err"
          role="alertdialog"
          aria-label="Delete this registry"
          data-registry-delete-confirm=""
        >
          <p className="m-0 break-words text-cell font-semibold">Delete “{registry.name}”?</p>
          <p className="m-0 text-cell">
            The registry and its frozen copies are removed from this machine. People who already installed from it keep
            what they have. This cannot be undone.
          </p>
          <div className="flex flex-wrap gap-xs">
            <Button
              type="button"
              variant="danger"
              busy={working === 'delete'}
              busyLabel="Deleting…"
              disabled={busy}
              onClick={() =>
                void act(async id => {
                  await deleteRegistry(await createClient(connection), id);
                  onDeleted();
                }, 'delete')
              }
              data-registry-delete-yes=""
            >
              Delete registry
            </Button>
            <Button type="button" onClick={() => setConfirm(null)}>
              Keep it
            </Button>
          </div>
        </section>
      ) : (
        <div>
          <Button
            type="button"
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={() => setConfirm('delete')}
            data-registry-delete=""
          >
            <Trash2 size={16} aria-hidden="true" />
            Delete registry…
          </Button>
        </div>
      )}
      {menu.length === 0 ? null : (
        <ContextMenu
          open={anchor !== null}
          anchor={anchor ?? { x: 0, y: 0 }}
          ariaLabel={`More for ${registry.name}`}
          triggerRef={moreRef}
          onClose={() => setAnchor(null)}
          items={menu}
        />
      )}
      {picking ? (
        <PublishSkillsSheet
          connection={connection}
          registry={registry}
          createClient={createClient}
          onClose={() => setPicking(false)}
          onChanged={onChanged}
          {...(loadMachineSkills === undefined ? {} : { load: loadMachineSkills })}
        />
      ) : null}
      {sharing ? (
        <ShareChoiceSheet
          connection={connection}
          createClient={createClient}
          label={registry.name}
          registries={[registry]}
          allRegistries={registries}
          onClose={() => setSharing(false)}
          onChanged={onChanged}
        />
      ) : null}
      {sharingItem === null ? null : (
        <ShareChoiceSheet
          connection={connection}
          createClient={createClient}
          label={sharingItem.name}
          selection={{ itemId: sharingItem.itemId, version: sharingItem.current }}
          registries={[registry]}
          allRegistries={registries}
          onClose={() => setSharingItem(null)}
          onChanged={onChanged}
        />
      )}
      {publishing === null || publishing.source.kind === 'tool' ? null : (
        <AddToRegistrySheet
          connection={connection}
          createClient={createClient}
          source={
            publishing.source.kind === 'plugin'
              ? { kind: 'plugin', plugin: publishing.source.name }
              : publishing.source.kind === 'skill'
                ? { kind: 'skill', skill: publishing.source.path }
                : { kind: 'mcp', mcp: publishing.source.id }
          }
          label={publishing.name}
          publish={{ registryId: registry.id, itemId: publishing.itemId }}
          onClose={() => setPublishing(null)}
          onDone={onChanged}
        />
      )}
      {versionsOf === null ? null : (
        <VersionsSheet
          connection={connection}
          createClient={createClient}
          itemId={versionsOf.itemId}
          label={versionsOf.name}
          onClose={() => setVersionsOf(null)}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}

function RenameForm({
  registry,
  busy,
  onCancel,
  onSave,
}: {
  readonly registry: OwnedRegistry;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSave: (change: { name?: string; description?: string }) => void;
}) {
  const [name, setName] = useState(registry.name);
  const [description, setDescription] = useState(registry.description);
  const nameId = useId();
  const descriptionId = useId();
  const changed = name.trim() !== registry.name || description !== registry.description;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onSave({
      ...(name.trim() === registry.name ? {} : { name: name.trim() }),
      ...(description === registry.description ? {} : { description }),
    });
  };
  return (
    <form className="flex min-w-0 flex-col gap-sm" onSubmit={submit} data-registry-rename-form="">
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={nameId} className="text-meta font-semibold text-muted">
          Name
        </label>
        <input
          id={nameId}
          className="kt-input"
          value={name}
          maxLength={80}
          onChange={event => setName(event.target.value)}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={descriptionId} className="text-meta font-semibold text-muted">
          Description
        </label>
        <textarea
          id={descriptionId}
          className="kt-input"
          rows={3}
          value={description}
          maxLength={2000}
          onChange={event => setDescription(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-xs">
        <Button
          type="submit"
          variant="primary"
          disabled={busy || !changed || name.trim() === ''}
          data-registry-rename-save=""
        >
          Save
        </Button>
        <Button type="button" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ItemRow({
  item,
  busy,
  confirming,
  onPublish,
  onShare,
  onVersions,
  onAskWithdraw,
  onCancel,
  onWithdraw,
}: {
  readonly item: OwnedRegistryItem;
  readonly busy: boolean;
  readonly confirming: boolean;
  readonly onPublish: () => void;
  readonly onShare: () => void;
  readonly onVersions: () => void;
  readonly onAskWithdraw: () => void;
  readonly onCancel: () => void;
  readonly onWithdraw: () => void;
}) {
  const state = itemState(item);
  const withdrawn = item.withdrawnAt !== undefined;
  return (
    <li
      className={cn('kt-panel flex min-w-0 flex-col gap-xs p-control-x py-2', withdrawn && 'opacity-70')}
      data-registry-item={item.name}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-sm gap-y-xs">
        <span className="min-w-0 flex-1 break-all font-mono text-cell text-fg">{item.name}</span>
        <span className="text-meta text-faint">{registryItemKindLabel(item.kind)}</span>
        <span className="text-meta text-faint">Version {item.current}</span>
      </div>
      <p className="m-0 break-words text-meta text-muted">{item.summary}</p>
      {state === null ? null : (
        <p
          className={cn(
            'm-0 flex items-start gap-1 text-meta',
            state.tone === 'caution' ? 'text-warn' : state.tone === 'ok' ? 'text-ok' : 'text-muted',
          )}
          data-registry-item-state={state.label}
        >
          {state.tone === 'caution' ? <CircleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0" /> : null}
          <span className="break-words">
            {state.label}
            {state.detail === null ? '' : `: ${state.detail}`}
          </span>
        </p>
      )}
      <details className="text-meta text-muted">
        <summary className="content-center cursor-pointer select-none">
          {plural(item.versions.length, 'version')}
        </summary>
        <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
          {item.versions.map(version => (
            <li key={version.version} className="break-all" data-registry-version={version.version}>
              Version {version.version} · {shortDigest(version.digest)} · {formatBytes(version.size)}
            </li>
          ))}
        </ul>
      </details>
      {item.kind === 'tool' && !withdrawn ? (
        <div className="flex min-w-0 flex-col items-start gap-xs" data-registry-tool-update="">
          <p className="m-0 text-meta font-semibold text-fg">Publish update</p>
          <p className="m-0 text-meta text-muted">
            Prepare a new source file with your ferret, then run <code>fy registry add</code>.
          </p>
        </div>
      ) : state?.canPublish === true ? (
        <div className="flex min-w-0 flex-col items-start gap-xs">
          <p className="m-0 text-meta text-muted">{PUBLISH_COPY_NOTE}</p>
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={onPublish}
            data-registry-publish={item.name}
          >
            Source changed — Publish update
          </Button>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-wrap gap-xs" data-registry-item-actions="">
        {withdrawn || (item.kind !== 'skill' && item.kind !== 'mcp') ? null : (
          <Button type="button" size="sm" disabled={busy} onClick={onShare} data-registry-item-share={item.name}>
            <Share2 size={16} aria-hidden="true" />
            Share…
          </Button>
        )}

        {withdrawn ? null : (
          <Button type="button" size="sm" variant="ghost" onClick={onVersions} data-registry-versions={item.name}>
            Versions…
          </Button>
        )}

        {withdrawn || confirming ? null : (
          <Button type="button" size="sm" disabled={busy} onClick={onAskWithdraw} data-registry-withdraw={item.name}>
            Withdraw…
          </Button>
        )}
      </div>
      {withdrawn ? null : confirming ? (
        <div
          className="flex min-w-0 flex-col items-start gap-xs"
          role="alertdialog"
          aria-label={`Withdraw ${item.name}`}
        >
          <p className="m-0 break-words text-cell text-fg">
            Withdraw {item.name}? It is no longer offered. People who already have it keep it.
          </p>
          <div className="flex flex-wrap gap-xs">
            <Button type="button" variant="danger" disabled={busy} onClick={onWithdraw} data-registry-withdraw-yes="">
              Withdraw
            </Button>
            <Button type="button" onClick={onCancel}>
              Keep it
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

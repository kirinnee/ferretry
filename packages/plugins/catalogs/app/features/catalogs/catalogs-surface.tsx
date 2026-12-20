/**
 * Sharing › My catalogs: the catalogs this machine publishes, what is in each, and the acts on them.
 *
 * Calm and plain. The list shows names and counts; one catalog shows its items with their versions, says
 * when a source changed since it was frozen, and offers + Publish skills (the machine's skills, &B131 A3), Publish
 * update, Withdraw, Rename, Delete and Export file. Subscribing to someone else's catalog and installing from a file
 * are not here: they are Subscriptions', so the publisher's page and the store stay apart. Where this device may not use Sharing, the panel says so and how to turn it on, instead of
 * showing buttons that would fail.
 */

import type { OwnedCatalog, OwnedCatalogItem } from '../../../contract/wire/index.ts';
import { CircleAlert, CircleCheck, FileDown, MoreHorizontal, PackagePlus, Share2, Star, Trash2 } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { cn, Loading, readPress } from '@ferretry/app/ui';
import { catalogItemKindLabel } from '../../../contract/words.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { ContextMenu, type ContextMenuItem, type MenuAnchor } from '@ferretry/app/ui';
import { Button } from '@ferretry/app/ui';
import { downloadText, type SaveText } from '../../shell.ts';
import type { MachineSkillEntriesLoader } from '../../lib/machine-skills.ts';
import { AddToCatalogSheet } from './add-to-catalog-sheet.tsx';
import { FailureLine, SharingOffPanel } from './catalog-parts.tsx';
import { formatBytes, plural, shortDigest } from './catalog-review-model.ts';
import { MarkedText } from './catalog-review-view.tsx';
import {
  type CatalogClientFactory,
  type CatalogFeatures,
  deleteCatalog,
  exportCatalog,
  listCatalogs,
  makeDefault,
  readCatalogFeatures,
  updateCatalog,
  withdrawCatalogItem,
} from './catalogs-api.ts';
import {
  CATALOGS_INTRO,
  catalogSummary,
  EXPORT_NOTE,
  exportFileName,
  itemState,
  latestVersion,
  type OwnerRefusal,
  ownerRefusal,
  PUBLISH_COPY_NOTE,
  roleLabel,
} from './catalogs-model.ts';
import { PublishSkillsSheet } from './publish-skills-sheet.tsx';
import { ShareSheet } from './share-sheet.tsx';
import { VersionsSheet } from './versions-sheet.tsx';

export interface CatalogsSurfaceProps {
  readonly connection: DaemonConnection;
  readonly createClient?: CatalogClientFactory;
  readonly saveFile?: SaveText;
  /** Reads this machine's skills for + Publish skills. A seam for tests and the harness. */
  readonly loadMachineSkills?: MachineSkillEntriesLoader;
}

export type Read =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly catalogs: readonly OwnedCatalog[];
      /** The catalog one tap adds to, when the machine has made one. */
      readonly defaultCatalogId?: string;
      readonly features: CatalogFeatures;
    }
  | { readonly kind: 'failed'; readonly refusal: OwnerRefusal };

/** Reads the catalogs, again whenever `reload` is called. Only the detail view asks for `sourceState`. */
export function useCatalogs(
  connection: DaemonConnection,
  createClient: CatalogClientFactory,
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
        const list = await listCatalogs(client, { ...(sourceState ? { sourceState: true } : {}), press });
        const features = await readCatalogFeatures(client);
        if (live)
          setRead({
            kind: 'ready',
            catalogs: list.catalogs,
            features,
            ...(list.defaultCatalogId === undefined ? {} : { defaultCatalogId: list.defaultCatalogId }),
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

export function CatalogsSurface({
  connection,
  createClient: injected,
  saveFile = downloadText,
  loadMachineSkills,
}: CatalogsSurfaceProps) {
  const routed = useDaemonClient();
  const createClient: CatalogClientFactory = injected ?? routed;
  const [openId, setOpenId] = useState<string | null>(null);
  const detail = openId !== null;
  const { read, reload } = useCatalogs(connection, createClient, detail);

  return (
    <section className="flex min-w-0 flex-col gap-sm" aria-label="Catalogs" data-catalogs-surface="">
      <header className="flex min-w-0 flex-col gap-0.5">
        <h3 className="m-0 text-row font-semibold text-fg">Catalogs</h3>
        <p className="m-0 text-cell text-muted">{CATALOGS_INTRO}</p>
      </header>
      {read.kind === 'loading' ? (
        <Loading kind="page" label="Reading catalogs…" />
      ) : read.kind === 'failed' ? (
        read.refusal.sharingOff ? (
          <SharingOffPanel connection={connection} createClient={createClient} />
        ) : (
          <FailureLine sentence={read.refusal.sentence} again onAgain={reload} againLabel="Try again" />
        )
      ) : openId === null ? (
        <CatalogList catalogs={read.catalogs} defaultCatalogId={read.defaultCatalogId} onOpen={setOpenId} />
      ) : (
        <CatalogDetail
          connection={connection}
          createClient={createClient}
          catalog={read.catalogs.find(candidate => candidate.id === openId)}
          catalogs={read.catalogs}
          defaultCatalogId={read.defaultCatalogId}
          canMakeDefault={read.features.items}
          features={read.features}
          saveFile={saveFile}
          {...(loadMachineSkills === undefined ? {} : { loadMachineSkills })}
          onBack={() => setOpenId(null)}
          onChanged={reload}
          onDeleted={() => {
            setOpenId(null);
            reload();
          }}
        />
      )}
    </section>
  );
}

function DefaultBadge() {
  return (
    <span className="fy-info-chip" data-tone="accent" title="One tap on Add puts a skill here" data-catalog-default="">
      default
    </span>
  );
}

function CatalogList({
  catalogs,
  defaultCatalogId,
  onOpen,
}: {
  readonly catalogs: readonly OwnedCatalog[];
  readonly defaultCatalogId: string | undefined;
  readonly onOpen: (id: string) => void;
}) {
  if (catalogs.length === 0)
    return (
      <p className="m-0 text-cell text-muted" data-catalogs-empty="">
        You have no catalogs yet. Open a skill or an MCP server and press Add to catalog.
      </p>
    );
  return (
    <ul className="kt-groupcard m-0 list-none p-0" aria-label="Your catalogs" data-catalogs-list="">
      {catalogs.map(catalog => (
        <li key={catalog.id}>
          <button
            type="button"
            className="kt-grouprow"
            onClick={() => onOpen(catalog.id)}
            data-catalog-open={catalog.name}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 flex-wrap items-center gap-x-xs">
                <span className="break-words text-ui font-semibold text-fg">{catalog.name}</span>
                {roleLabel(catalog, defaultCatalogId) === null ? null : <DefaultBadge />}
              </span>
              <span className="text-meta leading-tight text-muted">{catalogSummary(catalog)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function CatalogDetail({
  connection,
  createClient,
  catalog,
  catalogs,
  defaultCatalogId,
  canMakeDefault,
  features,
  saveFile,
  loadMachineSkills,
  onBack,
  onChanged,
  onDeleted,
}: {
  readonly connection: DaemonConnection;
  readonly createClient: CatalogClientFactory;
  readonly catalog: OwnedCatalog | undefined;
  readonly catalogs: readonly OwnedCatalog[];
  readonly defaultCatalogId: string | undefined;
  readonly canMakeDefault: boolean;
  readonly features: CatalogFeatures;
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
  const [publishing, setPublishing] = useState<OwnedCatalogItem | null>(null);
  const [versionsOf, setVersionsOf] = useState<OwnedCatalogItem | null>(null);
  const [sharing, setSharing] = useState(false);
  const [picking, setPicking] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);

  const act = async (work: (catalogId: string) => Promise<void>, what?: 'export' | 'delete'): Promise<void> => {
    if (catalog === undefined) return;
    setBusy(true);
    setWorking(what ?? null);
    setFailure(null);
    setNote(null);
    try {
      await work(catalog.id);
    } catch (error) {
      setFailure(ownerRefusal(error));
    } finally {
      setBusy(false);
      setWorking(null);
      setConfirm(null);
    }
  };

  const isDefault = catalog !== undefined && roleLabel(catalog, defaultCatalogId) !== null;
  const menu: ContextMenuItem[] =
    canMakeDefault && !isDefault
      ? [
          {
            key: 'make-default',
            label: 'Make default',
            hint: 'One tap on Publish puts a skill here.',
            icon: <Star size={16} aria-hidden="true" />,
            onSelect: () =>
              void act(async id => {
                await makeDefault(await createClient(connection), id);
                setNote(`${catalog?.name ?? 'It'} is now the default catalog.`);
                onChanged();
              }),
          },
        ]
      : [];

  if (catalog === undefined)
    return (
      <div className="flex min-w-0 flex-col items-start gap-xs" data-catalog-gone="">
        <p className="m-0 text-cell text-muted">That catalog is gone. Go back to the list and look again.</p>
        <Button type="button" onClick={onBack}>
          Back to catalogs
        </Button>
      </div>
    );

  return (
    <div className="flex min-w-0 flex-col gap-sm" data-catalog-detail={catalog.name}>
      <div>
        <Button type="button" variant="ghost" className="kt-btn--flush-start" onClick={onBack} data-catalog-back="">
          Back to catalogs
        </Button>
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h4 className="m-0 flex min-w-0 flex-wrap items-center gap-x-xs break-words text-row font-semibold text-fg">
          {catalog.name}
          {isDefault ? <DefaultBadge /> : null}
        </h4>
        <p className="m-0 text-meta text-muted">
          {catalogSummary(catalog)} · signed as {catalog.publisherName}
        </p>
        {catalog.description === '' ? null : (
          <p className="m-0 whitespace-pre-wrap break-words text-cell text-muted">{catalog.description}</p>
        )}
      </div>
      {failure === null ? null : failure.sharingOff ? (
        <SharingOffPanel connection={connection} createClient={createClient} />
      ) : (
        <FailureLine sentence={failure.sentence} />
      )}
      {note === null ? null : (
        <p className="m-0 flex items-start gap-2 break-words text-cell text-ok" role="status" data-catalog-note="">
          <CircleCheck size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
          <MarkedText text={note} />
        </p>
      )}
      {editing ? (
        <RenameForm
          catalog={catalog}
          busy={busy}
          onCancel={() => setEditing(false)}
          onSave={change =>
            void act(async id => {
              await updateCatalog(await createClient(connection), id, change);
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
            data-catalog-publish-skills=""
          >
            <PackagePlus size={16} aria-hidden="true" />
            Publish skills
          </Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => setEditing(true)} data-catalog-rename="">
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
                const file = await exportCatalog(await createClient(connection), id);
                const fileName = exportFileName(catalog.name);
                saveFile(fileName, JSON.stringify(file));
                setNote(`Saved ${fileName}. ${EXPORT_NOTE}`);
              }, 'export')
            }
            data-catalog-export=""
          >
            Export file
          </Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => setSharing(true)} data-catalog-share="">
            <Share2 size={16} aria-hidden="true" />
            Invite people…
          </Button>
          {menu.length === 0 ? null : (
            <Button
              ref={moreRef}
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={`More for ${catalog.name}`}
              aria-haspopup="menu"
              aria-expanded={anchor !== null}
              onClick={() => {
                const rect = moreRef.current?.getBoundingClientRect();
                setAnchor({ x: rect?.left ?? 0, y: (rect?.bottom ?? 0) + 4 });
              }}
              data-catalog-more-menu=""
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
      <ul className="m-0 flex list-none flex-col gap-xs p-0" aria-label="Items" data-catalog-items="">
        {catalog.items.map(item => (
          <ItemRow
            key={item.itemId}
            item={item}
            busy={busy}
            confirming={typeof confirm === 'object' && confirm !== null && confirm.withdraw === item.itemId}
            onPublish={() => setPublishing(item)}
            onVersions={features.versions ? () => setVersionsOf(item) : undefined}
            onAskWithdraw={() => setConfirm({ withdraw: item.itemId })}
            onCancel={() => setConfirm(null)}
            onWithdraw={() =>
              void act(async id => {
                await withdrawCatalogItem(await createClient(connection), id, item.itemId);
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
          aria-label="Delete this catalog"
          data-catalog-delete-confirm=""
        >
          <p className="m-0 break-words text-cell font-semibold">Delete “{catalog.name}”?</p>
          <p className="m-0 text-cell">
            The catalog and its frozen copies are removed from this machine. People who already installed from it keep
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
                  await deleteCatalog(await createClient(connection), id);
                  onDeleted();
                }, 'delete')
              }
              data-catalog-delete-yes=""
            >
              Delete catalog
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
            data-catalog-delete=""
          >
            <Trash2 size={16} aria-hidden="true" />
            Delete catalog…
          </Button>
        </div>
      )}
      {menu.length === 0 ? null : (
        <ContextMenu
          open={anchor !== null}
          anchor={anchor ?? { x: 0, y: 0 }}
          ariaLabel={`More for ${catalog.name}`}
          triggerRef={moreRef}
          onClose={() => setAnchor(null)}
          items={menu}
        />
      )}
      {picking ? (
        <PublishSkillsSheet
          connection={connection}
          catalog={catalog}
          createClient={createClient}
          onClose={() => setPicking(false)}
          onChanged={onChanged}
          {...(loadMachineSkills === undefined ? {} : { load: loadMachineSkills })}
        />
      ) : null}
      {sharing ? (
        <ShareSheet
          connection={connection}
          createClient={createClient}
          catalog={catalog}
          catalogs={catalogs}
          onClose={() => setSharing(false)}
        />
      ) : null}
      {publishing === null ? null : (
        <AddToCatalogSheet
          connection={connection}
          createClient={createClient}
          source={
            publishing.source.kind === 'skill'
              ? { kind: 'skill', skill: publishing.source.path }
              : { kind: 'mcp', mcp: publishing.source.id }
          }
          label={publishing.name}
          publish={{ catalogId: catalog.id, itemId: publishing.itemId }}
          versionTools={{ changes: features.versions, makeCurrent: features.versions2 }}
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
          canWrite={features.versions2}
          onClose={() => setVersionsOf(null)}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}

function RenameForm({
  catalog,
  busy,
  onCancel,
  onSave,
}: {
  readonly catalog: OwnedCatalog;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSave: (change: { name?: string; description?: string }) => void;
}) {
  const [name, setName] = useState(catalog.name);
  const [description, setDescription] = useState(catalog.description);
  const nameId = useId();
  const descriptionId = useId();
  const changed = name.trim() !== catalog.name || description !== catalog.description;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onSave({
      ...(name.trim() === catalog.name ? {} : { name: name.trim() }),
      ...(description === catalog.description ? {} : { description }),
    });
  };
  return (
    <form className="flex min-w-0 flex-col gap-sm" onSubmit={submit} data-catalog-rename-form="">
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
          data-catalog-rename-save=""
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
  onVersions,
  onAskWithdraw,
  onCancel,
  onWithdraw,
}: {
  readonly item: OwnedCatalogItem;
  readonly busy: boolean;
  readonly confirming: boolean;
  readonly onPublish: () => void;
  /** Present only when the machine advertises versions. */
  readonly onVersions: (() => void) | undefined;
  readonly onAskWithdraw: () => void;
  readonly onCancel: () => void;
  readonly onWithdraw: () => void;
}) {
  const state = itemState(item);
  const withdrawn = item.withdrawnAt !== undefined;
  return (
    <li
      className={cn('kt-panel flex min-w-0 flex-col gap-xs p-control-x py-2', withdrawn && 'opacity-70')}
      data-catalog-item={item.name}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-sm gap-y-xs">
        <span className="min-w-0 flex-1 break-all font-mono text-cell text-fg">{item.name}</span>
        <span className="fy-info-chip" data-tone="muted">
          {catalogItemKindLabel(item.kind)}
        </span>
        <span className="text-meta text-faint">Version {latestVersion(item)}</span>
      </div>
      <p className="m-0 break-words text-meta text-muted">{item.summary}</p>
      {state === null ? null : (
        <p
          className={cn(
            'm-0 flex items-start gap-1 text-meta',
            state.tone === 'caution' ? 'text-warn' : state.tone === 'ok' ? 'text-ok' : 'text-muted',
          )}
          data-catalog-item-state={state.label}
        >
          {state.tone === 'caution' ? <CircleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0" /> : null}
          <span className="break-words">
            {state.label}
            {state.detail === null ? '' : `: ${state.detail}`}
          </span>
        </p>
      )}
      <details className="text-meta text-muted">
        <summary className="cursor-pointer select-none">{plural(item.versions.length, 'version')}</summary>
        <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
          {item.versions.map(version => (
            <li key={version.version} className="break-all" data-catalog-version={version.version}>
              Version {version.version} · {shortDigest(version.digest)} · {formatBytes(version.size)}
            </li>
          ))}
        </ul>
      </details>
      {state?.canPublish === true ? (
        <div className="flex min-w-0 flex-col items-start gap-xs">
          <p className="m-0 text-meta text-muted">{PUBLISH_COPY_NOTE}</p>
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={onPublish}
            data-catalog-publish={item.name}
          >
            Source changed — Publish update
          </Button>
        </div>
      ) : null}
      {onVersions === undefined || withdrawn ? null : (
        <div>
          <Button type="button" size="sm" variant="ghost" onClick={onVersions} data-catalog-versions={item.name}>
            Versions…
          </Button>
        </div>
      )}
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
            <Button type="button" variant="danger" disabled={busy} onClick={onWithdraw} data-catalog-withdraw-yes="">
              Withdraw
            </Button>
            <Button type="button" onClick={onCancel}>
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button type="button" size="sm" disabled={busy} onClick={onAskWithdraw} data-catalog-withdraw={item.name}>
            Withdraw…
          </Button>
        </div>
      )}
    </li>
  );
}

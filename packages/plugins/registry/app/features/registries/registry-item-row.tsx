/**
 * One ACTIVE skill or MCP server as a compact row: what this session can use, and where it came from.
 *
 * The context rail's Skills and MCP lists and the session Skills surface all draw THIS row, so an item
 * reads and behaves the same wherever it is listed: its name (tapping it inserts the invocation), where it
 * came from (a scope chip, and "from Ines · v2" for what a registry install wrote), the version when one of
 * this machine's registries holds it, and one line of description.
 *
 * NOTHING ON THE ROW PUBLISHES (docs/registry.md, &B131): a list of what a session can use is not a shop,
 * so there is no Share and no Add beside the name. The one control is **⋯**, which holds, in order:
 * - **Open** the item's file or detail;
 * - **Publish in ‹default registry›** (one tap, with Undo) and **Publish in another registry…** — only for what
 *   this machine could share, never for what someone else's registry wrote here;
 * - **Share…** offers a frozen download copy or an existing registry invitation for the owner's own items;
 * - **Uninstall**, only for what a registry install wrote. The daemon removes exactly the files that install
 *   recorded and refuses one changed since, so a skill somebody wrote by hand never gets the item at all.
 * Sharing a registry with people, and its versions, live in Sharing › My registries.
 */

import type { RegistryInstall, RegistryItemSource } from '../../../contract/wire/index.ts';
import { revealHidden } from '../../../contract/wire/index.ts';
import { Eye, MoreHorizontal, PackagePlus, Share2, Trash2 } from 'lucide-react';
import type { SharedItemPreview } from '../../../contract/wire/index.ts';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { cn } from '@ferretry/app/ui';
import { ContextMenu, type ContextMenuItem, type MenuAnchor } from '@ferretry/app/ui';
import { Button } from '@ferretry/app/ui';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { AddToRegistrySheet, type AddToRegistrySheetProps } from './add-to-registry-sheet.tsx';
import { RegistryAddToast, type RegistryToast } from './registry-add-toast.tsx';
import { removeRegistryInstall } from './registry-installs-api.ts';
import { WithdrawnBanner } from './withdrawn-banner.tsx';
import { installIsAt, installRefusal, installsFor, REMOVE_NOTE, type SkillLocation } from './registry-install-model.ts';
import { FailureLine } from './registry-parts.tsx';
import type { RegistryRowsHost, RegistryRowsRead } from './registry-row-tools.tsx';
import { canAdd, ownedMatches, removeLabel, rowChips, sharedItemFor } from './registry-row-model.ts';
import { listSharedItems, quickAdd, undoQuickAdd } from './registries-api.ts';
import { ShareChoiceSheet } from './share-choice-sheet.tsx';
import {
  ADDED_TOAST_MS,
  addedSentence,
  alreadySentence,
  defaultRegistryName,
  defaultRegistryOf,
  listedLive,
  NOTE_TOAST_MS,
  ownerRefusal,
  publishDestination,
  quickAddOutcome,
  reviewSentence,
  undoneSentence,
} from './registries-model.ts';

interface RowScope {
  readonly label: string;
  readonly title: string;
  readonly tone: 'accent' | 'muted';
}

export interface RegistryItemRowProps {
  /** Without a host the row is the plain compact row: no Publish, no Uninstall, no version. */
  readonly host?: RegistryRowsHost;
  /** What the host's lists said. Required with a host. */
  readonly read?: RegistryRowsRead;
  readonly kind: 'skill' | 'mcp';
  /** The skill or server name, which installs are matched by. */
  readonly itemName: string;
  /**
   * Which copy this row is, when one machine can hold several of the name (a runtime's and a project's): only an install
   * that wrote THAT copy is the row's, so its chip, Uninstall and the loss of Publish follow it alone. Without it, a row
   * is every install of its kind and name.
   */
  readonly location?: SkillLocation;
  /** What the row shows in mono: the invocation, or the server's name. */
  readonly label: string;
  /** What Publish points at, and what a registry's items are matched against. */
  readonly source: RegistryItemSource;
  /** Required unless `controls`: the row's own scope chip. */
  readonly scope?: RowScope;
  /**
   * The host already draws the name, scope and description (Skills' row does): draw only what registries add — the
   * "v3" / "from Ines · v2" chip and the ⋯ — to sit at the end of the host's line.
   */
  readonly controls?: boolean;
  /** One line under the name. The whole text is the row's tooltip. */
  readonly description?: string;
  /** "Overridden by a Project skill": a quiet line under the description. */
  readonly note?: string;
  /** Tapping the name. Without it the name is plain text. */
  readonly onUse?: () => void;
  /** The ⋯ item that opens the item's file or detail, and what it is called. */
  readonly onOpen?: () => void;
  readonly openLabel?: string;
  readonly dimmed?: boolean;
  /** Rendered under the row's line: an MCP server's status and its Check and Sign in. */
  readonly children?: ReactNode;
}

/** What the add sheet opens with when one tap did not finish the job. */
type SheetStart = Pick<AddToRegistrySheetProps, 'notice' | 'existing'> & { readonly initial?: SharedItemPreview };

/** A toast and what Undo needs; `key` restarts the countdown for a new one. */
type ToastState = RegistryToast & { readonly key: number };

export function RegistryItemRow({
  host,
  read,
  kind,
  itemName,
  location,
  label,
  source,
  scope,
  controls = false,
  description,
  note,
  onUse,
  onOpen,
  openLabel = 'Open SKILL.md',
  dimmed = false,
  children,
}: RegistryItemRowProps) {
  const routed = useDaemonClient();
  const createClient = host?.createClient ?? routed;
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const [adding, setAdding] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const tapLock = useRef(false);
  const toastKey = useRef(0);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [sheetStart, setSheetStart] = useState<SheetStart>({});

  const installs =
    read === undefined
      ? []
      : installsFor(read.installs, kind, itemName).filter(
          install => location === undefined || installIsAt(install, location),
        );
  const matches = read === undefined ? [] : ownedMatches(read.registries, source);
  const chips = rowChips(installs, matches);
  const addable = host !== undefined && canAdd(installs);
  const defaultRegistry = read === undefined ? undefined : defaultRegistryOf(read.registries, read.defaultRegistryId);

  const showToast = useCallback((next: RegistryToast): void => {
    toastKey.current += 1;
    setToast({ ...next, key: toastKey.current });
  }, []);
  const dismissToast = useCallback(() => setToast(null), []);

  const openSheet = (start: SheetStart): void => {
    setSheetStart(start);
    setAdding(true);
  };

  const undo = async (token: string, registryName: string): Promise<void> => {
    if (host === undefined) return;
    setToast(current => (current === null ? null : { ...current, undoing: true }));
    try {
      const undone = await undoQuickAdd(await createClient(host.connection), token);
      showToast({ sentence: undoneSentence(undone, registryName), lifetimeMs: NOTE_TOAST_MS });
    } catch (error) {
      showToast({ sentence: ownerRefusal(error).sentence, lifetimeMs: NOTE_TOAST_MS });
    }
    read?.reload();
  };

  const tapAdd = async (): Promise<void> => {
    if (host === undefined || tapLock.current) return;
    tapLock.current = true;
    setFailure(null);
    setToast(null);
    try {
      const answer = await quickAdd(await createClient(host.connection), { source });
      const outcome = quickAddOutcome(answer, read?.registries ?? []);
      if (outcome.kind === 'added') {
        const { registryName, token } = outcome;
        showToast({
          sentence: addedSentence(registryName),
          lifetimeMs: ADDED_TOAST_MS,
          onUndo: () => void undo(token, registryName),
        });
        read?.reload();
      } else if (outcome.kind === 'already')
        showToast({ sentence: alreadySentence(outcome.registryName), lifetimeMs: NOTE_TOAST_MS });
      else
        openSheet({
          notice: reviewSentence(outcome.reasons),
          ...(outcome.preview === undefined ? {} : { initial: outcome.preview }),
        });
    } catch (error) {
      openSheet({ notice: ownerRefusal(error).sentence });
    } finally {
      tapLock.current = false;
    }
  };

  const addAnother = async (): Promise<void> => {
    if (host === undefined) return;
    setFailure(null);
    try {
      const list = await listSharedItems(await createClient(host.connection));
      const item = sharedItemFor(list.items, source);
      openSheet(
        item === undefined
          ? {}
          : { existing: { itemId: item.itemId, version: item.current, listedIn: listedLive(item) } },
      );
    } catch (error) {
      setFailure(ownerRefusal(error).sentence);
    }
  };

  const remove = async (install: RegistryInstall): Promise<void> => {
    if (host === undefined) return;
    setBusy(true);
    setFailure(null);
    try {
      const removed = await removeRegistryInstall(
        await createClient(host.connection),
        install.target.scope,
        install.installId,
      );
      if (removed.notes?.length) showToast({ sentence: removed.notes.join(' '), lifetimeMs: NOTE_TOAST_MS });
      setRemoving(null);
      read?.reload();
    } catch (error) {
      setFailure(installRefusal(error).sentence);
    } finally {
      setBusy(false);
    }
  };

  const publishIcon = <PackagePlus size={16} aria-hidden="true" />;
  const items: ContextMenuItem[] = [];
  if (onOpen !== undefined)
    items.push({ key: 'open', label: openLabel, icon: <Eye size={16} aria-hidden="true" />, onSelect: onOpen });
  // One tap names where it lands; "another registry" appears once a registry here already holds the item.
  if (addable)
    items.push({
      key: 'publish',
      label: publishDestination(defaultRegistry, host?.connection.daemonName),
      icon: publishIcon,
      onSelect: () => void tapAdd(),
    });
  if (addable && matches.length > 0)
    items.push({
      key: 'publish-another',
      label: 'Publish in another registry…',
      icon: publishIcon,
      onSelect: () => void addAnother(),
    });
  if (addable)
    items.push({
      key: 'share',
      label: 'Share…',
      icon: <Share2 size={16} aria-hidden="true" />,
      onSelect: () => setSharing(true),
    });
  for (const install of installs)
    items.push({
      key: `uninstall-${install.installId}`,
      label: removeLabel(install, installs.length > 1),
      icon: <Trash2 size={16} aria-hidden="true" />,
      danger: true,
      separatorBefore: items.length > 0,
      onSelect: () => {
        setFailure(null);
        setRemoving(install.installId);
      },
    });

  const openMenu = (): void => {
    const rect = moreRef.current?.getBoundingClientRect();
    setAnchor({ x: rect?.left ?? 0, y: (rect?.bottom ?? 0) + 4 });
  };

  const nameClass = 'flex min-w-0 flex-col items-start gap-0.5 rounded-control px-xs py-xs text-left';
  const chipNodes = (
    <>
      {chips.version === null ? null : (
        <span className="fy-info-chip" data-tone="muted" data-row-version="">
          {chips.version}
        </span>
      )}
      {chips.from === null ? null : (
        <span className="fy-info-chip" data-tone="accent" title={chips.from.title} data-row-from="">
          {chips.from.text}
        </span>
      )}
    </>
  );
  const nameBlock = (
    <>
      <span className="flex max-w-full min-w-0 flex-wrap items-center gap-x-xs gap-y-0.5">
        <span className="min-w-0 truncate font-mono text-cell text-fg" data-row-label="">
          {label}
        </span>
        {scope === undefined ? null : (
          <span className="fy-info-chip" data-tone={scope.tone} title={scope.title} data-row-scope="">
            {scope.label}
          </span>
        )}
        {chipNodes}
      </span>
      {description === undefined ? null : (
        <span className="block max-w-full truncate text-meta text-muted" title={description} data-row-description="">
          {description}
        </span>
      )}
      {note === undefined ? null : (
        <span className="text-meta text-faint" data-row-note="">
          {note}
        </span>
      )}
    </>
  );

  return (
    <div className="flex min-w-0 flex-col" data-registry-item-row={itemName} data-registry-item-kind={kind}>
      <div
        className={cn(
          'flex min-w-0 flex-wrap gap-x-xs gap-y-0',
          controls ? 'items-center' : 'items-start',
          dimmed && 'opacity-70',
        )}
      >
        {controls ? (
          chipNodes
        ) : onUse === undefined ? (
          <div className={cn(nameClass, 'min-h-row min-w-[8rem] flex-1')}>{nameBlock}</div>
        ) : (
          <button
            type="button"
            className={cn(nameClass, 'min-h-row min-w-[8rem] flex-1 hover:bg-surface-2 focus-visible:bg-surface-2')}
            aria-label={`Use ${label} in chat`}
            onClick={onUse}
            data-row-use={itemName}
          >
            {nameBlock}
          </button>
        )}
        {items.length === 0 ? null : (
          <div className="ml-auto flex shrink-0 items-center gap-1" data-row-controls="">
            <Button
              ref={moreRef}
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-[44px] min-w-[44px]"
              aria-label={`More for ${label}`}
              aria-haspopup="menu"
              aria-expanded={anchor !== null}
              onClick={openMenu}
              data-row-more=""
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
      {children}
      {installs.map(install =>
        install.withdrawn === true && removing !== install.installId ? (
          <WithdrawnBanner
            key={`withdrawn-${install.installId}`}
            name={itemName}
            parked={install.codePlugin === true}
            onRemove={() => {
              setFailure(null);
              setRemoving(install.installId);
            }}
          />
        ) : null,
      )}
      {installs.map(install =>
        removing === install.installId ? (
          <div
            key={install.installId}
            className="mx-xs mb-xs flex min-w-0 flex-col gap-xs rounded-panel border border-warn-border bg-warn-bg p-panel py-2 text-warn"
            data-registry-remove-confirm=""
          >
            <p className="m-0 break-words text-cell font-semibold">
              Uninstall {revealHidden(itemName)} from {install.destination}?
            </p>
            <p className="m-0 text-cell">{REMOVE_NOTE}</p>
            <div className="flex flex-wrap gap-xs">
              <Button
                type="button"
                size="sm"
                variant="danger"
                busy={busy}
                busyLabel="Uninstalling…"
                onClick={() => void remove(install)}
                data-registry-remove-yes=""
              >
                Uninstall it
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setRemoving(null)}
                data-registry-remove-no=""
              >
                Keep it
              </Button>
            </div>
          </div>
        ) : null,
      )}
      {failure === null ? null : (
        <div className="px-xs pb-xs">
          <FailureLine sentence={failure} />
        </div>
      )}
      {items.length === 0 ? null : (
        <ContextMenu
          open={anchor !== null}
          anchor={anchor ?? { x: 0, y: 0 }}
          ariaLabel={`More for ${label}`}
          triggerRef={moreRef}
          onClose={() => setAnchor(null)}
          items={items}
        />
      )}
      {host === undefined || !adding ? null : (
        <AddToRegistrySheet
          connection={host.connection}
          source={source}
          label={itemName}
          onClose={() => setAdding(false)}
          onDone={() => read?.reload()}
          {...sheetStart}
          {...(addable && defaultRegistry !== undefined ? { preferRegistryId: defaultRegistry.id } : {})}
          {...(addable && defaultRegistry === undefined
            ? { suggestNewName: defaultRegistryName(host.connection.daemonName), asDefault: true }
            : {})}
          {...(host.createClient === undefined ? {} : { createClient: host.createClient })}
        />
      )}
      {toast === null ? null : <RegistryAddToast key={toast.key} toast={toast} onDismiss={dismissToast} />}
      {host === undefined || !sharing ? null : (
        <ShareChoiceSheet
          connection={host.connection}
          createClient={createClient}
          label={itemName}
          selection={{ source }}
          registries={matches.map(match => match.registry)}
          allRegistries={read?.registries}
          onClose={() => setSharing(false)}
          onChanged={() => read?.reload()}
        />
      )}
    </div>
  );
}

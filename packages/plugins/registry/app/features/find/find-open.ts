/**
 * From an engine's open target to the EXISTING review sheet's input. Nothing installs here: this only fetches and
 * verifies the item the way "Add skills" does, and hands it to `SharedItemSheet`, which owns the review and the passkey.
 */

import type { RelayCrypto } from '@ferretry/app';
import type { RegistryFindOpen, RegistryFindOpened } from '../../../contract/index.ts';
import type { PublicInstallStart } from '../registries/public-install-sheet.tsx';
import type { SharedRegistryFile } from '../../../contract/wire/index.ts';
import { openRegistryFile } from '../registries/registry-install-model.ts';
import type { SharedController } from '../shared/shared-controller.ts';
import type { OpenedSharedItem } from '../shared/shared-item-sheet.tsx';
import { CANNOT_REVIEW } from './find-model.ts';
import { publicRegistries } from '../../lib/public-registries.ts';
import type { PublicRegistryController } from '../public/public-registry.ts';

export type SharedPort = Pick<SharedController, 'list' | 'browse' | 'savedBrowse' | 'openItem'>;

export type Opening =
  | { readonly kind: 'sheet'; readonly shown: OpenedSharedItem; readonly publisherLabel: string }
  | { readonly kind: 'public'; readonly start: PublicInstallStart }
  | { readonly kind: 'sentence'; readonly sentence: string };

export const REGISTRY_NOT_JOINED = 'This browser has not joined that registry, so it cannot be reviewed here.';
export const REGISTRY_LOCKED = 'That registry is locked. Open Sharing › Subscriptions to unlock it, then try again.';
export const REGISTRY_NO_LONGER_LISTS = 'That registry no longer lists this item.';

export async function openSharedItem(
  members: SharedPort,
  target: Extract<RegistryFindOpen, { sheet: 'shared-item' }>,
  guests: Pick<PublicRegistryController, 'list' | 'browse' | 'openItem'> = publicRegistries(),
): Promise<Opening> {
  const guest = (await guests.list().catch(() => [])).find(
    sub => sub.daemonId === target.publisher && sub.registryId === target.registryId,
  );
  const guestOr = async (fallback: Opening): Promise<Opening> => {
    if (guest === undefined) return fallback;
    const browsed = await guests.browse(guest);
    if (browsed.kind !== 'ok') return { kind: 'sentence', sentence: 'This registry is not available.' };
    const entry = browsed.value.manifest?.items.find(item => item.itemId === target.itemId);
    if (entry === undefined) return { kind: 'sentence', sentence: REGISTRY_NO_LONGER_LISTS };
    const opened = await guests.openItem(guest, browsed.value, entry);
    return opened.kind === 'ok'
      ? { kind: 'sheet', shown: opened.value, publisherLabel: guest.ownLabel }
      : { kind: 'sentence', sentence: 'This registry is not available.' };
  };
  const subscription = (await members.list()).find(sub => sub.daemonId === target.publisher);
  if (subscription === undefined) return guestOr({ kind: 'sentence', sentence: REGISTRY_NOT_JOINED });
  const browsed = await members.browse(subscription);
  if (browsed.kind === 'refused') return guestOr({ kind: 'sentence', sentence: REGISTRY_LOCKED });
  if (browsed.kind === 'failed') return guestOr({ kind: 'sentence', sentence: browsed.problem.sentence });
  const view = browsed.value.registries.find(registry => registry.registryId === target.registryId);
  const entry = view?.manifest?.items.find(candidate => candidate.itemId === target.itemId);
  if (view === undefined || entry === undefined)
    return guestOr({ kind: 'sentence', sentence: REGISTRY_NO_LONGER_LISTS });
  const opened = await members.openItem(subscription, view, entry);
  if (opened.kind === 'refused') return guestOr({ kind: 'sentence', sentence: REGISTRY_LOCKED });
  if (opened.kind === 'failed') return guestOr({ kind: 'sentence', sentence: opened.problem.sentence });
  return { kind: 'sheet', shown: opened.value, publisherLabel: subscription.ownLabel };
}

/** Nothing to open: the engine named no target this app knows. */
export const nothingToOpen = (): Opening => ({ kind: 'sentence', sentence: CANNOT_REVIEW });

export function openPublicFindItem(opened: RegistryFindOpened): Opening {
  const target = opened.open;
  if (target?.sheet !== 'public-item') return nothingToOpen();
  if (opened.item.version === undefined)
    return { kind: 'sentence', sentence: 'This listing has no exact version to review. Read the list again.' };
  return {
    kind: 'public',
    start: {
      locator: { type: 'list', list: target.list, key: target.key, version: opened.item.version },
      name: opened.item.name,
      kind: opened.item.kind,
    },
  };
}

/** What an item this machine publishes is opened from: its own signed registry file, cut down to that one item. */
export type OwnRegistryExport = (registryId: string, itemId: string) => Promise<SharedRegistryFile>;

const OWN_ITEM_NOT_LISTED = 'Your registry no longer lists this item.';

/**
 * An item of a registry THIS machine publishes. It takes the owner's own way in, the one "Install from a file" takes: the
 * machine signs the registry's file (its governed export), the file is checked as any file is (signature, every item,
 * the link between them), and the item opens in the same review sheet with every gate it has there. No membership is
 * needed, because the publisher is this machine and nobody is joined to oneself.
 */
export async function openOwnItem(
  exportOwn: OwnRegistryExport,
  crypto: RelayCrypto,
  target: Extract<RegistryFindOpen, { sheet: 'shared-item' }>,
  publisherLabel: string,
): Promise<Opening> {
  const file = await exportOwn(target.registryId, target.itemId);
  const read = await openRegistryFile(JSON.stringify(file), crypto);
  if (!read.ok) return { kind: 'sentence', sentence: read.sentence };
  const { manifest } = read.opened;
  const entry = manifest.items.find(candidate => candidate.itemId === target.itemId);
  const item = read.opened.file.items.find(candidate => candidate.itemId === target.itemId);
  if (entry === undefined || item === undefined || manifest.registryId !== target.registryId)
    return { kind: 'sentence', sentence: OWN_ITEM_NOT_LISTED };
  return { kind: 'sheet', shown: { item, entry, opened: read.opened }, publisherLabel };
}

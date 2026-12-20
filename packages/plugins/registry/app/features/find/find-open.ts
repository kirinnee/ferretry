/**
 * From an engine's open target to the EXISTING review sheet's input. Nothing installs here: this only fetches and
 * verifies the item the way "Add skills" does, and hands it to `SharedItemSheet`, which owns the review and the passkey.
 */

import type { SharedController } from '../shared/shared-controller.ts';
import type { OpenedSharedItem } from '../shared/shared-item-sheet.tsx';
import type { RegistryFindOpen } from '../../../contract/index.ts';
import { CANNOT_REVIEW } from './find-model.ts';

export type SharedPort = Pick<SharedController, 'list' | 'browse' | 'openItem'>;

export type Opening =
  | { readonly kind: 'sheet'; readonly shown: OpenedSharedItem; readonly publisherLabel: string }
  | { readonly kind: 'sentence'; readonly sentence: string };

export const REGISTRY_NOT_JOINED = 'This browser has not joined that registry, so it cannot be reviewed here.';
export const REGISTRY_LOCKED = 'That registry is locked. Open Sharing › Subscriptions to unlock it, then try again.';
export const REGISTRY_NO_LONGER_LISTS = 'That registry no longer lists this item.';

export async function openSharedItem(
  members: SharedPort,
  target: Extract<RegistryFindOpen, { sheet: 'shared-item' }>,
): Promise<Opening> {
  const subscription = (await members.list()).find(sub => sub.daemonId === target.publisher);
  if (subscription === undefined) return { kind: 'sentence', sentence: REGISTRY_NOT_JOINED };
  const browsed = await members.browse(subscription);
  if (browsed.kind === 'refused') return { kind: 'sentence', sentence: REGISTRY_LOCKED };
  if (browsed.kind === 'failed') return { kind: 'sentence', sentence: browsed.problem.sentence };
  const view = browsed.value.registries.find(registry => registry.registryId === target.registryId);
  const entry = view?.manifest?.items.find(candidate => candidate.itemId === target.itemId);
  if (view === undefined || entry === undefined) return { kind: 'sentence', sentence: REGISTRY_NO_LONGER_LISTS };
  const opened = await members.openItem(subscription, view, entry);
  if (opened.kind === 'refused') return { kind: 'sentence', sentence: REGISTRY_LOCKED };
  if (opened.kind === 'failed') return { kind: 'sentence', sentence: opened.problem.sentence };
  return { kind: 'sheet', shown: opened.value, publisherLabel: subscription.ownLabel };
}

/** Nothing to open: the engine named no target this app knows. */
export const nothingToOpen = (): Opening => ({ kind: 'sentence', sentence: CANNOT_REVIEW });

/** Last opened on this device, beside its pins. A project with no daemon activity still has real recency. */
import { type KeyValueStore, localKey } from '@ferretry/app';
import { useEffect, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { browserStorage, devicePreference } from './device-preference.ts';
import { pinKey } from './switch-model.ts';

export const OPENED_KEY = localKey('projects', 'opened');
const OpenedSchema = z.record(z.string(), z.number().finite().nonnegative());
const EMPTY: Readonly<Record<string, number>> = Object.freeze({});

export const createOpenedStore = (storage: () => KeyValueStore | null = browserStorage) => {
  const record = devicePreference<Readonly<Record<string, number>>>(OpenedSchema, EMPTY, storage, OPENED_KEY);
  return {
    snapshot: record.snapshot,
    subscribe: record.subscribe,
    mark: (key: string, now: number): void => record.update(opened => ({ ...opened, [key]: now })),
  };
};

export const deviceOpened = createOpenedStore();

export function useProjectOpened(daemon: string, projectId: string): Readonly<Record<string, number>> {
  useEffect(() => deviceOpened.mark(pinKey(daemon, projectId), Date.now()), [daemon, projectId]);
  return useSyncExternalStore(deviceOpened.subscribe, deviceOpened.snapshot);
}

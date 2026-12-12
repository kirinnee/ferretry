/** This device's dictation settings, live, or `null` outside a settings store (a page that has none reads the defaults). */
import { useSyncExternalStore } from 'react';
import type { SttSettings } from '../lib/stt/stt-settings.ts';
import { useSttSettingsStore } from '../lib/voice-store.tsx';

const noSubscription = (): (() => void) => () => undefined;

export function useOptionalSttSettings(): SttSettings | null {
  const store = useSttSettingsStore();
  return useSyncExternalStore(
    store === null ? noSubscription : store.subscribe,
    store === null ? () => null : store.get,
    () => null,
  );
}

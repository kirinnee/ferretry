import { type ReactNode, useSyncExternalStore } from 'react';
import type { StreamState } from '../../../contract/index.ts';
import type { VoiceStreamHandle } from '../stream/voice-stream.ts';
import type { VoicePluginClient } from '../../shell-voice.ts';
import type { VoiceModeStore } from './voice-mode-store.ts';

/**
 * SLOTS (V-0): places in voice mode's screens that a later feature fills by registering a component, instead of editing the
 * screen. Each registry is EMPTY by default and draws nothing until something registers; registrations draw in `order`, then in
 * the order they were made. A component is handed the slot's props and nothing else.
 */

interface Entry<P> {
  readonly id: string;
  readonly order: number;
  readonly render: (props: P) => ReactNode;
}

export interface SlotRegistry<P> {
  /** Adds (or replaces, by `id`) a component. Returns the call that removes it. */
  register(id: string, render: (props: P) => ReactNode, order?: number): () => void;
  /** What is registered, in drawing order. The same array is returned until something changes. */
  entries(): readonly Entry<P>[];
  subscribe(listener: () => void): () => void;
}

function createSlotRegistry<P>(): SlotRegistry<P> {
  let held: readonly Entry<P>[] = [];
  const listeners = new Set<() => void>();
  return {
    register(id, render, order = 0) {
      const mine: Entry<P> = { id, order, render };
      held = [...held.filter(entry => entry.id !== id), mine].sort((a, b) => a.order - b.order);
      for (const listener of [...listeners]) listener();
      return () => {
        if (!held.includes(mine)) return;
        held = held.filter(entry => entry !== mine);
        for (const listener of [...listeners]) listener();
      };
    },
    entries: () => held,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Draws whatever is registered in `registry`, handing each the same `props`. Draws nothing when nothing is. */
export function SlotOutlet<P>({ registry, props }: { readonly registry: SlotRegistry<P>; readonly props: P }) {
  const entries = useSyncExternalStore(registry.subscribe, registry.entries, registry.entries);
  if (entries.length === 0) return null;
  return (
    <>
      {entries.map(entry => (
        <SlotItem key={entry.id} render={entry.render} props={props} />
      ))}
    </>
  );
}

function SlotItem<P>({ render, props }: { readonly render: (props: P) => ReactNode; readonly props: P }) {
  return <>{render(props)}</>;
}

/** What a voice-mode slot is handed: which ferret, which machine, what the machine is doing, the open stream (`null` before it opens), and the call that ends voice mode (what the panel's own End button does). */
export interface PanelSlotProps {
  readonly ferretId: string;
  readonly machine: string;
  readonly state: StreamState;
  readonly stream: VoiceStreamHandle | null;
  /** This device's own voice reads the call: what the machine would say aloud in it, this device says. */
  readonly deviceReads?: boolean;
  readonly end: () => void;
  /** The client of the machine THIS call runs on: the slots are one for the page, whichever of its machines was opened last. */
  readonly client?: VoicePluginClient;
  /** The call's shared state, when the runner hands it (the kept words are put in it for the call bar). */
  readonly store?: VoiceModeStore;
}

/** The voice-mode runner's slots, drawn beside the composer (there is no panel): `banner` (a notice, drawn first) and `notices` (after it: the words the machine kept). Each draws nothing until something registers. */
export const voiceModeSlots = {
  notices: createSlotRegistry<PanelSlotProps>(),
  banner: createSlotRegistry<PanelSlotProps>(),
} as const;

/** What a Settings › Voice › Voice mode row is handed: nothing yet (a row reads its own settings). */
export type SettingsRowProps = Record<string, never>;

/** Rows added to the Voice mode settings group (V-4's earcon switch, …): drawn after the built-in rows. */
export const voiceModeSettingsRows = createSlotRegistry<SettingsRowProps>();

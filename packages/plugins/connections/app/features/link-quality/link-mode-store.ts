/**
 * THE DEVICE'S LINK MODE: the detector's verdict under the person's own switch.
 *
 * Auto follows the detector; Always on and Off ignore it. The switch is this browser's alone (never sent to a machine),
 * kept with `readRecord` so a corrupt or foreign entry reads as Auto. The store takes its round trips from the carrier
 * sessions, its drops from the drop log and its hints from the browser, and it reads a clock it is given.
 */

import { readRecord, writeRecord, type KeyValueStore } from '@ferretry/app';
import { z } from 'zod';
import type { LinkMode, LinkModePort } from '../../../contract/index.ts';
import type { CarrierDrop } from '../../lib/carrier-drops.ts';
import { INITIAL_LINK_STATE, type LinkHints, type LinkState, median, readLink, RTT_STALE_MS } from './detector.ts';

/** The sole browser-storage key for the switch. */
export const LINK_MODE_SETTING_KEY = 'fy-link-mode-v1';

const LinkModeSettingSchema = z.enum(['auto', 'on', 'off']);
/** What the person chose: follow the measurement, or force the mode either way. */
export type LinkModeSetting = z.infer<typeof LinkModeSettingSchema>;

export const LINK_MODE_SETTING_LABEL: Readonly<Record<LinkModeSetting, string>> = {
  auto: 'Auto',
  on: 'Always on',
  off: 'Off',
};

/** The drop log as the store reads it. */
interface LinkDropSource {
  readonly snapshot: () => readonly CarrierDrop[];
  readonly subscribe: (listener: () => void) => () => void;
}

export interface LinkModeStoreDependencies {
  readonly now: () => number;
  readonly drops: LinkDropSource;
  /** `localStorage`, or `null` where the browser refuses it. */
  readonly storage: KeyValueStore | null;
  /** The browser's own hints; none where it has none. */
  readonly hints?: () => LinkHints;
}

/** The slice of a browser the hints read. */
export interface LinkHintGlobals {
  readonly navigator?: {
    readonly connection?: { readonly effectiveType?: unknown; readonly rtt?: unknown; readonly saveData?: unknown };
  };
}

/** `navigator.connection`, read each time it is asked, with every field checked: a browser's word is not trusted shape. */
export const browserLinkHints =
  (globals: LinkHintGlobals = globalThis as unknown as LinkHintGlobals) =>
  (): LinkHints => {
    const connection = globals.navigator?.connection;
    if (connection === undefined || connection === null) return {};
    return {
      ...(typeof connection.effectiveType === 'string' ? { effectiveType: connection.effectiveType } : {}),
      ...(typeof connection.rtt === 'number' ? { rtt: connection.rtt } : {}),
      ...(typeof connection.saveData === 'boolean' ? { saveData: connection.saveData } : {}),
    };
  };

/**
 * The drops that count. A drop with `hidden: true` happened while the page was in the background: the OS froze or killed
 * it, which says nothing about the link, so it never counts toward turning the mode on (nor against turning it off).
 */
const countedDrops = (drops: readonly CarrierDrop[]): readonly number[] =>
  drops.filter(drop => !drop.hidden).map(drop => drop.at);

export class LinkModeStore implements LinkModePort {
  readonly #listeners = new Set<() => void>();
  #state: LinkState = INITIAL_LINK_STATE;
  #setting: LinkModeSetting;
  #mode: LinkMode;
  readonly #viewListeners = new Set<() => void>();
  #view = '';

  constructor(private readonly deps: LinkModeStoreDependencies) {
    this.#setting = readRecord(deps.storage, LINK_MODE_SETTING_KEY, LinkModeSettingSchema) ?? 'auto';
    this.#state = this.#read();
    this.#mode = this.#decide();
    this.#view = `${this.#setting}|${String(this.#state.saver)}|${this.#mode}`;
    // A new drop is a reading of its own: two in five minutes turn the mode on though no ping has come back.
    deps.drops.subscribe(() => this.#update(this.#read()));
  }

  linkMode = (): LinkMode => this.#mode;

  /** The median of the round trips still fresh now (the detector's own measure), or `undefined` where none is. */
  medianRttMs = (): number | undefined => {
    const now = this.deps.now();
    return median(
      this.#state.rtts.filter(sample => sample.at <= now && now - sample.at <= RTT_STALE_MS).map(s => s.ms),
    );
  };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Calls `listener` when the mode, the switch or what the detector sees changes: the toggle's own readers. */
  subscribeView = (listener: () => void): (() => void) => {
    this.#viewListeners.add(listener);
    return () => {
      this.#viewListeners.delete(listener);
    };
  };

  /** The person's switch. */
  setting = (): LinkModeSetting => this.#setting;

  /** Whether the detector alone would have the mode on, whatever the switch says (for the toggle's own line). */
  detected = (): boolean => this.#state.saver;

  setSetting = (next: LinkModeSetting): void => {
    if (next === this.#setting) return;
    this.#setting = next;
    writeRecord(this.deps.storage, LINK_MODE_SETTING_KEY, next);
    this.#publish();
  };

  /** One ping came back after `ms`: the round trip of the carrier this browser holds. */
  rtt = (ms: number): void => {
    this.#update(this.#read(ms));
  };

  #read(rttMs?: number): LinkState {
    return readLink(this.#state, {
      now: this.deps.now(),
      ...(rttMs === undefined ? {} : { rttMs }),
      dropsAt: countedDrops(this.deps.drops.snapshot()),
      hints: this.deps.hints?.() ?? {},
    });
  }

  #update(next: LinkState): void {
    this.#state = next;
    this.#publish();
  }

  #decide(): LinkMode {
    if (this.#setting === 'on') return 'saver';
    if (this.#setting === 'off') return 'normal';
    return this.#state.saver ? 'saver' : 'normal';
  }

  #publish(): void {
    const next = this.#decide();
    const view = `${this.#setting}|${String(this.#state.saver)}|${next}`;
    const modeChanged = next !== this.#mode;
    const viewChanged = view !== this.#view;
    this.#mode = next;
    this.#view = view;
    if (modeChanged) for (const listener of [...this.#listeners]) listener();
    if (viewChanged) for (const listener of [...this.#viewListeners]) listener();
  }
}

/** Tab-only resume state. Before opening: a short-lived seed. After: only an opaque id and its target machine. */
import { z } from 'zod';
import {
  parseLinkFragment,
  formatLinkFragment,
  type RegistryLinkSeed,
  type RegistryLinkOpened,
  RegistryInstallPreviewIdSchema,
} from '../../contract/wire/index.ts';

const KEY = 'fy.registry.download-link';
const TTL = 600_000;
const EntrySchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('seed'),
    fragment: z.string().max(4096),
    expiresAt: z.number(),
    pairingFrom: z.number().int().min(0).optional(),
  }),
  z.strictObject({
    state: z.literal('opened'),
    openedId: RegistryInstallPreviewIdSchema,
    daemon: z.string().min(1).max(128),
    expiresAt: z.number(),
  }),
]);
export type DownloadTabEntry =
  | {
      readonly state: 'seed';
      readonly seed: RegistryLinkSeed;
      readonly expiresAt: number;
      readonly pairingFrom?: number;
    }
  | Extract<z.infer<typeof EntrySchema>, { state: 'opened' }>;
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Pairing may still be offering a first passkey after its record appears. Resume only after it lands at machine home. */
export const pendingDownloadAfterPair = (
  entry: DownloadTabEntry | undefined,
  paired: number,
  atMachineHome: boolean,
): boolean => atMachineHome && entry?.state === 'seed' && entry.pairingFrom !== undefined && paired > entry.pairingFrom;

export class DownloadLinkTab {
  arrival = 0;
  #memory: DownloadTabEntry | undefined;
  #cancelExpiry: (() => void) | undefined;
  readonly #listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  constructor(
    private readonly storage: StoragePort | undefined,
    private readonly now: () => number = Date.now,
    private readonly after?: (delay: number, run: () => void) => () => void,
  ) {}
  #expires(): void {
    this.#cancelExpiry?.();
    if (this.#memory !== undefined)
      this.#cancelExpiry = this.after?.(Math.max(0, this.#memory.expiresAt - this.now()), () => this.clear());
  }
  read(): DownloadTabEntry | undefined {
    if (this.#memory === undefined) {
      try {
        const raw = this.storage?.getItem(KEY);
        if (raw === null || raw === undefined || raw.length > 8192) return undefined;
        const entry = EntrySchema.parse(JSON.parse(raw));
        this.#memory =
          entry.state === 'opened'
            ? entry
            : {
                state: 'seed',
                seed: parseLinkFragment(entry.fragment),
                expiresAt: entry.expiresAt,
                ...(entry.pairingFrom === undefined ? {} : { pairingFrom: entry.pairingFrom }),
              };
        this.#expires();
      } catch {
        this.clear();
        return undefined;
      }
    }
    if (this.#memory.expiresAt <= this.now() || this.#memory.expiresAt > this.now() + TTL) {
      this.clear();
      return undefined;
    }
    return this.#memory;
  }
  #write(entry: DownloadTabEntry): void {
    this.#memory = entry;
    this.#expires();
    const value =
      entry.state === 'seed'
        ? {
            state: entry.state,
            fragment: formatLinkFragment(entry.seed),
            expiresAt: entry.expiresAt,
            ...(entry.pairingFrom === undefined ? {} : { pairingFrom: entry.pairingFrom }),
          }
        : entry;
    try {
      this.storage?.setItem(KEY, JSON.stringify(value));
    } catch {
      /* The open page can continue with memory only. */
    }
    for (const listener of this.#listeners) listener();
  }
  seed(seed: RegistryLinkSeed): DownloadTabEntry {
    this.arrival++;
    const entry = { state: 'seed' as const, seed, expiresAt: this.now() + TTL };
    this.#write(entry);
    return entry;
  }
  opened(daemon: string, opened: RegistryLinkOpened): DownloadTabEntry {
    const entry = {
      state: 'opened' as const,
      openedId: opened.openedId,
      daemon,
      expiresAt: Date.parse(opened.expiresAt),
    };
    this.#write(entry);
    return entry;
  }
  pairing(count?: number): void {
    const entry = this.read();
    if (entry?.state !== 'seed') return;
    const { pairingFrom: _pairingFrom, ...rest } = entry;
    this.#write({ ...rest, ...(count === undefined ? {} : { pairingFrom: count }) });
  }
  clear(): void {
    this.#cancelExpiry?.();
    this.#cancelExpiry = undefined;
    this.#memory = undefined;
    try {
      this.storage?.removeItem(KEY);
    } catch {
      /* No persistent fallback. */
    }
    for (const listener of this.#listeners) listener();
  }
}

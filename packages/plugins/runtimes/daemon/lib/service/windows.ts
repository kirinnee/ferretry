/** The question whether a window runs in a runtime's home (`adapters/open-windows.ts` asks the system). */
import type { HarnessKind } from '../manifest.ts';

/** A runtime's home as the question needs it. */
export interface HomeAt {
  readonly harness: HarnessKind;
  readonly home: string;
  /** Its launch file. */
  readonly wrapper: string;
}

/** `none`: nobody works there. Else what was found, in words that tell a person which program to close. */
export type WindowsAt =
  | { readonly now: 'none' }
  | { readonly now: 'open' | 'hidden'; readonly found: string }
  | { readonly now: 'starting' | 'unknown' };

export interface OpenWindows {
  readonly look: (at: HomeAt) => Promise<WindowsAt>;
  /** {@link look} for a launch file: what a closed window left running is ended first, and another start is waited for a moment. */
  readonly settled: (at: HomeAt) => Promise<WindowsAt>;
  /** Runs `work` while the launch file with this number waits for its answer. */
  readonly asking: <T>(pid: number, work: () => Promise<T>) => Promise<T>;
}

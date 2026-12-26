/**
 * WHERE THE `/start` STEPPER IS, kept on this device so leaving and coming back lands on the same step with the same computer chosen.
 *
 * One small versioned key in local storage holding three facts: the step, the computer chosen and whether "I use Nix" is on. NEVER a
 * pairing code, a link or an address. Unreadable, full, foreign or damaged storage is step 1, never an error. A pairing that worked
 * clears it. What the step list is (which steps a computer has) is `startSteps`; the address of a step is `?step=<id>`.
 */
import { COMPUTER_IDS, type ComputerId, installPlan } from '@ferretry/std';

export const START_STATE_KEY = 'fy.start.v1';

export type StartStepId = 'computer' | 'install' | 'start' | 'pair';

export interface StartState {
  readonly step: StartStepId;
  readonly computer: ComputerId;
  readonly nix: boolean;
}

/** The part of `Storage` this uses, so a test hands a plain object. */
export interface StartStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const STEP_IDS: readonly StartStepId[] = ['computer', 'install', 'start', 'pair'];

export const isStartStep = (value: unknown): value is StartStepId => STEP_IDS.includes(value as StartStepId);

const isComputer = (value: unknown): value is ComputerId => COMPUTER_IDS.includes(value as ComputerId);

/** The steps of one choice: the Start step exists only where the install line does not start Ferretry (Homebrew and Nix). */
export const startSteps = (
  state: Pick<StartState, 'computer' | 'nix'>,
  tag: string | undefined,
): readonly StartStepId[] =>
  installPlan(state.computer, state.nix, tag).start === undefined
    ? ['computer', 'install', 'pair']
    : ['computer', 'install', 'start', 'pair'];

export const STEP_LABEL: Readonly<Record<StartStepId, string>> = {
  computer: 'Computer',
  install: 'Install',
  start: 'Start',
  pair: 'Pair',
};

/**
 * The computer a browser most likely belongs to or is nearest to: observed from the user agent, one tap from the right one. An iPhone's
 * owner is probably at a Mac, a Fedora browser at a Fedora computer; anything else gets "Ubuntu or Debian", the most common desktop.
 */
export const guessComputer = (userAgent: string | undefined): ComputerId => {
  const agent = (userAgent ?? '').toLowerCase();
  if (agent.includes('fedora')) return 'fedora';
  if (agent.includes('mac') || agent.includes('iphone') || agent.includes('ipad')) return 'mac';
  return 'debian';
};

export const readStartState = (storage: StartStorage | undefined, guess: ComputerId): StartState => {
  const fresh: StartState = { step: 'computer', computer: guess, nix: false };
  try {
    const raw = storage?.getItem(START_STATE_KEY);
    if (raw === null || raw === undefined) return fresh;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return fresh;
    const { v, step, computer, nix } = value as Record<string, unknown>;
    if (v !== 1 || !isStartStep(step) || !isComputer(computer) || typeof nix !== 'boolean') return fresh;
    return { step, computer, nix };
  } catch {
    return fresh;
  }
};

/**
 * Keeps the state on this device and says whether it was REALLY kept: the write took and reading it back gives the same text. A browser
 * that refuses storage, a full one, or one that drops the write answers false, and the page then says nothing about keeping the step.
 * (A private window that takes the write and forgets it when it closes cannot be told apart from here: a declared gap.)
 */
export const writeStartState = (storage: StartStorage | undefined, state: StartState): boolean => {
  try {
    if (storage === undefined) return false;
    const text = JSON.stringify({ v: 1, ...state });
    storage.setItem(START_STATE_KEY, text);
    return storage.getItem(START_STATE_KEY) === text;
  } catch {
    // full or unreadable storage: the stepper keeps working, it just starts at step 1 next time
    return false;
  }
};

export const clearStartState = (storage: StartStorage | undefined): void => {
  try {
    storage?.removeItem(START_STATE_KEY);
  } catch {
    // nothing to clear in storage that cannot be read
  }
};

/** The short address to open on another computer: this page's own host and `/start`, no scheme, never written in. */
export const shortStartAddress = (pageAddress: string): string => {
  try {
    return `${new URL(pageAddress).host}/start`;
  } catch {
    return '/start';
  }
};
